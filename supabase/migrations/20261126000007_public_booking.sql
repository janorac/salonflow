-- SalonFlow Faza 6: public booking support.

-- ===========================================================================
-- Cancellation token for the public flow only.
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
  v_constraint text;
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

  begin
    insert into public.appointments (
      salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at,
      duration_minutes, buffer_minutes, price_cents, status, booking_source, customer_note,
      cancellation_token_hash, idempotency_key
    ) values (
      p_salon_id, v_staff_id, p_customer_id, p_service_id, p_start_at, v_service_end, v_block_end,
      v_dur.duration_minutes, v_dur.buffer_minutes, v_dur.price_cents, 'confirmed', p_source, p_note,
      encode(extensions.digest(v_token, 'sha256'), 'hex'), p_idempotency_key
    ) returning id into v_id;
  exception when unique_violation then
    -- A concurrent request with the same idempotency key won the race:
    -- return its booking instead of an error.
    get stacked diagnostics v_constraint = constraint_name;
    if p_idempotency_key is null or v_constraint <> 'appointments_salon_id_idempotency_key_key' then
      raise;
    end if;
    select * into v_existing from public.appointments
      where salon_id = p_salon_id and idempotency_key = p_idempotency_key;
    return jsonb_build_object('id', v_existing.id, 'startAt', v_existing.start_at,
      'serviceEndAt', v_existing.service_end_at, 'durationMinutes', v_existing.duration_minutes,
      'priceCents', v_existing.price_cents, 'idempotentReplay', true);
  end;

  if p_notify then
    perform public._enqueue_notifications(v_id, 'booking_confirmed', v_token);
  end if;

  -- cancelToken is returned so the PUBLIC flow can show the customer a cancel link
  -- right away; every admin entry point strips it from its result.
  return jsonb_build_object('id', v_id, 'startAt', p_start_at, 'serviceEndAt', v_service_end,
    'durationMinutes', v_dur.duration_minutes, 'priceCents', v_dur.price_cents, 'idempotentReplay', false,
    'cancelToken', v_token);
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
  if not exists (select 1 from public.services where id = p_service_id and salon_id = p_salon_id and is_active) then
    raise exception 'Storitev ne obstaja ali ni aktivna.' using errcode = 'SF404';
  end if;
  return public._create_appointment(p_salon_id, p_service_id, p_customer_id, p_start_at,
    p_source, true, p_note, p_idempotency_key, p_notify) - 'cancelToken';
end;
$$;

create or replace function public.admin_create_appointment_new_customer(
  p_salon_id uuid, p_service_id uuid, p_start_at timestamptz,
  p_first_name text, p_last_name text, p_phone text, p_phone_normalized text, p_email text,
  p_source public.booking_source default 'manual', p_note text default null,
  p_idempotency_key text default null, p_notify boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.appointments;
  v_customer_id uuid;
  v_reused boolean := false;
  v_result jsonb;
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if p_source = 'online' then
    raise exception 'Neveljaven vir rezervacije.' using errcode = 'SF422';
  end if;
  if not exists (select 1 from public.services where id = p_service_id and salon_id = p_salon_id and is_active) then
    raise exception 'Storitev ne obstaja ali ni aktivna.' using errcode = 'SF404';
  end if;

  -- same lock as _create_appointment (re-entrant within this transaction)
  perform 1 from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1 for update;

  if p_idempotency_key is not null then
    select * into v_existing from public.appointments
      where salon_id = p_salon_id and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('id', v_existing.id, 'startAt', v_existing.start_at,
        'serviceEndAt', v_existing.service_end_at, 'durationMinutes', v_existing.duration_minutes,
        'priceCents', v_existing.price_cents, 'idempotentReplay', true, 'customerId', v_existing.customer_id,
        'customerReused', true);
    end if;
  end if;

  if p_phone_normalized is not null then
    select id into v_customer_id from public.customers
      where salon_id = p_salon_id and phone_normalized = p_phone_normalized;
    v_reused := v_customer_id is not null;
  end if;
  if v_customer_id is null then
    insert into public.customers (salon_id, first_name, last_name, phone, phone_normalized, email)
    values (p_salon_id, p_first_name, coalesce(p_last_name, ''), nullif(p_phone, ''), p_phone_normalized, nullif(p_email, ''))
    returning id into v_customer_id;
  end if;

  v_result := public._create_appointment(p_salon_id, p_service_id, v_customer_id, p_start_at,
    p_source, true, p_note, p_idempotency_key, p_notify);
  return (v_result - 'cancelToken') || jsonb_build_object('customerId', v_customer_id, 'customerReused', v_reused);
end;
$$;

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

  -- what the confirmation screen needs (no personal data of anybody)
  return v_result || jsonb_build_object(
    'serviceName', (select name from public.services where id = p_service_id),
    'salonName', (select name from public.salons where id = v_salon_id));
end;
$$;

-- "/book/manage" is a static route: the slug "manage" is reserved.
alter table public.salons add constraint salons_slug_not_reserved check (slug not in ('manage'));

-- ===========================================================================
-- Public replay: the server prefixes public keys with "pub:" so they can never
-- collide with (or reveal) admin bookings.
-- ===========================================================================
create or replace function public.public_find_booking_by_key(p_slug text, p_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', a.id, 'startAt', a.start_at, 'serviceEndAt', a.service_end_at,
    'durationMinutes', a.duration_minutes, 'priceCents', a.price_cents, 'serviceName', sv.name,
    'salonName', s.name, 'idempotentReplay', true)
  from public.appointments a
  join public.salons s on s.id = a.salon_id
  join public.services sv on sv.id = a.service_id
  where s.slug = p_slug and p_key like 'pub:%' and a.idempotency_key = p_key and a.booking_source = 'online';
$$;

-- ===========================================================================
-- Booking details for the holder of the cancellation token ("manage booking").
-- Only salon + service + time; never customer data. Unknown token -> null.
-- ===========================================================================
create or replace function public.public_booking_by_token(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'salonName', s.name, 'salonSlug', s.slug, 'salonPhone', s.phone, 'salonAddress', s.address,
    'serviceName', sv.name, 'startAt', a.start_at, 'serviceEndAt', a.service_end_at,
    'durationMinutes', a.duration_minutes, 'priceCents', a.price_cents, 'timezone', s.timezone,
    'status', case when a.status in ('confirmed', 'in_progress') then 'confirmed' else a.status::text end,
    'canCancel', a.status = 'confirmed' and a.start_at > now())
  from public.appointments a
  join public.salons s on s.id = a.salon_id
  join public.services sv on sv.id = a.service_id
  where p_token is not null and length(p_token) between 32 and 128
    and a.cancellation_token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
$$;

-- ===========================================================================
-- Rate limiting (fixed window), shared by all app instances.
-- Keys are built by the server from a SHA-256 of the client IP (no raw IPs).
-- ===========================================================================
create table public.rate_limit_buckets (
  key text primary key check (char_length(key) <= 200),
  window_start timestamptz not null,
  hits integer not null
);
alter table public.rate_limit_buckets enable row level security;
revoke all on public.rate_limit_buckets from anon, authenticated;

create or replace function public.rate_limit_hit(p_key text, p_limit integer, p_window_seconds integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start timestamptz;
  v_hits integer;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'Neveljavna omejitev.' using errcode = 'SF422';
  end if;
  insert into public.rate_limit_buckets as b (key, window_start, hits)
  values (p_key, now(), 1)
  on conflict (key) do update
    set hits = case when b.window_start <= now() - make_interval(secs => p_window_seconds) then 1 else b.hits + 1 end,
        window_start = case when b.window_start <= now() - make_interval(secs => p_window_seconds) then now() else b.window_start end
  returning window_start, hits into v_start, v_hits;

  -- opportunistic cleanup of old buckets (~1% of calls)
  if random() < 0.01 then
    delete from public.rate_limit_buckets where window_start < now() - interval '1 day';
  end if;

  return jsonb_build_object(
    'allowed', v_hits <= p_limit,
    'remaining', greatest(p_limit - v_hits, 0),
    'retryAfterSeconds', greatest(ceil(extract(epoch from (v_start + make_interval(secs => p_window_seconds) - now())))::integer, 1));
end;
$$;

-- ===========================================================================
-- Privileges
-- ===========================================================================
revoke execute on function public.public_find_booking_by_key(text, text) from public, anon, authenticated;
revoke execute on function public.public_booking_by_token(text) from public, anon, authenticated;
revoke execute on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.public_find_booking_by_key(text, text) to service_role;
grant execute on function public.public_booking_by_token(text) to service_role;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;
grant select, insert, update, delete on public.rate_limit_buckets to service_role;
