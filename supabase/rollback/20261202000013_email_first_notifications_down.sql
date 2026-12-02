-- Rollback of 20261202000013_email_first_notifications.sql (staging only, with the owner's approval).
-- Restores the previous function bodies (migrations 2, 7, 12), then drops the new columns.
-- Queued outbox rows are left as they are.

drop function if exists public._enqueue_notifications(uuid, text, text, boolean);
create function public._enqueue_notifications(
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
revoke all on function public._enqueue_notifications(uuid, text, text) from public, anon, authenticated, service_role;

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

create or replace function public._anonymize_customer(p_customer_id uuid, p_actor uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.customers;
begin
  -- Same lock order as every booking function (staff row first): a booking for this customer that
  -- runs at the same time either commits before the check below (and blocks anonymization) or waits.
  perform 1 from public.staff_members st
    where st.salon_id = (select c.salon_id from public.customers c where c.id = p_customer_id)
    order by st.id for update;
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
  update public.appointments set customer_note = null, cancellation_token_hash = null
   where customer_id = v_c.id and (customer_note is not null or cancellation_token_hash is not null);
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
               'status', a.status, 'source', a.booking_source, 'customerNote', a.customer_note, 'createdAt', a.created_at,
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

drop function if exists public._notification_channels(uuid);
drop function if exists public.admin_notification_usage(uuid);
drop function if exists public.record_delivery_event(text, text, timestamptz, text);
drop function if exists public.reserve_sms_units(uuid, uuid, integer);
drop function if exists public._sms_units_used(uuid, text, boolean);
drop index if exists public.notification_outbox_provider_msg_idx;
drop index if exists public.notification_outbox_salon_sms_month_idx;
alter table public.notification_outbox drop column if exists sms_units, drop column if exists delivery_status,
  drop column if exists delivered_at, drop column if exists delivery_detail;

revoke update (min_notice_minutes, max_advance_days, slot_interval_minutes, reminder_hours_before,
               booking_page_enabled, privacy_notice, retention_months) on public.salon_settings from authenticated;
grant update on public.salon_settings to authenticated;
alter table public.appointments drop column if exists notify_email;
alter table public.salon_settings drop column if exists sms_monthly_limit, drop column if exists sms_enabled;
