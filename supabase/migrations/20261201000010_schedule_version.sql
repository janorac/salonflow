-- Concurrency: schedule change vs. booking (public AND admin).
-- A slot is computed by lib/availability from a schedule snapshot. Meanwhile the hairdresser
-- may close the day or change the hours. The DB only re-checked overlaps and blocked time,
-- not working hours, so:
--   * a customer could still book on a day that was just closed;
--   * an admin booking that lib/availability had accepted as "inside working hours"
--     could end up outside the CURRENT hours without the explicit confirmation.
-- Fix (optimistic concurrency; the working-hours rules stay only in lib/availability):
--   * every change of working_hours / schedule_exceptions bumps staff_members.schedule_version;
--   * availability data carries scheduleVersion;
--   * the booking entry points take an optional p_schedule_version; under the per-staff lock
--     (the same lock _create_appointment and admin_save_day_plan take, so the check and the
--     insert are in ONE transaction) they refuse with SF412 when the version changed.
-- The existing functions are kept unchanged (renamed to *_v1, not callable by API roles);
-- the public names become thin wrappers. Without p_schedule_version the behaviour is the
-- same as before, so the previous app version keeps working.
-- Rollback: supabase/rollback/20261201000010_schedule_version_down.sql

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

-- Takes the per-staff lock and compares the version (no-op when p_expected is null).
create or replace function public._assert_schedule_version(p_salon_id uuid, p_expected bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version bigint;
begin
  if p_expected is null then
    return;
  end if;
  select schedule_version into v_version from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1 for update;
  if v_version is distinct from p_expected then
    raise exception 'Urnik se je vmes spremenil. Izberite termin znova.' using errcode = 'SF412';
  end if;
end;
$$;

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


-- ---------------------------------------------------------------------------- keep originals
alter function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text) rename to _public_create_booking_v1;
alter function public.admin_create_appointment(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean) rename to _admin_create_appointment_v1;
alter function public.admin_create_appointment_new_customer(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean) rename to _admin_create_appointment_new_customer_v1;
alter function public.admin_update_appointment(uuid, timestamptz, uuid, text, boolean, boolean) rename to _admin_update_appointment_v1;

-- ---------------------------------------------------------------------------- wrappers
create function public.public_create_booking(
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
begin
  select id into v_salon_id from public.salons where slug = p_slug;
  -- A repeated request whose booking already exists is answered with that booking even
  -- if the schedule changed since (idempotent replay comes before the version check).
  if v_salon_id is not null and not (p_idempotency_key is not null and exists (
       select 1 from public.appointments where salon_id = v_salon_id and idempotency_key = p_idempotency_key)) then
    perform public._assert_schedule_version(v_salon_id, p_schedule_version);
  end if;
  return public._public_create_booking_v1(p_slug, p_service_id, p_start_at, p_first_name, p_last_name, p_phone,
    p_phone_normalized, p_email, p_note, p_marketing_consent, p_idempotency_key);
end;
$$;

create function public.admin_create_appointment(
  p_salon_id uuid, p_service_id uuid, p_customer_id uuid, p_start_at timestamptz,
  p_source public.booking_source default 'manual', p_note text default null,
  p_idempotency_key text default null, p_notify boolean default true,
  p_schedule_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if not (p_idempotency_key is not null and exists (
       select 1 from public.appointments where salon_id = p_salon_id and idempotency_key = p_idempotency_key)) then
    perform public._assert_schedule_version(p_salon_id, p_schedule_version);
  end if;
  return public._admin_create_appointment_v1(p_salon_id, p_service_id, p_customer_id, p_start_at,
    p_source, p_note, p_idempotency_key, p_notify);
end;
$$;

create function public.admin_create_appointment_new_customer(
  p_salon_id uuid, p_service_id uuid, p_start_at timestamptz,
  p_first_name text, p_last_name text, p_phone text, p_phone_normalized text, p_email text,
  p_source public.booking_source default 'manual', p_note text default null,
  p_idempotency_key text default null, p_notify boolean default true,
  p_schedule_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if not (p_idempotency_key is not null and exists (
       select 1 from public.appointments where salon_id = p_salon_id and idempotency_key = p_idempotency_key)) then
    perform public._assert_schedule_version(p_salon_id, p_schedule_version);
  end if;
  return public._admin_create_appointment_new_customer_v1(p_salon_id, p_service_id, p_start_at, p_first_name,
    p_last_name, p_phone, p_phone_normalized, p_email, p_source, p_note, p_idempotency_key, p_notify);
end;
$$;

create function public.admin_update_appointment(
  p_appointment_id uuid,
  p_start_at timestamptz default null,
  p_service_id uuid default null,
  p_note text default null,
  p_update_note boolean default false,
  p_notify boolean default true,
  p_schedule_version bigint default null
)
returns jsonb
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
  -- lock order stays: staff member (here) -> appointment (inside _v1)
  perform public._assert_schedule_version(v_salon_id, p_schedule_version);
  return public._admin_update_appointment_v1(p_appointment_id, p_start_at, p_service_id, p_note, p_update_note, p_notify);
end;
$$;

-- ---------------------------------------------------------------------------- privileges
revoke execute on function public._bump_schedule_version() from public, anon, authenticated;
revoke execute on function public._assert_schedule_version(uuid, bigint) from public, anon, authenticated;
revoke execute on function public._availability_data(uuid, uuid, uuid, boolean, timestamptz, timestamptz, uuid) from public, anon, authenticated;
revoke execute on function public._public_create_booking_v1(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text) from public, anon, authenticated, service_role;
revoke execute on function public._admin_create_appointment_v1(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean) from public, anon, authenticated;
revoke execute on function public._admin_create_appointment_new_customer_v1(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean) from public, anon, authenticated;
revoke execute on function public._admin_update_appointment_v1(uuid, timestamptz, uuid, text, boolean, boolean) from public, anon, authenticated;

revoke execute on function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint) from public, anon, authenticated;
grant execute on function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint) to service_role;
revoke execute on function public.admin_create_appointment(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean, bigint) from public, anon;
grant execute on function public.admin_create_appointment(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean, bigint) to authenticated;
revoke execute on function public.admin_create_appointment_new_customer(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean, bigint) from public, anon;
grant execute on function public.admin_create_appointment_new_customer(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean, bigint) to authenticated;
revoke execute on function public.admin_update_appointment(uuid, timestamptz, uuid, text, boolean, boolean, bigint) from public, anon;
grant execute on function public.admin_update_appointment(uuid, timestamptz, uuid, text, boolean, boolean, bigint) to authenticated;
