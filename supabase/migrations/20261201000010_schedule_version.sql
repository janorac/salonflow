-- Concurrency: schedule change vs. booking.
-- A customer may pick a slot from an older schedule while the hairdresser closes the day.
-- The DB only checked overlaps and blocked time, not working hours, so such a booking could
-- still succeed and would also be missing from the day-plan warning.
-- Fix (optimistic concurrency, no duplicated working-hours logic):
--   * every change of working_hours / schedule_exceptions bumps staff_members.schedule_version;
--   * availability data carries scheduleVersion;
--   * public_create_booking takes the per-staff lock and refuses (SF409) when the version
--     differs from the one the slot was computed with.

alter table public.staff_members add column schedule_version bigint not null default 0;

create or replace function public._bump_schedule_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    update public.staff_members set schedule_version = schedule_version + 1 where id = old.staff_id;
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.staff_id is distinct from old.staff_id) then
    update public.staff_members set schedule_version = schedule_version + 1 where id = new.staff_id;
  end if;
  return null;
end;
$$;

create trigger working_hours_bump_schedule_version
  after insert or update or delete on public.working_hours
  for each row execute function public._bump_schedule_version();
create trigger schedule_exceptions_bump_schedule_version
  after insert or update or delete on public.schedule_exceptions
  for each row execute function public._bump_schedule_version();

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
    'scheduleVersion', (select sm.schedule_version from public.staff_members sm where sm.id = v_staff_id),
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


drop function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text);

create or replace function public.public_create_booking(
  p_slug text, p_service_id uuid, p_start_at timestamptz,
  p_first_name text, p_last_name text, p_phone text, p_phone_normalized text, p_email text,
  p_note text, p_marketing_consent boolean, p_idempotency_key text,
  p_schedule_version bigint default null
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
  v_version bigint;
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

  -- The slot was computed by lib/availability from a schedule snapshot (scheduleVersion).
  -- Take the per-staff lock now (the same lock _create_appointment and admin_save_day_plan
  -- take) and refuse if the schedule changed since that snapshot: the hours the customer
  -- saw may no longer be valid. The working-hours rules stay in one place (lib/availability).
  if p_schedule_version is not null then
    select schedule_version into v_version from public.staff_members
      where salon_id = v_salon_id and is_active order by created_at limit 1 for update;
    if v_version is distinct from p_schedule_version then
      raise exception 'Urnik se je vmes spremenil. Izberite termin znova.' using errcode = 'SF409';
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


revoke execute on function public._bump_schedule_version() from public, anon, authenticated;
revoke execute on function public._availability_data(uuid, uuid, uuid, boolean, timestamptz, timestamptz, uuid) from public, anon, authenticated;
revoke execute on function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint) from public, anon, authenticated;
grant execute on function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint) to service_role;
