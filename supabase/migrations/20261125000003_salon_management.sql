-- SalonFlow Faza 3: salon management helpers (atomic, role-checked).

-- New services go to the end of the list.
create or replace function public.services_default_sort_order()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.sort_order = 0 then
    select coalesce(max(sort_order), 0) + 1 into new.sort_order
      from public.services where salon_id = new.salon_id;
  end if;
  return new;
end;
$$;
create trigger services_sort_order before insert on public.services
  for each row execute function public.services_default_sort_order();

-- Move a service one position up (-1) or down (+1).
create or replace function public.admin_move_service(p_service_id uuid, p_direction integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salon_id uuid;
  v_ids uuid[];
  v_pos integer;
  v_swap integer;
begin
  select salon_id into v_salon_id from public.services where id = p_service_id;
  if v_salon_id is null then
    raise exception 'Storitev ne obstaja.' using errcode = 'SF404';
  end if;
  perform public._require_role(v_salon_id, '{owner,manager}');

  select array_agg(id order by sort_order, name) into v_ids
    from public.services where salon_id = v_salon_id;
  v_pos := array_position(v_ids, p_service_id);
  v_swap := v_pos + sign(p_direction)::integer;
  if v_swap < 1 or v_swap > array_length(v_ids, 1) then
    return;
  end if;
  v_ids[v_pos] := v_ids[v_swap];
  v_ids[v_swap] := p_service_id;

  update public.services s set sort_order = x.ord
    from unnest(v_ids) with ordinality as x(id, ord)
   where s.id = x.id and s.sort_order is distinct from x.ord;
end;
$$;

-- Replace the whole weekly schedule in one transaction.
-- p_intervals: [{"weekday":1,"start":"08:00","end":"16:00"}, ...]
create or replace function public.admin_save_working_hours(p_salon_id uuid, p_intervals jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_count integer;
begin
  perform public._require_role(p_salon_id, '{owner,manager}');
  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1;
  if v_staff_id is null then
    raise exception 'Salon nima aktivnega frizerja.' using errcode = 'SF404';
  end if;
  if jsonb_typeof(p_intervals) <> 'array' or jsonb_array_length(p_intervals) > 70 then
    raise exception 'Neveljaven urnik.' using errcode = 'SF422';
  end if;

  create temporary table if not exists pg_temp.sf_hours (weekday smallint, start_time time, end_time time) on commit drop;
  delete from pg_temp.sf_hours;
  begin
    insert into pg_temp.sf_hours
    select (e->>'weekday')::smallint, (e->>'start')::time, (e->>'end')::time
      from jsonb_array_elements(p_intervals) e;
  exception when others then
    raise exception 'Neveljaven zapis časa.' using errcode = 'SF422';
  end;

  if exists (select 1 from pg_temp.sf_hours where weekday not between 1 and 7 or end_time <= start_time) then
    raise exception 'Konec mora biti za začetkom.' using errcode = 'SF422';
  end if;
  if exists (
    select 1 from pg_temp.sf_hours a join pg_temp.sf_hours b
      on a.weekday = b.weekday and a.ctid <> b.ctid
     and a.start_time < b.end_time and b.start_time < a.end_time
  ) then
    raise exception 'Intervali istega dne se prekrivajo.' using errcode = 'SF422';
  end if;

  delete from public.working_hours where staff_id = v_staff_id;
  insert into public.working_hours (salon_id, staff_id, weekday, start_time, end_time)
  select p_salon_id, v_staff_id, weekday, start_time, end_time from pg_temp.sf_hours;
  get diagnostics v_count = row_count;

  insert into public.audit_logs (salon_id, actor_user_id, action, entity, details)
  values (p_salon_id, auth.uid(), 'update', 'working_hours', jsonb_build_object('intervals', v_count));
  return v_count;
end;
$$;

-- Closed days / special working days for a date range (replaces existing entries for those dates).
create or replace function public.admin_set_schedule_exception(
  p_salon_id uuid, p_from date, p_to date, p_is_closed boolean,
  p_start time default null, p_end time default null, p_reason text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_count integer;
begin
  perform public._require_role(p_salon_id, '{owner,manager}');
  if p_to < p_from or p_to - p_from > 92 then
    raise exception 'Obdobje je lahko dolgo največ 3 mesece.' using errcode = 'SF422';
  end if;
  if not p_is_closed and (p_start is null or p_end is null or p_end <= p_start) then
    raise exception 'Za poseben delovni dan vpišite začetek in konec.' using errcode = 'SF422';
  end if;
  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1;
  if v_staff_id is null then
    raise exception 'Salon nima aktivnega frizerja.' using errcode = 'SF404';
  end if;

  delete from public.schedule_exceptions
   where staff_id = v_staff_id and exception_date between p_from and p_to;
  insert into public.schedule_exceptions (salon_id, staff_id, exception_date, is_closed, start_time, end_time, reason)
  select p_salon_id, v_staff_id, d::date, p_is_closed,
         case when p_is_closed then null else p_start end,
         case when p_is_closed then null else p_end end,
         nullif(trim(p_reason), '')
    from generate_series(p_from, p_to, interval '1 day') d;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Block time (break, private appointment, absence). Any salon member.
-- Returns the number of active appointments that overlap (UI warns; booking engine ignores the slot anyway).
create or replace function public.admin_add_blocked_time(
  p_salon_id uuid, p_start_at timestamptz, p_end_at timestamptz, p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_id uuid;
  v_overlaps integer;
begin
  perform public._require_role(p_salon_id, '{owner,manager,employee}');
  if p_end_at <= p_start_at or p_end_at - p_start_at > interval '31 days' then
    raise exception 'Neveljaven čas blokade.' using errcode = 'SF422';
  end if;
  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1 for update;
  if v_staff_id is null then
    raise exception 'Salon nima aktivnega frizerja.' using errcode = 'SF404';
  end if;

  insert into public.blocked_times (salon_id, staff_id, start_at, end_at, reason)
  values (p_salon_id, v_staff_id, p_start_at, p_end_at, nullif(trim(p_reason), ''))
  returning id into v_id;

  select count(*) into v_overlaps from public.appointments a
   where a.staff_id = v_staff_id and a.status in ('confirmed', 'in_progress')
     and a.start_at < p_end_at and a.block_end_at > p_start_at;

  return jsonb_build_object('id', v_id, 'overlappingAppointments', v_overlaps);
end;
$$;

-- Customer detail statistics incl. duration suggestion input.
create or replace function public.customer_service_summary(p_customer_id uuid)
returns table (
  service_id uuid, service_name text, default_duration_minutes integer, default_buffer_minutes integer,
  custom_duration_minutes integer, custom_buffer_minutes integer, preference_notes text,
  visit_count integer, avg_actual_minutes integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.id, s.name, s.default_duration_minutes, s.buffer_minutes,
         p.custom_duration_minutes, p.custom_buffer_minutes, p.notes,
         coalesce(v.cnt, 0)::integer, v.avg_min
    from public.customers c
    join public.services s on s.salon_id = c.salon_id
    left join public.customer_service_preferences p on p.customer_id = c.id and p.service_id = s.id
    left join lateral (
      select count(*) cnt, round(avg(actual_duration_minutes))::integer avg_min
        from public.visits where customer_id = c.id and service_id = s.id
    ) v on true
   where c.id = p_customer_id
     and (s.is_active or p.id is not null or v.cnt > 0)
   order by s.sort_order, s.name;
$$;

revoke execute on function public.services_default_sort_order() from public, anon, authenticated;
revoke execute on function public.admin_move_service(uuid, integer) from public, anon;
revoke execute on function public.admin_save_working_hours(uuid, jsonb) from public, anon;
revoke execute on function public.admin_set_schedule_exception(uuid, date, date, boolean, time, time, text) from public, anon;
revoke execute on function public.admin_add_blocked_time(uuid, timestamptz, timestamptz, text) from public, anon;
revoke execute on function public.customer_service_summary(uuid) from public, anon;
grant execute on function public.admin_move_service(uuid, integer) to authenticated;
grant execute on function public.admin_save_working_hours(uuid, jsonb) to authenticated;
grant execute on function public.admin_set_schedule_exception(uuid, date, date, boolean, time, time, text) to authenticated;
grant execute on function public.admin_add_blocked_time(uuid, timestamptz, timestamptz, text) to authenticated;
grant execute on function public.customer_service_summary(uuid) to authenticated;
