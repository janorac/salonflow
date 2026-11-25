-- SalonFlow: RLS, helper functions and transactional business functions.
--
-- Custom SQLSTATEs (mapped to HTTP in lib/booking/errors.ts):
--   SF403 forbidden, SF404 not found, SF409 slot unavailable, SF422 invalid request
--   23P01 (exclusion_violation) = overlapping appointment -> HTTP 409

-- ===========================================================================
-- Membership helpers (used by RLS)
-- ===========================================================================
create or replace function public.is_salon_member(p_salon_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.salon_memberships m
    where m.salon_id = p_salon_id and m.user_id = auth.uid()
  );
$$;

create or replace function public.has_salon_role(p_salon_id uuid, p_roles public.salon_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.salon_memberships m
    where m.salon_id = p_salon_id and m.user_id = auth.uid() and m.role = any (p_roles)
  );
$$;

create or replace function public._require_role(p_salon_id uuid, p_roles public.salon_role[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.has_salon_role(p_salon_id, p_roles) then
    raise exception 'Ni dostopa.' using errcode = 'SF403';
  end if;
end;
$$;

-- ===========================================================================
-- RLS
-- ===========================================================================
alter table public.salons enable row level security;
alter table public.salon_settings enable row level security;
alter table public.salon_memberships enable row level security;
alter table public.staff_members enable row level security;
alter table public.customers enable row level security;
alter table public.services enable row level security;
alter table public.customer_service_preferences enable row level security;
alter table public.working_hours enable row level security;
alter table public.schedule_exceptions enable row level security;
alter table public.blocked_times enable row level security;
alter table public.appointments enable row level security;
alter table public.visits enable row level security;
alter table public.notification_outbox enable row level security;
alter table public.audit_logs enable row level security;
alter table public.products enable row level security;
alter table public.inventory_movements enable row level security;

-- anon never touches tables directly. Public booking goes through the server.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

-- authenticated: read everything (RLS filters), write only where policies allow.
revoke all on all tables in schema public from authenticated;
grant select on all tables in schema public to authenticated;
grant update (name, address, phone, email, timezone) on public.salons to authenticated;
grant update on public.salon_settings to authenticated;
grant insert, update, delete on public.customers, public.services, public.customer_service_preferences,
  public.working_hours, public.schedule_exceptions, public.blocked_times,
  public.products, public.inventory_movements to authenticated;
grant update (display_name) on public.staff_members to authenticated;
-- appointments, visits, notification_outbox, audit_logs, salon_memberships:
-- read-only for authenticated; changed only through the functions below.

-- salons
create policy salons_select on public.salons for select to authenticated
  using (public.is_salon_member(id));
create policy salons_update on public.salons for update to authenticated
  using (public.has_salon_role(id, '{owner}')) with check (public.has_salon_role(id, '{owner}'));

-- salon_settings
create policy settings_select on public.salon_settings for select to authenticated
  using (public.is_salon_member(salon_id));
create policy settings_update on public.salon_settings for update to authenticated
  using (public.has_salon_role(salon_id, '{owner,manager}'))
  with check (public.has_salon_role(salon_id, '{owner,manager}'));

-- memberships (read-only)
create policy memberships_select on public.salon_memberships for select to authenticated
  using (public.is_salon_member(salon_id));

-- staff
create policy staff_select on public.staff_members for select to authenticated
  using (public.is_salon_member(salon_id));
create policy staff_update on public.staff_members for update to authenticated
  using (public.has_salon_role(salon_id, '{owner,manager}'))
  with check (public.has_salon_role(salon_id, '{owner,manager}'));

-- generic member-readable / member-writable tables
do $$
declare
  t text;
begin
  -- all members can write
  foreach t in array array['customers', 'customer_service_preferences', 'blocked_times'] loop
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (public.is_salon_member(salon_id))', t);
    execute format('create policy %1$s_insert on public.%1$s for insert to authenticated with check (public.is_salon_member(salon_id))', t);
    execute format('create policy %1$s_update on public.%1$s for update to authenticated using (public.is_salon_member(salon_id)) with check (public.is_salon_member(salon_id))', t);
    execute format('create policy %1$s_delete on public.%1$s for delete to authenticated using (public.has_salon_role(salon_id, ''{owner,manager}''))', t);
  end loop;

  -- owner/manager write, everyone reads
  foreach t in array array['services', 'working_hours', 'schedule_exceptions', 'products', 'inventory_movements'] loop
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (public.is_salon_member(salon_id))', t);
    execute format('create policy %1$s_insert on public.%1$s for insert to authenticated with check (public.has_salon_role(salon_id, ''{owner,manager}''))', t);
    execute format('create policy %1$s_update on public.%1$s for update to authenticated using (public.has_salon_role(salon_id, ''{owner,manager}'')) with check (public.has_salon_role(salon_id, ''{owner,manager}''))', t);
    execute format('create policy %1$s_delete on public.%1$s for delete to authenticated using (public.has_salon_role(salon_id, ''{owner,manager}''))', t);
  end loop;

  -- read-only tables
  foreach t in array array['appointments', 'visits'] loop
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (public.is_salon_member(salon_id))', t);
  end loop;
end;
$$;

create policy outbox_select on public.notification_outbox for select to authenticated
  using (public.has_salon_role(salon_id, '{owner,manager}'));
create policy audit_select on public.audit_logs for select to authenticated
  using (public.has_salon_role(salon_id, '{owner,manager}'));

-- ===========================================================================
-- Onboarding
-- ===========================================================================
create or replace function public.create_salon(p_name text, p_slug text, p_staff_display_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salon_id uuid;
  v_staff_id uuid;
  d smallint;
begin
  if auth.uid() is null then
    raise exception 'Prijava je obvezna.' using errcode = 'SF403';
  end if;

  insert into public.salons (name, slug) values (p_name, p_slug) returning id into v_salon_id;
  insert into public.salon_settings (salon_id) values (v_salon_id);
  insert into public.salon_memberships (salon_id, user_id, role) values (v_salon_id, auth.uid(), 'owner');
  insert into public.staff_members (salon_id, user_id, display_name)
    values (v_salon_id, auth.uid(), p_staff_display_name) returning id into v_staff_id;

  -- sensible default: Mon–Fri 08:00–16:00
  for d in 1..5 loop
    insert into public.working_hours (salon_id, staff_id, weekday, start_time, end_time)
      values (v_salon_id, v_staff_id, d, '08:00', '16:00');
  end loop;

  insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id)
    values (v_salon_id, auth.uid(), 'create', 'salon', v_salon_id);
  return v_salon_id;
end;
$$;

-- ===========================================================================
-- Duration resolution — THE single source of the duration formula
--   duration = verified customer preference ?? service default
--   buffer   = verified customer preference ?? service buffer
-- ===========================================================================
create or replace function public._resolve_service_duration(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_use_preferences boolean
)
returns table (duration_minutes integer, buffer_minutes integer, price_cents integer, service_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce(case when p_use_preferences then p.custom_duration_minutes end, s.default_duration_minutes),
    coalesce(case when p_use_preferences then p.custom_buffer_minutes end, s.buffer_minutes),
    s.price_cents,
    s.name
  from public.services s
  left join public.customer_service_preferences p
    on p.service_id = s.id and p.customer_id = p_customer_id and p.salon_id = s.salon_id
  where s.id = p_service_id and s.salon_id = p_salon_id;
$$;

-- ===========================================================================
-- Availability input data (the algorithm itself lives in lib/availability)
-- ===========================================================================
create or replace function public._availability_data(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_use_preferences boolean,
  p_from timestamptz, p_to timestamptz, p_exclude_appointment_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_result jsonb;
  v_dur record;
begin
  if p_to <= p_from or p_to - p_from > interval '62 days' then
    raise exception 'Neveljavno časovno obdobje.' using errcode = 'SF422';
  end if;

  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1;
  if v_staff_id is null then
    raise exception 'Salon nima aktivnega frizerja.' using errcode = 'SF404';
  end if;

  select * into v_dur from public._resolve_service_duration(p_salon_id, p_service_id, p_customer_id, p_use_preferences);
  if v_dur is null or v_dur.duration_minutes is null then
    raise exception 'Storitev ne obstaja.' using errcode = 'SF404';
  end if;

  select jsonb_build_object(
    'timezone', s.timezone,
    'staffId', v_staff_id,
    'durationMinutes', v_dur.duration_minutes,
    'bufferMinutes', v_dur.buffer_minutes,
    'priceCents', v_dur.price_cents,
    'settings', jsonb_build_object(
      'minNoticeMinutes', st.min_notice_minutes,
      'maxAdvanceDays', st.max_advance_days,
      'slotIntervalMinutes', st.slot_interval_minutes
    ),
    'workingHours', coalesce((
      select jsonb_agg(jsonb_build_object('weekday', w.weekday, 'start', to_char(w.start_time, 'HH24:MI'), 'end', to_char(w.end_time, 'HH24:MI')) order by w.weekday, w.start_time)
      from public.working_hours w where w.staff_id = v_staff_id and w.is_open
    ), '[]'::jsonb),
    'exceptions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', e.exception_date, 'isClosed', e.is_closed,
        'start', to_char(e.start_time, 'HH24:MI'), 'end', to_char(e.end_time, 'HH24:MI')))
      from public.schedule_exceptions e
      where e.staff_id = v_staff_id
        and e.exception_date between (p_from at time zone s.timezone)::date - 1 and (p_to at time zone s.timezone)::date + 1
    ), '[]'::jsonb),
    'busy', coalesce((
      select jsonb_agg(b order by b->>'start') from (
        select jsonb_build_object('start', a.start_at, 'end', a.block_end_at) b
        from public.appointments a
        where a.staff_id = v_staff_id and a.status in ('confirmed', 'in_progress')
          and a.start_at < p_to and a.block_end_at > p_from
          and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
        union all
        select jsonb_build_object('start', bt.start_at, 'end', bt.end_at)
        from public.blocked_times bt
        where bt.staff_id = v_staff_id and bt.start_at < p_to and bt.end_at > p_from
      ) x
    ), '[]'::jsonb)
  ) into v_result
  from public.salons s
  join public.salon_settings st on st.salon_id = s.id
  where s.id = p_salon_id;

  return v_result;
end;
$$;

create or replace function public.admin_availability_data(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_from timestamptz, p_to timestamptz,
  p_exclude_appointment_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  return public._availability_data(p_salon_id, p_service_id, p_customer_id, p_customer_id is not null,
    p_from, p_to, p_exclude_appointment_id);
end;
$$;

-- public: identity is not verified -> never use customer preferences
create or replace function public.public_availability_data(
  p_slug text, p_service_id uuid, p_from timestamptz, p_to timestamptz
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_salon_id uuid;
begin
  select s.id into v_salon_id
  from public.salons s
  join public.salon_settings st on st.salon_id = s.id
  join public.services sv on sv.salon_id = s.id and sv.id = p_service_id
  where s.slug = p_slug and s.is_active and st.booking_page_enabled
    and sv.is_active and sv.is_bookable_online;
  if v_salon_id is null then
    raise exception 'Salon ali storitev ni na voljo.' using errcode = 'SF404';
  end if;
  return public._availability_data(v_salon_id, p_service_id, null, false, p_from, p_to);
end;
$$;

create or replace function public.public_salon(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', s.id, 'name', s.name, 'slug', s.slug, 'address', s.address, 'phone', s.phone,
    'timezone', s.timezone, 'privacyNotice', st.privacy_notice,
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sv.id, 'name', sv.name, 'description', sv.description,
        'priceCents', sv.price_cents, 'durationMinutes', sv.default_duration_minutes
      ) order by sv.sort_order, sv.name)
      from public.services sv
      where sv.salon_id = s.id and sv.is_active and sv.is_bookable_online
    ), '[]'::jsonb)
  )
  from public.salons s
  join public.salon_settings st on st.salon_id = s.id
  where s.slug = p_slug and s.is_active and st.booking_page_enabled;
$$;

-- ===========================================================================
-- Notifications helpers
-- ===========================================================================
create or replace function public._enqueue_notifications(
  p_appointment_id uuid, p_template text, p_cancel_token text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_payload jsonb;
  v_reminder_at timestamptz;
begin
  select ap.*, c.first_name, c.phone_normalized, c.email, s.name salon_name, s.phone salon_phone,
         s.slug salon_slug, s.timezone, sv.name service_name, st.reminder_hours_before
    into a
  from public.appointments ap
  join public.customers c on c.id = ap.customer_id
  join public.salons s on s.id = ap.salon_id
  join public.salon_settings st on st.salon_id = ap.salon_id
  join public.services sv on sv.id = ap.service_id
  where ap.id = p_appointment_id;

  v_payload := jsonb_build_object(
    'customerFirstName', a.first_name, 'salonName', a.salon_name, 'salonPhone', a.salon_phone,
    'salonSlug', a.salon_slug, 'serviceName', a.service_name, 'startAt', a.start_at,
    'durationMinutes', a.duration_minutes, 'timezone', a.timezone
  );
  if p_cancel_token is not null then
    v_payload := v_payload || jsonb_build_object('cancelToken', p_cancel_token);
  end if;

  if a.phone_normalized is not null then
    insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload)
      values (a.salon_id, a.id, 'sms', a.phone_normalized, p_template, v_payload);
  end if;
  if a.email is not null and a.email <> '' then
    insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload)
      values (a.salon_id, a.id, 'email', a.email, p_template, v_payload);
  end if;

  -- reminders: (re)schedule for confirmed/rescheduled appointments
  if p_template in ('booking_confirmed', 'booking_rescheduled') and a.phone_normalized is not null then
    v_reminder_at := a.start_at - make_interval(hours => a.reminder_hours_before);
    if v_reminder_at > now() + interval '30 minutes' then
      insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload, scheduled_at)
        values (a.salon_id, a.id, 'sms', a.phone_normalized, 'reminder', v_payload - 'cancelToken', v_reminder_at);
    end if;
  end if;
end;
$$;

create or replace function public._cancel_pending_reminders(p_appointment_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.notification_outbox
     set status = 'cancelled'
   where appointment_id = p_appointment_id and template_key = 'reminder' and status in ('pending', 'failed');
$$;

-- ===========================================================================
-- Appointment creation (shared by admin and public path)
-- ===========================================================================
create or replace function public._create_appointment(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_start_at timestamptz,
  p_source public.booking_source, p_use_preferences boolean, p_note text, p_idempotency_key text,
  p_notify boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_existing public.appointments;
  v_dur record;
  v_id uuid;
  v_token text;
  v_service_end timestamptz;
  v_block_end timestamptz;
begin
  -- serialize bookings per staff member (exclusion constraint is the final guard)
  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1 for update;
  if v_staff_id is null then
    raise exception 'Salon nima aktivnega frizerja.' using errcode = 'SF404';
  end if;

  if p_idempotency_key is not null then
    select * into v_existing from public.appointments
      where salon_id = p_salon_id and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('id', v_existing.id, 'startAt', v_existing.start_at,
        'serviceEndAt', v_existing.service_end_at, 'durationMinutes', v_existing.duration_minutes,
        'priceCents', v_existing.price_cents, 'idempotentReplay', true);
    end if;
  end if;

  select * into v_dur from public._resolve_service_duration(p_salon_id, p_service_id, p_customer_id, p_use_preferences);
  if v_dur is null or v_dur.duration_minutes is null then
    raise exception 'Storitev ne obstaja.' using errcode = 'SF404';
  end if;

  v_service_end := p_start_at + make_interval(mins => v_dur.duration_minutes);
  v_block_end := v_service_end + make_interval(mins => v_dur.buffer_minutes);

  if exists (
    select 1 from public.blocked_times bt
    where bt.staff_id = v_staff_id
      and tstzrange(bt.start_at, bt.end_at, '[)') && tstzrange(p_start_at, v_block_end, '[)')
  ) then
    raise exception 'Termin ni več prost.' using errcode = 'SF409';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.appointments (
    salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at,
    duration_minutes, buffer_minutes, price_cents, status, booking_source, customer_note,
    cancellation_token_hash, idempotency_key
  ) values (
    p_salon_id, v_staff_id, p_customer_id, p_service_id, p_start_at, v_service_end, v_block_end,
    v_dur.duration_minutes, v_dur.buffer_minutes, v_dur.price_cents, 'confirmed', p_source, p_note,
    encode(extensions.digest(v_token, 'sha256'), 'hex'), p_idempotency_key
  ) returning id into v_id;

  if p_notify then
    perform public._enqueue_notifications(v_id, 'booking_confirmed', v_token);
  end if;

  return jsonb_build_object('id', v_id, 'startAt', p_start_at, 'serviceEndAt', v_service_end,
    'durationMinutes', v_dur.duration_minutes, 'priceCents', v_dur.price_cents, 'idempotentReplay', false);
end;
$$;

create or replace function public.admin_create_appointment(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_start_at timestamptz,
  p_source public.booking_source default 'manual', p_note text default null,
  p_idempotency_key text default null, p_notify boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if p_source = 'online' then
    raise exception 'Neveljaven vir rezervacije.' using errcode = 'SF422';
  end if;
  if not exists (select 1 from public.customers where id = p_customer_id and salon_id = p_salon_id) then
    raise exception 'Stranka ne obstaja.' using errcode = 'SF404';
  end if;
  return public._create_appointment(p_salon_id, p_service_id, p_customer_id, p_start_at,
    p_source, true, p_note, p_idempotency_key, p_notify);
end;
$$;

-- Public booking: called only by the trusted server (service_role) after the
-- shared availability algorithm has validated the slot.
create or replace function public.public_create_booking(
  p_slug text, p_service_id uuid, p_start_at timestamptz,
  p_first_name text, p_last_name text, p_phone text, p_phone_normalized text, p_email text,
  p_note text, p_marketing_consent boolean, p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salon_id uuid;
  v_min_notice integer;
  v_max_days integer;
  v_customer_id uuid;
  v_result jsonb;
begin
  select s.id, st.min_notice_minutes, st.max_advance_days into v_salon_id, v_min_notice, v_max_days
  from public.salons s
  join public.salon_settings st on st.salon_id = s.id
  join public.services sv on sv.salon_id = s.id and sv.id = p_service_id
  where s.slug = p_slug and s.is_active and st.booking_page_enabled
    and sv.is_active and sv.is_bookable_online;
  if v_salon_id is null then
    raise exception 'Salon ali storitev ni na voljo.' using errcode = 'SF404';
  end if;

  if p_start_at < now() + make_interval(mins => v_min_notice)
     or p_start_at > now() + make_interval(days => v_max_days) then
    raise exception 'Termin ni več na voljo za spletno naročanje.' using errcode = 'SF422';
  end if;

  -- Find or create the customer by normalized phone. An existing profile is
  -- never modified from the public form (identity is not verified).
  select id into v_customer_id from public.customers
    where salon_id = v_salon_id and phone_normalized = p_phone_normalized;
  if v_customer_id is null then
    insert into public.customers (salon_id, first_name, last_name, phone, phone_normalized, email,
                                  marketing_consent, marketing_consent_at)
    values (v_salon_id, p_first_name, coalesce(p_last_name, ''), p_phone, p_phone_normalized,
            nullif(p_email, ''), coalesce(p_marketing_consent, false),
            case when p_marketing_consent then now() end)
    on conflict (salon_id, phone_normalized) where phone_normalized is not null do nothing
    returning id into v_customer_id;
    if v_customer_id is null then
      select id into v_customer_id from public.customers
        where salon_id = v_salon_id and phone_normalized = p_phone_normalized;
    end if;
  end if;

  v_result := public._create_appointment(v_salon_id, p_service_id, v_customer_id, p_start_at,
    'online', false, p_note, p_idempotency_key, true);

  -- If an existing profile had no e-mail, still confirm to the address entered now.
  if not (v_result->>'idempotentReplay')::boolean and nullif(p_email, '') is not null
     and not exists (select 1 from public.notification_outbox o
                     where o.appointment_id = (v_result->>'id')::uuid and o.channel = 'email') then
    insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload)
    select o.salon_id, o.appointment_id, 'email', p_email, o.template_key, o.payload
      from public.notification_outbox o
     where o.appointment_id = (v_result->>'id')::uuid and o.template_key = 'booking_confirmed'
     limit 1;
  end if;

  return v_result;
end;
$$;

-- ===========================================================================
-- Status changes
-- ===========================================================================
create or replace function public._cancel_appointment(p_appointment_id uuid, p_notify boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.appointments
     set status = 'cancelled', cancelled_at = now()
   where id = p_appointment_id and status in ('confirmed', 'in_progress');
  if not found then
    raise exception 'Termina ni mogoče odpovedati.' using errcode = 'SF422';
  end if;
  perform public._cancel_pending_reminders(p_appointment_id);
  if p_notify then
    perform public._enqueue_notifications(p_appointment_id, 'booking_cancelled');
  end if;
end;
$$;

create or replace function public.admin_cancel_appointment(p_appointment_id uuid, p_notify boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salon_id uuid;
begin
  select salon_id into v_salon_id from public.appointments where id = p_appointment_id;
  if v_salon_id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(v_salon_id, '{owner,manager,employee}');
  perform public._cancel_appointment(p_appointment_id, p_notify);
end;
$$;

-- Same error for unknown token / past / already cancelled: no information leak.
create or replace function public.public_cancel_booking(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_start timestamptz;
begin
  select a.id, a.start_at into v_id, v_start
    from public.appointments a
   where a.cancellation_token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
     and a.status = 'confirmed' and a.start_at > now()
   for update;
  if v_id is null then
    raise exception 'Povezava za odpoved ni veljavna.' using errcode = 'SF404';
  end if;
  perform public._cancel_appointment(v_id, true);
  return jsonb_build_object('startAt', v_start);
end;
$$;

create or replace function public.admin_set_appointment_status(p_appointment_id uuid, p_status public.appointment_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salon_id uuid;
begin
  if p_status not in ('in_progress', 'no_show', 'confirmed') then
    raise exception 'Za ta status uporabi namensko akcijo.' using errcode = 'SF422';
  end if;
  select salon_id into v_salon_id from public.appointments where id = p_appointment_id;
  if v_salon_id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(v_salon_id, '{owner,manager,employee}');
  update public.appointments set status = p_status
   where id = p_appointment_id and status in ('confirmed', 'in_progress', 'no_show');
  if not found then
    raise exception 'Statusa ni mogoče spremeniti.' using errcode = 'SF422';
  end if;
  if p_status = 'no_show' then
    perform public._cancel_pending_reminders(p_appointment_id);
  end if;
end;
$$;

create or replace function public.admin_reschedule_appointment(p_appointment_id uuid, p_new_start_at timestamptz, p_notify boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.appointments;
  v_token text;
begin
  select * into a from public.appointments where id = p_appointment_id;
  if a.id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(a.salon_id, '{owner,manager,employee}');
  if a.status <> 'confirmed' then
    raise exception 'Premakniti je mogoče samo potrjen termin.' using errcode = 'SF422';
  end if;
  perform 1 from public.staff_members where id = a.staff_id for update;

  if exists (
    select 1 from public.blocked_times bt
    where bt.staff_id = a.staff_id
      and tstzrange(bt.start_at, bt.end_at, '[)') &&
          tstzrange(p_new_start_at, p_new_start_at + (a.block_end_at - a.start_at), '[)')
  ) then
    raise exception 'Termin ni več prost.' using errcode = 'SF409';
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  -- duration/buffer/price stay as booked (historical snapshot)
  update public.appointments
     set start_at = p_new_start_at,
         service_end_at = p_new_start_at + make_interval(mins => duration_minutes),
         block_end_at = p_new_start_at + make_interval(mins => duration_minutes + buffer_minutes),
         cancellation_token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex')
   where id = p_appointment_id;

  perform public._cancel_pending_reminders(p_appointment_id);
  if p_notify then
    perform public._enqueue_notifications(p_appointment_id, 'booking_rescheduled', v_token);
  end if;
  return jsonb_build_object('id', p_appointment_id, 'startAt', p_new_start_at);
end;
$$;

create or replace function public.admin_complete_appointment(
  p_appointment_id uuid, p_actual_start_at timestamptz, p_actual_end_at timestamptz,
  p_final_price_cents integer default null, p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.appointments;
  v_visit_id uuid;
begin
  select * into a from public.appointments where id = p_appointment_id for update;
  if a.id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(a.salon_id, '{owner,manager,employee}');
  if a.status not in ('confirmed', 'in_progress') then
    raise exception 'Termina ni mogoče zaključiti.' using errcode = 'SF422';
  end if;

  update public.appointments set status = 'completed' where id = a.id;
  perform public._cancel_pending_reminders(a.id);
  insert into public.visits (salon_id, appointment_id, customer_id, service_id, actual_start_at,
                             actual_end_at, final_price_cents, notes)
  values (a.salon_id, a.id, a.customer_id, a.service_id, p_actual_start_at, p_actual_end_at,
          coalesce(p_final_price_cents, a.price_cents), p_notes)
  returning id into v_visit_id;

  if p_final_price_cents is not null and p_final_price_cents <> a.price_cents then
    insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id, details)
    values (a.salon_id, auth.uid(), 'price_override', 'appointment', a.id,
            jsonb_build_object('from', a.price_cents, 'to', p_final_price_cents));
  end if;
  return v_visit_id;
end;
$$;

-- Average actual duration per service for one customer (suggestion only; never auto-applied)
create or replace function public.customer_duration_stats(p_salon_id uuid, p_customer_id uuid)
returns table (service_id uuid, visit_count integer, avg_duration_minutes integer)
language sql
stable
security invoker
set search_path = ''
as $$
  select v.service_id, count(*)::integer, round(avg(v.actual_duration_minutes))::integer
  from public.visits v
  where v.salon_id = p_salon_id and v.customer_id = p_customer_id
  group by v.service_id;
$$;

-- ===========================================================================
-- Outbox worker (service_role only)
-- ===========================================================================
create or replace function public.claim_notifications(p_limit integer default 20)
returns setof public.notification_outbox
language sql
security definer
set search_path = ''
as $$
  update public.notification_outbox o
     set status = 'processing', attempts = o.attempts + 1, locked_at = now()
   where o.id in (
     select id from public.notification_outbox
      where scheduled_at <= now()
        and (
          status = 'pending'
          or (status = 'failed' and attempts < max_attempts)
          or (status = 'processing' and locked_at < now() - interval '10 minutes' and attempts < max_attempts)
        )
      order by scheduled_at
      limit p_limit
      for update skip locked
   )
  returning o.*;
$$;

create or replace function public.mark_notification_sent(p_id uuid, p_provider_message_id text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.notification_outbox
     set status = 'sent', sent_at = now(), provider_message_id = p_provider_message_id,
         error_message = null, locked_at = null, payload = payload - 'cancelToken'
   where id = p_id and status = 'processing';
$$;

create or replace function public.mark_notification_failed(p_id uuid, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.notification_outbox
     set status = 'failed', error_message = left(p_error, 1000), locked_at = null,
         -- exponential backoff: 1, 2, 4, 8 ... minutes
         scheduled_at = now() + make_interval(mins => power(2, greatest(attempts - 1, 0))::integer)
   where id = p_id and status = 'processing';
$$;

-- ===========================================================================
-- Function privileges
-- ===========================================================================
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.is_salon_member(uuid) to authenticated;
grant execute on function public.has_salon_role(uuid, public.salon_role[]) to authenticated;
grant execute on function public.create_salon(text, text, text) to authenticated;
grant execute on function public.admin_availability_data(uuid, uuid, uuid, timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.admin_create_appointment(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean) to authenticated;
grant execute on function public.admin_cancel_appointment(uuid, boolean) to authenticated;
grant execute on function public.admin_set_appointment_status(uuid, public.appointment_status) to authenticated;
grant execute on function public.admin_reschedule_appointment(uuid, timestamptz, boolean) to authenticated;
grant execute on function public.admin_complete_appointment(uuid, timestamptz, timestamptz, integer, text) to authenticated;
grant execute on function public.customer_duration_stats(uuid, uuid) to authenticated;

grant execute on function public.public_salon(text) to service_role;
grant execute on function public.public_availability_data(text, uuid, timestamptz, timestamptz) to service_role;
grant execute on function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text) to service_role;
grant execute on function public.public_cancel_booking(text) to service_role;
grant execute on function public.claim_notifications(integer) to service_role;
grant execute on function public.mark_notification_sent(uuid, text) to service_role;
grant execute on function public.mark_notification_failed(uuid, text) to service_role;

-- Realtime: the dashboard calendar listens to these tables (RLS applies).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.appointments, public.blocked_times;
  end if;
end;
$$;
