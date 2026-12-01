-- ROLLBACK of 20261201000010_schedule_version.sql (NOT a migration: run manually only if needed).
-- Restores the previous functions under their original names and removes the version column.
begin;
drop function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint);
drop function public.admin_create_appointment(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean, bigint);
drop function public.admin_create_appointment_new_customer(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean, bigint);
drop function public.admin_update_appointment(uuid, timestamptz, uuid, text, boolean, boolean, bigint);
alter function public._public_create_booking_v1(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text) rename to public_create_booking;
alter function public._admin_create_appointment_v1(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean) rename to admin_create_appointment;
alter function public._admin_create_appointment_new_customer_v1(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean) rename to admin_create_appointment_new_customer;
alter function public._admin_update_appointment_v1(uuid, timestamptz, uuid, text, boolean, boolean) rename to admin_update_appointment;
grant execute on function public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text) to service_role;
grant execute on function public.admin_create_appointment(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean) to authenticated;
grant execute on function public.admin_create_appointment_new_customer(uuid, uuid, timestamptz, text, text, text, text, text, public.booking_source, text, text, boolean) to authenticated;
grant execute on function public.admin_update_appointment(uuid, timestamptz, uuid, text, boolean, boolean) to authenticated;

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


revoke execute on function public._availability_data(uuid, uuid, uuid, boolean, timestamptz, timestamptz, uuid) from public, anon, authenticated;

drop trigger working_hours_bump_schedule_version on public.working_hours;
drop trigger schedule_exceptions_bump_schedule_version on public.schedule_exceptions;
drop function public._assert_schedule_version(uuid, bigint);
drop function public._bump_schedule_version();
alter table public.staff_members drop column schedule_version;
commit;
