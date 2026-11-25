-- SalonFlow: core schema
-- All timestamps are timestamptz (UTC). Working hours are local TIME in salons.timezone.

create extension if not exists btree_gist with schema extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.salon_role as enum ('owner', 'manager', 'employee');
create type public.appointment_status as enum ('confirmed', 'in_progress', 'completed', 'cancelled', 'no_show');
create type public.booking_source as enum ('online', 'manual', 'phone');
create type public.notification_channel as enum ('sms', 'email');
create type public.notification_status as enum ('pending', 'processing', 'sent', 'failed', 'cancelled');

-- ---------------------------------------------------------------------------
-- updated_at helper
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- salons
-- ---------------------------------------------------------------------------
create table public.salons (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 60),
  address text check (char_length(address) <= 300),
  phone text check (char_length(phone) <= 40),
  email text check (char_length(email) <= 254),
  timezone text not null default 'Europe/Ljubljana',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger salons_updated_at before update on public.salons
  for each row execute function public.set_updated_at();

create table public.salon_settings (
  salon_id uuid primary key references public.salons(id) on delete cascade,
  min_notice_minutes integer not null default 60 check (min_notice_minutes between 0 and 10080),
  max_advance_days integer not null default 60 check (max_advance_days between 1 and 365),
  slot_interval_minutes integer not null default 15 check (slot_interval_minutes in (5, 10, 15, 20, 30, 60)),
  reminder_hours_before integer not null default 24 check (reminder_hours_before between 1 and 168),
  booking_page_enabled boolean not null default true,
  privacy_notice text,
  updated_at timestamptz not null default now()
);
create trigger salon_settings_updated_at before update on public.salon_settings
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- memberships & staff
-- ---------------------------------------------------------------------------
create table public.salon_memberships (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.salon_role not null,
  created_at timestamptz not null default now(),
  unique (salon_id, user_id)
);
create index salon_memberships_user_idx on public.salon_memberships(user_id);

create table public.staff_members (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  display_name text not null check (char_length(display_name) between 1 and 80),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (salon_id, id)
);

-- ---------------------------------------------------------------------------
-- customers
-- ---------------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  first_name text not null check (char_length(first_name) between 1 and 80),
  last_name text not null default '' check (char_length(last_name) <= 80),
  phone text check (char_length(phone) <= 40),
  phone_normalized text check (phone_normalized ~ '^\+[1-9][0-9]{6,14}$'),
  email text check (char_length(email) <= 254),
  notes text check (char_length(notes) <= 4000),
  marketing_consent boolean not null default false,
  marketing_consent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, id)
);
create unique index customers_salon_phone_uidx on public.customers(salon_id, phone_normalized)
  where phone_normalized is not null;
create index customers_salon_name_idx on public.customers(salon_id, lower(last_name), lower(first_name));
create trigger customers_updated_at before update on public.customers
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- services
-- ---------------------------------------------------------------------------
create table public.services (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text check (char_length(description) <= 1000),
  price_cents integer not null default 0 check (price_cents >= 0),
  default_duration_minutes integer not null check (default_duration_minutes between 5 and 600),
  buffer_minutes integer not null default 0 check (buffer_minutes between 0 and 120),
  is_bookable_online boolean not null default true,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, id)
);
create index services_salon_idx on public.services(salon_id, sort_order);
create trigger services_updated_at before update on public.services
  for each row execute function public.set_updated_at();

create table public.customer_service_preferences (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  customer_id uuid not null,
  service_id uuid not null,
  custom_duration_minutes integer check (custom_duration_minutes between 5 and 600),
  custom_buffer_minutes integer check (custom_buffer_minutes between 0 and 120),
  notes text check (char_length(notes) <= 1000),
  updated_at timestamptz not null default now(),
  unique (customer_id, service_id),
  foreign key (salon_id, customer_id) references public.customers(salon_id, id) on delete cascade,
  foreign key (salon_id, service_id) references public.services(salon_id, id) on delete cascade
);
create trigger csp_updated_at before update on public.customer_service_preferences
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- schedule
-- ---------------------------------------------------------------------------
create table public.working_hours (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  staff_id uuid not null,
  weekday smallint not null check (weekday between 1 and 7), -- ISO: 1 = ponedeljek
  start_time time not null,
  end_time time not null,
  is_open boolean not null default true,
  check (end_time > start_time),
  foreign key (salon_id, staff_id) references public.staff_members(salon_id, id) on delete cascade
);
create index working_hours_staff_idx on public.working_hours(staff_id, weekday);

create table public.schedule_exceptions (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  staff_id uuid not null,
  exception_date date not null,
  is_closed boolean not null default true,
  start_time time,
  end_time time,
  reason text check (char_length(reason) <= 200),
  check (
    (is_closed and start_time is null and end_time is null)
    or (not is_closed and start_time is not null and end_time is not null and end_time > start_time)
  ),
  foreign key (salon_id, staff_id) references public.staff_members(salon_id, id) on delete cascade
);
create index schedule_exceptions_idx on public.schedule_exceptions(staff_id, exception_date);

create table public.blocked_times (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  staff_id uuid not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  reason text check (char_length(reason) <= 200),
  created_at timestamptz not null default now(),
  check (end_at > start_at),
  foreign key (salon_id, staff_id) references public.staff_members(salon_id, id) on delete cascade
);
create index blocked_times_range_idx on public.blocked_times using gist (staff_id, tstzrange(start_at, end_at, '[)'));

-- ---------------------------------------------------------------------------
-- appointments
-- ---------------------------------------------------------------------------
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  staff_id uuid not null,
  customer_id uuid not null,
  service_id uuid not null,
  start_at timestamptz not null,
  service_end_at timestamptz not null,
  block_end_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes > 0),
  buffer_minutes integer not null check (buffer_minutes >= 0),
  price_cents integer not null check (price_cents >= 0),
  status public.appointment_status not null default 'confirmed',
  booking_source public.booking_source not null,
  customer_note text check (char_length(customer_note) <= 500),
  cancellation_token_hash text unique,
  idempotency_key text check (char_length(idempotency_key) <= 100),
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, id),
  unique (salon_id, idempotency_key),
  check (service_end_at = start_at + make_interval(mins => duration_minutes)),
  check (block_end_at = service_end_at + make_interval(mins => buffer_minutes)),
  foreign key (salon_id, staff_id) references public.staff_members(salon_id, id),
  foreign key (salon_id, customer_id) references public.customers(salon_id, id),
  foreign key (salon_id, service_id) references public.services(salon_id, id),
  constraint appointments_no_overlap exclude using gist (
    staff_id with =,
    tstzrange(start_at, block_end_at, '[)') with &&
  ) where (status in ('confirmed', 'in_progress'))
);
create index appointments_salon_start_idx on public.appointments(salon_id, start_at);
create index appointments_customer_idx on public.appointments(customer_id, start_at desc);
create trigger appointments_updated_at before update on public.appointments
  for each row execute function public.set_updated_at();

create table public.visits (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  appointment_id uuid not null unique,
  customer_id uuid not null,
  service_id uuid not null,
  actual_start_at timestamptz not null,
  actual_end_at timestamptz not null,
  actual_duration_minutes integer generated always as
    (greatest(1, round(extract(epoch from (actual_end_at - actual_start_at)) / 60)::integer)) stored,
  final_price_cents integer not null check (final_price_cents >= 0),
  notes text check (char_length(notes) <= 2000),
  created_at timestamptz not null default now(),
  check (actual_end_at > actual_start_at),
  foreign key (salon_id, appointment_id) references public.appointments(salon_id, id) on delete cascade,
  foreign key (salon_id, customer_id) references public.customers(salon_id, id),
  foreign key (salon_id, service_id) references public.services(salon_id, id)
);
create index visits_customer_service_idx on public.visits(customer_id, service_id);

-- ---------------------------------------------------------------------------
-- notifications (outbox)
-- ---------------------------------------------------------------------------
create table public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  appointment_id uuid not null,
  channel public.notification_channel not null,
  status public.notification_status not null default 'pending',
  recipient text not null,
  template_key text not null check (template_key in ('booking_confirmed', 'reminder', 'booking_cancelled', 'booking_rescheduled')),
  payload jsonb not null default '{}'::jsonb,
  scheduled_at timestamptz not null default now(),
  sent_at timestamptz,
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  locked_at timestamptz,
  provider_message_id text,
  error_message text,
  created_at timestamptz not null default now(),
  foreign key (salon_id, appointment_id) references public.appointments(salon_id, id) on delete cascade
);
create index notification_outbox_due_idx on public.notification_outbox(scheduled_at)
  where status in ('pending', 'failed');

-- ---------------------------------------------------------------------------
-- audit log
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  salon_id uuid not null references public.salons(id) on delete cascade,
  actor_user_id uuid,
  action text not null,
  entity text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_salon_idx on public.audit_logs(salon_id, created_at desc);

-- ---------------------------------------------------------------------------
-- products (prepared for future shop; minimal)
-- ---------------------------------------------------------------------------
create table public.products (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  description text check (char_length(description) <= 2000),
  price_cents integer not null check (price_cents >= 0),
  image_path text,
  stock_quantity integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, id)
);
create trigger products_updated_at before update on public.products
  for each row execute function public.set_updated_at();

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null,
  product_id uuid not null,
  quantity_delta integer not null check (quantity_delta <> 0),
  reason text not null check (reason in ('purchase', 'sale', 'adjustment', 'return')),
  unit_price_cents integer check (unit_price_cents >= 0),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (salon_id, product_id) references public.products(salon_id, id) on delete cascade
);
