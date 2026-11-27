-- Urnik po dnevih: admin_save_day_plan (per-date working hours planned in advance).
\set ON_ERROR_STOP on

-- a Monday ~100 days ahead (no other test data there)
insert into tests.ctx values ('pd', ((now() at time zone 'Europe/Ljubljana')::date + 100
  - (extract(isodow from (now() at time zone 'Europe/Ljubljana')::date + 100)::int - 1))::text);

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ---------------------------------------------------------------- save a week: custom / closed / regular
select tests.ok((public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
    jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'custom',
      'intervals', '[{"start":"08:00","end":"12:00"},{"start":"14:00","end":"18:00"}]'::jsonb),
    jsonb_build_object('date', (select v::date + 1 from tests.ctx where k = 'pd'), 'mode', 'closed', 'reason', 'Dopust'),
    jsonb_build_object('date', (select v::date + 2 from tests.ctx where k = 'pd'), 'mode', 'regular')
  ))->>'days')::int = 3, 'plan for 3 days saved');

select tests.ok((select count(*) = 2 and bool_and(not is_closed) from public.schedule_exceptions
                 where exception_date = (select v::date from tests.ctx where k = 'pd')), 'custom day: two intervals stored');
select tests.ok((select count(*) = 1 and bool_and(is_closed and reason = 'Dopust') from public.schedule_exceptions
                 where exception_date = (select v::date + 1 from tests.ctx where k = 'pd')), 'closed day with reason');
select tests.ok(not exists (select 1 from public.schedule_exceptions
                 where exception_date = (select v::date + 2 from tests.ctx where k = 'pd')), 'regular day has no override');

-- the shared availability input (calendar + public booking) sees both intervals of that date
select tests.ok((select count(*) = 2 from jsonb_array_elements(public.admin_availability_data(
    (select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'), null,
    (select (v::date)::timestamptz from tests.ctx where k = 'pd'), (select (v::date + 1)::timestamptz from tests.ctx where k = 'pd'))->'exceptions') e
  where e->>'date' = (select v from tests.ctx where k = 'pd') and not (e->>'isClosed')::boolean), 'availability data contains both planned intervals');

-- saving again replaces the day (no leftovers)
select public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'custom', 'intervals', '[{"start":"10:00","end":"14:00"}]'::jsonb)));
select tests.ok((select count(*) = 1 and min(start_time) = '10:00' from public.schedule_exceptions
                 where exception_date = (select v::date from tests.ctx where k = 'pd')), 'saving a day replaces its previous plan');
select tests.ok((select count(*) = 1 from public.schedule_exceptions
                 where exception_date = (select v::date + 1 from tests.ctx where k = 'pd')), 'other days are untouched');

-- back to the regular schedule
select public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'regular')));
select tests.ok(not exists (select 1 from public.schedule_exceptions
                 where exception_date = (select v::date from tests.ctx where k = 'pd')), '"regular" removes the override');

-- ---------------------------------------------------------------- appointments that no longer fit (warning, never cancelled)
insert into tests.ctx select 'pdAppt', public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::uuid from tests.ctx where k = 'custA'),
  ((select v::date + 3 from tests.ctx where k = 'pd') + time '10:00') at time zone 'Europe/Ljubljana', 'phone', null, 'pd-appt-1')->>'id';
select tests.ok((public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v::date + 3 from tests.ctx where k = 'pd'), 'mode', 'closed')))->>'appointmentsOutside')::int = 1,
  'closing a day reports the booked appointment');
select tests.ok((select status = 'confirmed' from public.appointments where id = (select v::uuid from tests.ctx where k = 'pdAppt')),
  'the appointment stays booked');
select tests.ok((public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v::date + 3 from tests.ctx where k = 'pd'), 'mode', 'custom', 'intervals', '[{"start":"12:00","end":"16:00"}]'::jsonb)))->>'appointmentsOutside')::int = 1,
  'appointment outside the new hours is reported');
select tests.ok((public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v::date + 3 from tests.ctx where k = 'pd'), 'mode', 'custom', 'intervals', '[{"start":"09:00","end":"17:00"}]'::jsonb)))->>'appointmentsOutside')::int = 0,
  'appointment inside the new hours is not reported');

select tests.ok(exists (select 1 from public.audit_logs where entity = 'day_plan'), 'plan changes are audited');

-- ---------------------------------------------------------------- validation
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, '[{"date":"2020-01-06","mode":"closed"}]')$q$, (select v from tests.ctx where k = 'salonA')), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'custom', 'intervals', '[{"start":"08:00","end":"12:00"},{"start":"11:00","end":"15:00"}]'::jsonb))), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'custom', 'intervals', '[{"start":"12:00","end":"08:00"}]'::jsonb))), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'custom', 'intervals', '[]'::jsonb))), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'custom', 'intervals',
    '[{"start":"06:00","end":"07:00"},{"start":"07:00","end":"08:00"},{"start":"08:00","end":"09:00"},{"start":"09:00","end":"10:00"},{"start":"10:00","end":"11:00"},{"start":"11:00","end":"12:00"},{"start":"12:00","end":"13:00"}]'::jsonb))), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'closed'),
                    jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'regular'))), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'holiday'))), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, '[{"date":"x","mode":"closed"}]')$q$, (select v from tests.ctx where k = 'salonA')), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, '[]')$q$, (select v from tests.ctx where k = 'salonA')), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  (select jsonb_agg(jsonb_build_object('date', (select v::date from tests.ctx where k = 'pd') + i, 'mode', 'regular')) from generate_series(0, 31) i)), 'SF422');
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (now() at time zone 'Europe/Ljubljana')::date + 400, 'mode', 'closed'))), 'SF422');
select tests.ok((select count(*) = 1 from public.schedule_exceptions where exception_date = (select v::date + 3 from tests.ctx where k = 'pd')),
  'failed saves change nothing');

-- ---------------------------------------------------------------- permissions
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';  -- employee of salon A
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'closed'))), 'SF403');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';  -- owner of salon B
select tests.expect_error(format($q$select public.admin_save_day_plan(%L, %L)$q$, (select v from tests.ctx where k = 'salonA'),
  jsonb_build_array(jsonb_build_object('date', (select v from tests.ctx where k = 'pd'), 'mode', 'closed'))), 'SF403');
reset role;
set role anon;
select tests.expect_error($q$select public.admin_save_day_plan(gen_random_uuid(), '[]')$q$, '42501');
reset role;
select tests.ok(not exists (select 1 from public.schedule_exceptions where exception_date = (select v::date from tests.ctx where k = 'pd')),
  'unauthorized users changed nothing');

\echo 'ALL DAY PLAN SQL TESTS PASSED'
