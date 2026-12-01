-- SalonFlow – preverjanje urnika po dnevih (migracija 9) na pravem Supabase projektu (staging).
-- Vse teče v ENI transakciji, ki se na koncu namerno razveljavi (RAISE EXCEPTION):
-- v bazi ne ostanejo testni uporabniki, saloni, rezervacije ali izjeme urnika.
-- Rezultat je v besedilu napake: "DAY PLAN RESULT: <n> ok, <m> FAIL | ...".
-- Sočasnosti ne preverja (zahteva več hkratnih povezav) – glej tests/sql/concurrency.sh.

create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $f$;

do $test$
declare
  r text[] := '{}';
  ok int := 0; bad int := 0;
  ua uuid := 'aaaaaaaa-5a1f-4000-8000-0000000000d1';
  ub uuid := 'bbbbbbbb-5a1f-4000-8000-0000000000d2';
  ue uuid := 'eeeeeeee-5a1f-4000-8000-0000000000d3';
  sa uuid; sb uuid; svc uuid; cust uuid;
  d0 date; v_today date; res jsonb; s text; n int; b boolean; pub jsonb;
  a_tue uuid; a_mon uuid; a_wed uuid;
  wh_before text; wh_after text; appts_before text; appts_after text;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values ('00000000-0000-0000-0000-000000000000', ua, 'authenticated', 'authenticated', 'dayplan-a@salonflow.test', '', now(), now(), now(), '{}', '{}'),
         ('00000000-0000-0000-0000-000000000000', ub, 'authenticated', 'authenticated', 'dayplan-b@salonflow.test', '', now(), now(), now(), '{}', '{}'),
         ('00000000-0000-0000-0000-000000000000', ue, 'authenticated', 'authenticated', 'dayplan-e@salonflow.test', '', now(), now(), now(), '{}', '{}');

  v_today := (now() at time zone 'Europe/Ljubljana')::date;
  d0 := (date_trunc('week', v_today + 9))::date + 7;   -- a Monday 9–16 days ahead

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  sa := public.create_salon('Dayplan A', 'dayplan-a-' || substr(md5(random()::text), 1, 6), 'Ana');
  insert into public.services (salon_id, name, price_cents, default_duration_minutes, buffer_minutes, is_bookable_online)
    values (sa, 'Moško striženje', 1800, 30, 5, true) returning id into svc;
  insert into public.customers (salon_id, first_name, phone, phone_normalized) values (sa, 'Petra', '041 555 111', '+38641555111') returning id into cust;
  -- existing bookings: Mon 13:00 (inside regular 08–16), Tue 10:00, Wed 09:00
  a_mon := (public.admin_create_appointment(sa, svc, cust, ((d0 + time '13:00') at time zone 'Europe/Ljubljana'), 'manual', null, 'dp-1', false)->>'id')::uuid;
  a_tue := (public.admin_create_appointment(sa, svc, cust, ((d0 + 1 + time '10:00') at time zone 'Europe/Ljubljana'), 'manual', null, 'dp-2', false)->>'id')::uuid;
  a_wed := (public.admin_create_appointment(sa, svc, cust, ((d0 + 2 + time '09:00') at time zone 'Europe/Ljubljana'), 'manual', null, 'dp-3', false)->>'id')::uuid;
  perform set_config('role', 'none', true);
  insert into public.salon_memberships (salon_id, user_id, role) values (sa, ue, 'employee');

  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  sb := public.create_salon('Dayplan B', 'dayplan-b-' || substr(md5(random()::text), 1, 6), 'Bor');
  perform set_config('role', 'none', true);

  select string_agg(row(weekday, start_time, end_time, is_open)::text, ',' order by weekday, start_time) into wh_before from public.working_hours where salon_id = sa;
  select string_agg(row(id, start_at, block_end_at, status, price_cents)::text, ',' order by id) into appts_before from public.appointments where salon_id = sa;

  -- ---------------------------------------------------------------- 1. save a whole week (owner A)
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  res := public.admin_save_day_plan(sa, jsonb_build_array(
    jsonb_build_object('date', d0,     'mode', 'custom', 'intervals', '[{"start":"08:00","end":"12:00"},{"start":"14:00","end":"19:00"}]'::jsonb),
    jsonb_build_object('date', d0 + 1, 'mode', 'closed', 'reason', 'Dopust'),
    jsonb_build_object('date', d0 + 2, 'mode', 'regular'),
    jsonb_build_object('date', d0 + 3, 'mode', 'custom', 'intervals', '[{"start":"10:00","end":"14:00"}]'::jsonb),
    jsonb_build_object('date', d0 + 4, 'mode', 'regular')));
  if (res->>'days')::int = 5 and (res->>'rows')::int = 4 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL week save: ' || res::text); end if;
  -- Mon 13:00 falls into the new 12–14 break, Tue is closed, Wed stays inside
  if (res->>'appointmentsOutside')::int = 2 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL outside count: ' || res::text); end if;

  select count(*) into n from public.schedule_exceptions where salon_id = sa and exception_date = d0 and not is_closed
    and ((start_time = '08:00' and end_time = '12:00') or (start_time = '14:00' and end_time = '19:00'));
  if n = 2 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL split day rows'); end if;
  if exists (select 1 from public.schedule_exceptions where salon_id = sa and exception_date = d0 + 1 and is_closed and reason = 'Dopust')
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL closed day'); end if;
  if not exists (select 1 from public.schedule_exceptions where salon_id = sa and exception_date in (d0 + 2, d0 + 4))
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL regular day has rows'); end if;

  -- ---------------------------------------------------------------- 2. existing bookings untouched, no auto-cancel
  perform set_config('role', 'none', true);
  select string_agg(row(id, start_at, block_end_at, status, price_cents)::text, ',' order by id) into appts_after from public.appointments where salon_id = sa;
  if appts_before = appts_after then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL appointments changed'); end if;
  if not exists (select 1 from public.notification_outbox where salon_id = sa and template_key in ('booking_cancelled', 'booking_rescheduled'))
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL cancellation notice created'); end if;
  select string_agg(row(weekday, start_time, end_time, is_open)::text, ',' order by weekday, start_time) into wh_after from public.working_hours where salon_id = sa;
  if wh_before = wh_after then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL regular schedule changed'); end if;
  if exists (select 1 from public.audit_logs where salon_id = sa and entity = 'day_plan' and actor_user_id = ua)
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL audit log'); end if;

  -- ---------------------------------------------------------------- 3. public data reflects the plan, without private reason
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  pub := public.public_availability_data((select slug from public.salons where id = sa), svc,
           (d0 at time zone 'Europe/Ljubljana'), ((d0 + 5) at time zone 'Europe/Ljubljana'));
  if pub::text like '%14:00%' and pub::text like '%19:00%' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL public data lacks plan'); end if;
  if pub::text not like '%Dopust%' and pub::text not like '%Petra%' and pub::text not like '%+38641555111%'
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL public data leaks private text'); end if;
  perform set_config('role', 'none', true);

  -- ---------------------------------------------------------------- 4. back to regular, today allowed, past locked, validation
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  res := public.admin_save_day_plan(sa, jsonb_build_array(jsonb_build_object('date', d0 + 3, 'mode', 'regular')));
  if not exists (select 1 from public.schedule_exceptions where salon_id = sa and exception_date = d0 + 3)
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL back to regular'); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(jsonb_build_object('date', v_today, 'mode', 'regular'))));
  if s = 'none' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL today rejected: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(jsonb_build_object('date', v_today - 1, 'mode', 'closed'))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL past day: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(jsonb_build_object('date', v_today + 400, 'mode', 'closed'))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL >1 year: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(
         jsonb_build_object('date', d0 + 4, 'mode', 'custom', 'intervals', '[{"start":"08:00","end":"10:00"}]'::jsonb),
         jsonb_build_object('date', d0 + 4, 'mode', 'closed'))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL duplicate date: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(
         jsonb_build_object('date', d0 + 4, 'mode', 'custom', 'intervals', '[{"start":"08:00","end":"12:00"},{"start":"11:00","end":"13:00"}]'::jsonb))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL overlap: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(
         jsonb_build_object('date', d0 + 4, 'mode', 'custom', 'intervals', '[{"start":"12:00","end":"12:00"}]'::jsonb))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL end<=start: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(
         jsonb_build_object('date', d0 + 4, 'mode', 'custom', 'intervals',
           '[{"start":"06:00","end":"07:00"},{"start":"08:00","end":"09:00"},{"start":"10:00","end":"11:00"},{"start":"12:00","end":"13:00"},{"start":"14:00","end":"15:00"},{"start":"16:00","end":"17:00"},{"start":"18:00","end":"19:00"}]'::jsonb))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL >6 intervals: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(jsonb_build_object('date', d0 + 4, 'mode', 'vacation'))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL bad mode: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(
         jsonb_build_object('date', d0 + 4, 'mode', 'custom', 'intervals', '[{"start":"8h","end":"9"}]'::jsonb))));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL bad time: ' || s); end if;
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa,
         (select jsonb_agg(jsonb_build_object('date', d0 + g, 'mode', 'regular')) from generate_series(0, 31) g)));
  if s = 'SF422' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL >31 days: ' || s); end if;
  -- atomic: a valid Friday together with an invalid day saves nothing
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(
         jsonb_build_object('date', d0 + 4, 'mode', 'closed'),
         jsonb_build_object('date', v_today - 1, 'mode', 'closed'))));
  if s = 'SF422' and not exists (select 1 from public.schedule_exceptions where salon_id = sa and exception_date = d0 + 4)
     then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL not atomic: ' || s); end if;

  -- ---------------------------------------------------------------- 5. isolation and roles
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(jsonb_build_object('date', d0 + 4, 'mode', 'closed'))));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL B saves plan of A: ' || s); end if;
  select count(*) into n from public.schedule_exceptions where salon_id = sa;
  if n = 0 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL B reads A exceptions'); end if;
  update public.schedule_exceptions set reason = 'X' where salon_id = sa; get diagnostics n = row_count;
  if n = 0 then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL B updates A exceptions'); end if;
  -- B's own salon is unaffected by A's plan
  if not exists (select 1 from public.schedule_exceptions where salon_id = sb) then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL B has rows'); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ue, 'role', 'authenticated')::text, true);
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(jsonb_build_object('date', d0 + 4, 'mode', 'closed'))));
  if s = 'SF403' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL employee saves plan: ' || s); end if;

  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('role', 'anon', true);
  s := pg_temp.err(format($q$select public.admin_save_day_plan(%L, %L)$q$, sa, jsonb_build_array(jsonb_build_object('date', d0 + 4, 'mode', 'closed'))));
  if s = '42501' then ok := ok + 1; else bad := bad + 1; r := array_append(r, 'FAIL anon executes: ' || s); end if;

  perform set_config('role', 'none', true);
  raise exception 'DAY PLAN RESULT: % ok, % FAIL | %', ok, bad, array_to_string(r, ' | ');
end
$test$;
