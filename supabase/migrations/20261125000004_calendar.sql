-- SalonFlow Faza 4: calendar data, appointment editing, privacy-safe realtime.

-- ===========================================================================
-- Calendar data for one salon and a time range (members only).
-- ===========================================================================
create or replace function public.admin_calendar_data(p_salon_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_tz text;
  v_result jsonb;
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if p_to <= p_from or p_to - p_from > interval '43 days' then
    raise exception 'Neveljavno časovno obdobje.' using errcode = 'SF422';
  end if;

  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1;
  select timezone into v_tz from public.salons where id = p_salon_id;

  select jsonb_build_object(
    'timezone', v_tz,
    'staffId', v_staff_id,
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
        'start', to_char(e.start_time, 'HH24:MI'), 'end', to_char(e.end_time, 'HH24:MI'), 'reason', e.reason))
      from public.schedule_exceptions e
      where e.staff_id = v_staff_id
        and e.exception_date between (p_from at time zone v_tz)::date - 1 and (p_to at time zone v_tz)::date + 1
    ), '[]'::jsonb),
    'appointments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'startAt', a.start_at, 'serviceEndAt', a.service_end_at, 'blockEndAt', a.block_end_at,
        'durationMinutes', a.duration_minutes, 'bufferMinutes', a.buffer_minutes, 'priceCents', a.price_cents,
        'status', a.status, 'source', a.booking_source, 'note', a.customer_note,
        'customer', jsonb_build_object('id', c.id, 'firstName', c.first_name, 'lastName', c.last_name, 'phone', c.phone),
        'service', jsonb_build_object('id', s.id, 'name', s.name)
      ) order by a.start_at)
      from public.appointments a
      join public.customers c on c.id = a.customer_id
      join public.services s on s.id = a.service_id
      where a.salon_id = p_salon_id and a.start_at < p_to and a.block_end_at > p_from
    ), '[]'::jsonb),
    'blocked', coalesce((
      select jsonb_agg(jsonb_build_object('id', bt.id, 'startAt', bt.start_at, 'endAt', bt.end_at, 'reason', bt.reason) order by bt.start_at)
      from public.blocked_times bt
      where bt.salon_id = p_salon_id and bt.start_at < p_to and bt.end_at > p_from
    ), '[]'::jsonb)
  ) into v_result
  from public.salon_settings st
  where st.salon_id = p_salon_id;

  return v_result;
end;
$$;

-- ===========================================================================
-- Edit / move an appointment (single implementation).
--  * time changes keep the booked duration/buffer/price snapshot;
--  * a service change re-resolves duration via _resolve_service_duration
--    (customer preferences apply – the hairdresser knows the customer);
--  * overlaps with other appointments are rejected by the exclusion
--    constraint (23P01), overlaps with blocked time raise SF409.
-- ===========================================================================
create or replace function public.admin_update_appointment(
  p_appointment_id uuid,
  p_start_at timestamptz default null,
  p_service_id uuid default null,
  p_note text default null,
  p_update_note boolean default false,
  p_notify boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.appointments;
  v_start timestamptz;
  v_service uuid;
  v_duration integer;
  v_buffer integer;
  v_price integer;
  v_dur record;
  v_changed boolean;
  v_token text;
begin
  select * into a from public.appointments where id = p_appointment_id for update;
  if a.id is null then
    raise exception 'Termin ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(a.salon_id, '{owner,manager,employee}');
  if a.status <> 'confirmed' then
    raise exception 'Urediti je mogoče samo potrjen termin.' using errcode = 'SF422';
  end if;
  perform 1 from public.staff_members where id = a.staff_id for update;

  v_start := coalesce(p_start_at, a.start_at);
  v_service := coalesce(p_service_id, a.service_id);
  v_duration := a.duration_minutes;
  v_buffer := a.buffer_minutes;
  v_price := a.price_cents;

  if v_service <> a.service_id then
    if not exists (select 1 from public.services where id = v_service and salon_id = a.salon_id and is_active) then
      raise exception 'Storitev ne obstaja.' using errcode = 'SF404';
    end if;
    select * into v_dur from public._resolve_service_duration(a.salon_id, v_service, a.customer_id, true);
    v_duration := v_dur.duration_minutes;
    v_buffer := v_dur.buffer_minutes;
    v_price := v_dur.price_cents;
  end if;

  v_changed := v_start <> a.start_at or v_service <> a.service_id;

  if v_changed and exists (
    select 1 from public.blocked_times bt
    where bt.staff_id = a.staff_id
      and tstzrange(bt.start_at, bt.end_at, '[)') &&
          tstzrange(v_start, v_start + make_interval(mins => v_duration + v_buffer), '[)')
  ) then
    raise exception 'Termin ni več prost.' using errcode = 'SF409';
  end if;

  if v_changed then
    v_token := encode(extensions.gen_random_bytes(32), 'hex');
  end if;

  update public.appointments
     set start_at = v_start,
         service_id = v_service,
         duration_minutes = v_duration,
         buffer_minutes = v_buffer,
         price_cents = v_price,
         service_end_at = v_start + make_interval(mins => v_duration),
         block_end_at = v_start + make_interval(mins => v_duration + v_buffer),
         customer_note = case when p_update_note then nullif(trim(p_note), '') else customer_note end,
         cancellation_token_hash = case when v_changed then encode(extensions.digest(v_token, 'sha256'), 'hex') else cancellation_token_hash end
   where id = p_appointment_id;

  if v_changed then
    perform public._cancel_pending_reminders(p_appointment_id);
    if p_notify then
      perform public._enqueue_notifications(p_appointment_id, 'booking_rescheduled', v_token);
    end if;
    insert into public.audit_logs (salon_id, actor_user_id, action, entity, entity_id, details)
    values (a.salon_id, auth.uid(), 'update', 'appointment', a.id, jsonb_build_object(
      'fromStart', a.start_at, 'toStart', v_start, 'fromService', a.service_id, 'toService', v_service));
  end if;

  return jsonb_build_object('id', a.id, 'startAt', v_start, 'serviceId', v_service,
    'durationMinutes', v_duration, 'bufferMinutes', v_buffer, 'priceCents', v_price, 'changed', v_changed);
end;
$$;

-- The older reschedule entry point now delegates (no duplicated logic).
create or replace function public.admin_reschedule_appointment(p_appointment_id uuid, p_new_start_at timestamptz, p_notify boolean default true)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.admin_update_appointment(p_appointment_id, p_new_start_at, null, null, false, p_notify);
$$;

-- ===========================================================================
-- Realtime: privacy-safe broadcast instead of postgres_changes.
-- Clients receive only {table, op, id} on the private topic
-- "salon:<salon_id>:calendar" and re-fetch through RLS-checked functions.
-- ===========================================================================
create or replace function public.calendar_topic_allowed(p_topic text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_topic is null or p_topic !~ '^salon:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:calendar$' then
    return false;
  end if;
  return public.is_salon_member(split_part(p_topic, ':', 2)::uuid);
end;
$$;

create or replace function public._broadcast_calendar_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_salon uuid;
begin
  if tg_op = 'DELETE' then
    v_id := old.id; v_salon := old.salon_id;
  else
    v_id := new.id; v_salon := new.salon_id;
  end if;
  begin
    perform realtime.send(
      jsonb_build_object('table', tg_table_name, 'op', tg_op, 'id', v_id),
      'calendar_changed',
      'salon:' || v_salon::text || ':calendar',
      true
    );
  exception when others then
    -- A realtime problem must never block or roll back a booking.
    raise warning 'calendar broadcast failed: %', sqlerrm;
  end;
  return null;
end;
$$;

create trigger appointments_broadcast after insert or update or delete on public.appointments
  for each row execute function public._broadcast_calendar_change();
create trigger blocked_times_broadcast after insert or update or delete on public.blocked_times
  for each row execute function public._broadcast_calendar_change();

do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists salon_calendar_broadcast_read on realtime.messages';
    execute $p$create policy salon_calendar_broadcast_read on realtime.messages
      for select to authenticated
      using (realtime.messages.extension = 'broadcast'
             and public.calendar_topic_allowed((select realtime.topic())))$p$;
  end if;

  -- full-row postgres_changes are no longer needed for these tables
  if exists (select 1 from pg_publication_tables
             where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'appointments') then
    alter publication supabase_realtime drop table public.appointments;
  end if;
  if exists (select 1 from pg_publication_tables
             where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'blocked_times') then
    alter publication supabase_realtime drop table public.blocked_times;
  end if;
end;
$$;

-- ===========================================================================
-- Privileges
-- ===========================================================================
revoke execute on function public.admin_calendar_data(uuid, timestamptz, timestamptz) from public, anon;
revoke execute on function public.admin_update_appointment(uuid, timestamptz, uuid, text, boolean, boolean) from public, anon;
revoke execute on function public.calendar_topic_allowed(text) from public, anon;
revoke execute on function public._broadcast_calendar_change() from public, anon, authenticated;
grant execute on function public.admin_calendar_data(uuid, timestamptz, timestamptz) to authenticated;
grant execute on function public.admin_update_appointment(uuid, timestamptz, uuid, text, boolean, boolean) to authenticated;
grant execute on function public.calendar_topic_allowed(text) to authenticated;
