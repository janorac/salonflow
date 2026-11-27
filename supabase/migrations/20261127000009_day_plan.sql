-- Načrt po dnevih: the hairdresser plans working hours for each individual date in advance.
-- Stored as schedule_exceptions (one row per interval, or one is_closed row); a date without
-- rows follows the regular weekly schedule. The availability algorithm already supports
-- several intervals per date, so public booking and the calendar use the plan automatically.

-- p_days: [{"date":"2026-12-07","mode":"regular"|"custom"|"closed",
--           "intervals":[{"start":"08:00","end":"12:00"}, ...], "reason":"..."}]
create or replace function public.admin_save_day_plan(p_salon_id uuid, p_days jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff_id uuid;
  v_tz text;
  v_today date;
  v_saved integer := 0;
  v_outside integer;
  v_dates date[];
begin
  perform public._require_role(p_salon_id, '{owner,manager}');
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) = 0 or jsonb_array_length(p_days) > 31 then
    raise exception 'Shranite lahko od 1 do 31 dni naenkrat.' using errcode = 'SF422';
  end if;

  select id into v_staff_id from public.staff_members
    where salon_id = p_salon_id and is_active order by created_at limit 1 for update;
  if v_staff_id is null then
    raise exception 'Salon nima aktivnega frizerja.' using errcode = 'SF404';
  end if;
  select timezone into v_tz from public.salons where id = p_salon_id;
  v_today := (now() at time zone v_tz)::date;

  create temporary table if not exists pg_temp.sf_plan (
    d date, mode text, start_time time, end_time time, reason text
  ) on commit drop;
  delete from pg_temp.sf_plan;

  begin
    insert into pg_temp.sf_plan (d, mode, start_time, end_time, reason)
    select (day->>'date')::date, day->>'mode', (iv->>'start')::time, (iv->>'end')::time,
           nullif(trim(left(day->>'reason', 200)), '')
      from jsonb_array_elements(p_days) day
      left join lateral jsonb_array_elements(
        case when day->>'mode' = 'custom' then coalesce(day->'intervals', '[]'::jsonb) else '[null]'::jsonb end
      ) iv on true;
  exception when others then
    raise exception 'Neveljaven zapis datuma ali časa.' using errcode = 'SF422';
  end;

  if exists (select 1 from pg_temp.sf_plan where d is null or mode is null or mode not in ('regular', 'custom', 'closed')) then
    raise exception 'Neveljaven dan v načrtu.' using errcode = 'SF422';
  end if;
  if exists (select 1 from pg_temp.sf_plan where d < v_today) then
    raise exception 'Preteklih dni ni mogoče spreminjati.' using errcode = 'SF422';
  end if;
  if exists (select 1 from pg_temp.sf_plan where d > v_today + 366) then
    raise exception 'Načrtujete lahko največ eno leto vnaprej.' using errcode = 'SF422';
  end if;
  if (select count(*) from jsonb_array_elements(p_days)) <> (select count(distinct e->>'date') from jsonb_array_elements(p_days) e) then
    raise exception 'Vsak dan je lahko v načrtu samo enkrat.' using errcode = 'SF422';
  end if;
  if exists (select 1 from pg_temp.sf_plan where mode = 'custom'
             and (start_time is null or end_time is null or end_time <= start_time)) then
    raise exception 'Konec mora biti za začetkom.' using errcode = 'SF422';
  end if;
  if exists (select 1 from pg_temp.sf_plan where mode = 'custom' group by d having count(*) > 6) then
    raise exception 'Največ 6 intervalov na dan.' using errcode = 'SF422';
  end if;
  if exists (
    select 1 from pg_temp.sf_plan a join pg_temp.sf_plan b
      on a.d = b.d and a.mode = 'custom' and b.mode = 'custom' and a.ctid <> b.ctid
     and a.start_time < b.end_time and b.start_time < a.end_time
  ) then
    raise exception 'Intervali istega dne se prekrivajo.' using errcode = 'SF422';
  end if;

  select array_agg(distinct d) into v_dates from pg_temp.sf_plan;

  delete from public.schedule_exceptions where staff_id = v_staff_id and exception_date = any (v_dates);
  insert into public.schedule_exceptions (salon_id, staff_id, exception_date, is_closed, start_time, end_time, reason)
  select p_salon_id, v_staff_id, d, mode = 'closed',
         case when mode = 'custom' then start_time end, case when mode = 'custom' then end_time end, reason
    from pg_temp.sf_plan where mode in ('custom', 'closed');
  get diagnostics v_saved = row_count;

  -- active appointments on these dates that no longer fit into the working time (warning only;
  -- they stay booked, like blocked time over an appointment)
  select count(*) into v_outside
    from public.appointments a
   where a.staff_id = v_staff_id and a.status in ('confirmed', 'in_progress')
     and (a.start_at at time zone v_tz)::date = any (v_dates)
     and not exists (
       select 1
         from (
           select e.start_time s, e.end_time e2 from public.schedule_exceptions e
            where e.staff_id = v_staff_id and e.exception_date = (a.start_at at time zone v_tz)::date and not e.is_closed
           union all
           select w.start_time, w.end_time from public.working_hours w
            where w.staff_id = v_staff_id and w.is_open
              and w.weekday = extract(isodow from (a.start_at at time zone v_tz))::int
              and not exists (select 1 from public.schedule_exceptions e
                               where e.staff_id = v_staff_id and e.exception_date = (a.start_at at time zone v_tz)::date)
         ) iv
        where (a.start_at at time zone v_tz)::time >= iv.s
          and (a.block_end_at at time zone v_tz) <= ((a.start_at at time zone v_tz)::date + iv.e2)
     );

  insert into public.audit_logs (salon_id, actor_user_id, action, entity, details)
  values (p_salon_id, auth.uid(), 'update', 'day_plan',
          jsonb_build_object('from', (select min(x) from unnest(v_dates) x), 'to', (select max(x) from unnest(v_dates) x),
                             'days', cardinality(v_dates)));

  return jsonb_build_object('days', cardinality(v_dates), 'rows', v_saved, 'appointmentsOutside', v_outside);
end;
$$;

revoke execute on function public.admin_save_day_plan(uuid, jsonb) from public, anon;
grant execute on function public.admin_save_day_plan(uuid, jsonb) to authenticated;
