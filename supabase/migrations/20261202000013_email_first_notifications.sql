-- Obvestila: e-pošta je privzeti kanal, SMS izbirno po salonu z mesečno omejitvijo (brez nenadzorovanih stroškov),
-- e-poštni opomnik pred terminom, e-pošta, vpisana ob javni rezervaciji, velja tudi za poznejša obvestila tega termina.
-- Adds columns and replaces functions; existing rows are not modified (sms_enabled = false for all salons).

-- ===========================================================================
-- 1. Columns
-- ===========================================================================
alter table public.salon_settings
  add column if not exists sms_enabled boolean not null default false,
  add column if not exists sms_monthly_limit integer not null default 0 check (sms_monthly_limit between 0 and 10000);
comment on column public.salon_settings.sms_enabled is 'SMS obvestila (plačljiva) – vklopi upravljavec platforme, ne salon.';
comment on column public.salon_settings.sms_monthly_limit is 'Največ SMS sporočil na koledarski mesec; nad mejo gre le e-pošta.';

alter table public.appointments add column if not exists notify_email text check (char_length(notify_email) <= 254);
comment on column public.appointments.notify_email is 'E-pošta, vpisana ob javni rezervaciji, kadar profil stranke nima e-pošte (profil se iz javnega obrazca ne spreminja).';

-- Salons edit their booking settings, but cannot switch on paid SMS or raise the limit themselves.
revoke update on public.salon_settings from authenticated;
grant update (min_notice_minutes, max_advance_days, slot_interval_minutes, reminder_hours_before,
              booking_page_enabled, privacy_notice, retention_months) on public.salon_settings to authenticated;

-- ===========================================================================
-- 2. Which channels were queued for a booking confirmation (booleans only, no addresses)
-- ===========================================================================
create or replace function public._notification_channels(p_appointment_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'email', exists (select 1 from public.notification_outbox o where o.appointment_id = p_appointment_id
                      and o.channel = 'email' and o.template_key in ('booking_confirmed', 'booking_rescheduled')),
    'sms', exists (select 1 from public.notification_outbox o where o.appointment_id = p_appointment_id
                    and o.channel = 'sms' and o.template_key in ('booking_confirmed', 'booking_rescheduled')));
$$;

-- ===========================================================================
-- 3. Queueing: e-mail first; SMS only when the salon has it enabled and is under its monthly limit.
--    Reminders on every queued channel. p_email_only: add the e-mail messages only (public flow).
-- ===========================================================================
drop function if exists public._enqueue_notifications(uuid, text, text);
create function public._enqueue_notifications(
  p_appointment_id uuid, p_template text, p_cancel_token text default null, p_email_only boolean default false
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
  v_email text;
  v_sms boolean;
  v_needed integer;
  v_used integer;
begin
  select ap.*, c.first_name, c.phone_normalized, c.email customer_email, s.name salon_name, s.phone salon_phone,
         s.slug salon_slug, s.timezone, sv.name service_name, st.reminder_hours_before, st.sms_enabled, st.sms_monthly_limit
    into a
  from public.appointments ap
  join public.customers c on c.id = ap.customer_id
  join public.salons s on s.id = ap.salon_id
  join public.salon_settings st on st.salon_id = ap.salon_id
  join public.services sv on sv.id = ap.service_id
  where ap.id = p_appointment_id;
  if not found then
    return;
  end if;

  v_payload := jsonb_build_object(
    'customerFirstName', a.first_name, 'salonName', a.salon_name, 'salonPhone', a.salon_phone,
    'salonSlug', a.salon_slug, 'serviceName', a.service_name, 'startAt', a.start_at,
    'durationMinutes', a.duration_minutes, 'timezone', a.timezone
  );
  if p_cancel_token is not null then
    v_payload := v_payload || jsonb_build_object('cancelToken', p_cancel_token);
  end if;
  v_reminder_at := a.start_at - make_interval(hours => a.reminder_hours_before);
  if p_template not in ('booking_confirmed', 'booking_rescheduled') or v_reminder_at <= now() + interval '30 minutes' then
    v_reminder_at := null;
  end if;

  -- e-mail (default channel)
  v_email := coalesce(nullif(a.customer_email, ''), nullif(a.notify_email, ''));
  if v_email is not null then
    insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload)
      values (a.salon_id, a.id, 'email', v_email, p_template, v_payload);
    if v_reminder_at is not null then
      insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload, scheduled_at)
        values (a.salon_id, a.id, 'email', v_email, 'reminder', v_payload - 'cancelToken', v_reminder_at);
    end if;
  end if;
  if p_email_only then
    return;
  end if;

  -- SMS (optional, paid): only when enabled for the salon and still under this month's limit
  v_sms := a.sms_enabled and a.phone_normalized is not null and a.sms_monthly_limit > 0;
  if v_sms then
    v_needed := 1 + (v_reminder_at is not null)::int;
    -- serialize the count per salon so parallel bookings cannot overshoot the limit
    perform pg_advisory_xact_lock(hashtext('sms_quota:' || a.salon_id::text));
    select count(*) into v_used from public.notification_outbox o
     where o.salon_id = a.salon_id and o.channel = 'sms' and o.status <> 'cancelled'
       and o.created_at >= date_trunc('month', now() at time zone a.timezone) at time zone a.timezone;
    if v_used + v_needed > a.sms_monthly_limit then
      v_sms := false;
    end if;
  end if;
  if v_sms then
    insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload)
      values (a.salon_id, a.id, 'sms', a.phone_normalized, p_template, v_payload);
    if v_reminder_at is not null then
      insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload, scheduled_at)
        values (a.salon_id, a.id, 'sms', a.phone_normalized, 'reminder', v_payload - 'cancelToken', v_reminder_at);
    end if;
  end if;
end;
$$;

-- ===========================================================================
-- 4. Public booking (body of migration 7, renamed to _v1 in migration 10): the e-mail entered for a
--    profile without e-mail is kept on the appointment, so confirmation, reminder, change and
--    cancellation all reach it. The result tells the confirmation screen which channels were queued.
-- ===========================================================================
create or replace function public._public_create_booking_v1(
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

  -- Existing profile without an e-mail: notify the address entered now for THIS booking only
  -- (stored on the appointment, the profile is never changed from the public form).
  if not (v_result->>'idempotentReplay')::boolean and nullif(p_email, '') is not null
     and not exists (select 1 from public.customers c where c.id = v_customer_id and nullif(c.email, '') is not null) then
    update public.appointments set notify_email = left(p_email, 254) where id = (v_result->>'id')::uuid;
    perform public._enqueue_notifications((v_result->>'id')::uuid, 'booking_confirmed', v_result->>'cancelToken', true);
  end if;

  -- what the confirmation screen needs (no personal data of anybody)
  return v_result || jsonb_build_object(
    'serviceName', (select name from public.services where id = p_service_id),
    'salonName', (select name from public.salons where id = v_salon_id),
    'notifications', public._notification_channels((v_result->>'id')::uuid));
end;
$$;

-- ===========================================================================
-- 5. Confirmation / manage page and booking form: which channels apply (booleans only)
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
    'canCancel', a.status = 'confirmed' and a.start_at > now(),
    'notifications', public._notification_channels(a.id),
    'calendarUid', encode(extensions.digest(a.id::text || ':saloncic-ics', 'sha256'), 'hex'))
  from public.appointments a
  join public.salons s on s.id = a.salon_id
  join public.services sv on sv.id = a.service_id
  where p_token is not null and length(p_token) between 32 and 128
    and a.cancellation_token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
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
    'smsNotifications', st.sms_enabled and st.sms_monthly_limit > 0,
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
-- 6. GDPR functions of migration 12 also cover appointments.notify_email
-- ===========================================================================
create or replace function public._anonymize_customer(p_customer_id uuid, p_actor uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.customers;
begin
  select * into v_c from public.customers where id = p_customer_id for update;
  if not found then
    raise exception 'Stranka ne obstaja.' using errcode = 'SF404';
  end if;
  if v_c.anonymized_at is not null then
    return false; -- already done (idempotent)
  end if;
  if exists (select 1 from public.appointments a
              where a.customer_id = v_c.id and a.status in ('confirmed', 'in_progress') and a.block_end_at > now()) then
    raise exception 'Stranka ima prihodnje termine. Najprej jih odpovejte.' using errcode = 'SF422';
  end if;

  update public.customers
     set first_name = 'Anonimizirana', last_name = 'stranka', phone = null, phone_normalized = null, email = null,
         notes = null, marketing_consent = false, marketing_consent_at = null, anonymized_at = now()
   where id = v_c.id;
  delete from public.customer_service_preferences where customer_id = v_c.id;
  update public.appointments set customer_note = null, cancellation_token_hash = null, notify_email = null
   where customer_id = v_c.id and (customer_note is not null or cancellation_token_hash is not null or notify_email is not null);
  update public.visits set notes = null where customer_id = v_c.id and notes is not null;
  update public.notification_outbox o
     set recipient = 'anonimizirano', payload = '{}'::jsonb, error_message = null,
         status = case when o.status in ('pending', 'processing', 'failed') then 'cancelled'::public.notification_status else o.status end,
         claim_token = null, locked_at = null
    from public.appointments a
   where a.id = o.appointment_id and a.customer_id = v_c.id;

  insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id, details)
  values (v_c.salon_id, p_actor, 'anonymize', 'customer', v_c.id, jsonb_build_object('reason', p_reason));
  return true;
end;
$$;

create or replace function public.admin_export_customer(p_customer_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.customers;
  v_tz text;
begin
  select * into v_c from public.customers where id = p_customer_id;
  if not found then
    raise exception 'Stranka ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(v_c.salon_id, '{owner,manager}');
  select s.timezone into v_tz from public.salons s where s.id = v_c.salon_id;

  insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id)
  values (v_c.salon_id, auth.uid(), 'export', 'customer', v_c.id);

  return jsonb_build_object(
    'exportedAt', now(),
    'salon', (select jsonb_build_object('name', s.name, 'address', s.address, 'phone', s.phone, 'email', s.email)
                from public.salons s where s.id = v_c.salon_id),
    'customer', jsonb_build_object(
      'firstName', v_c.first_name, 'lastName', v_c.last_name, 'phone', v_c.phone, 'email', v_c.email,
      'notes', v_c.notes, 'marketingConsent', v_c.marketing_consent, 'marketingConsentAt', v_c.marketing_consent_at,
      'createdAt', v_c.created_at, 'updatedAt', v_c.updated_at, 'anonymizedAt', v_c.anonymized_at),
    'servicePreferences', coalesce((
      select jsonb_agg(jsonb_build_object('service', s.name, 'customDurationMinutes', p.custom_duration_minutes,
                                          'customBufferMinutes', p.custom_buffer_minutes, 'notes', p.notes) order by s.name)
        from public.customer_service_preferences p join public.services s on s.id = p.service_id
       where p.customer_id = v_c.id), '[]'::jsonb),
    'appointments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'start', to_char(a.start_at at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI'),
               'service', s.name, 'durationMinutes', a.duration_minutes, 'priceCents', a.price_cents,
               'status', a.status, 'source', a.booking_source, 'customerNote', a.customer_note, 'contactEmail', a.notify_email,
               'createdAt', a.created_at,
               'visit', case when v.id is null then null else jsonb_build_object(
                 'actualStart', v.actual_start_at, 'actualEnd', v.actual_end_at, 'finalPriceCents', v.final_price_cents,
                 'notes', v.notes) end)
             order by a.start_at)
        from public.appointments a
        join public.services s on s.id = a.service_id
        left join public.visits v on v.appointment_id = a.id
       where a.customer_id = v_c.id), '[]'::jsonb),
    'notifications', coalesce((
      select jsonb_agg(jsonb_build_object('channel', o.channel, 'type', o.template_key, 'recipient', o.recipient,
                                          'status', o.status, 'scheduledAt', o.scheduled_at, 'sentAt', o.sent_at)
                       order by o.created_at)
        from public.notification_outbox o join public.appointments a on a.id = o.appointment_id
       where a.customer_id = v_c.id), '[]'::jsonb)
  );
end;
$$;

-- ===========================================================================
-- 7. Privileges
-- ===========================================================================
revoke all on function public._enqueue_notifications(uuid, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public._notification_channels(uuid) from public, anon, authenticated, service_role;
