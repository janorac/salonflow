-- Faza 3: services, schedule, exceptions, blocked times, customer summary.
-- Runs after 10_*.test.sql (reuses tests.* helpers and ctx).
\set ON_ERROR_STOP on

-- ---------------------------------------------------------------- services ordering
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
with x as (
  insert into public.services (salon_id, name, default_duration_minutes)
  values ((select v::uuid from tests.ctx where k = 'salonA'), 'Brada', 15) returning id)
insert into tests.ctx select 'serviceBeard', id from x;
select tests.ok((select sort_order from public.services where id = (select v::uuid from tests.ctx where k = 'serviceBeard'))
  > (select sort_order from public.services where id = (select v::uuid from tests.ctx where k = 'serviceA')),
  'new service is appended at the end');
select public.admin_move_service((select v::uuid from tests.ctx where k = 'serviceBeard'), -1);
select tests.ok((select sort_order from public.services where id = (select v::uuid from tests.ctx where k = 'serviceBeard'))
  < (select sort_order from public.services where id = (select v::uuid from tests.ctx where k = 'serviceA')),
  'service moved up');
select public.admin_move_service((select v::uuid from tests.ctx where k = 'serviceBeard'), -1); -- already first: no-op
select tests.ok((select count(distinct sort_order) = count(*) from public.services
  where salon_id = (select v::uuid from tests.ctx where k = 'salonA')), 'sort orders stay unique');

-- ---------------------------------------------------------------- working hours
select tests.ok(public.admin_save_working_hours((select v::uuid from tests.ctx where k = 'salonA'),
  '[{"weekday":1,"start":"08:00","end":"12:00"},{"weekday":1,"start":"13:00","end":"17:00"},{"weekday":6,"start":"09:00","end":"13:00"}]') = 3,
  'weekly schedule saved atomically');
select tests.ok((select count(*) from public.working_hours where salon_id = (select v::uuid from tests.ctx where k = 'salonA')) = 3,
  'old schedule replaced');
select tests.expect_error(format($q$select public.admin_save_working_hours(%L, '[{"weekday":1,"start":"08:00","end":"12:00"},{"weekday":1,"start":"11:00","end":"14:00"}]')$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF422');
select tests.expect_error(format($q$select public.admin_save_working_hours(%L, '[{"weekday":2,"start":"12:00","end":"08:00"}]')$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF422');
select tests.expect_error(format($q$select public.admin_save_working_hours(%L, '[{"weekday":2,"start":"nope","end":"08:00"}]')$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF422');
select tests.ok((select count(*) from public.working_hours where salon_id = (select v::uuid from tests.ctx where k = 'salonA')) = 3,
  'invalid schedule leaves the previous one intact');

-- ---------------------------------------------------------------- exceptions
select tests.ok(public.admin_set_schedule_exception((select v::uuid from tests.ctx where k = 'salonA'),
  current_date + 10, current_date + 16, true, null, null, 'Dopust') = 7, 'vacation range creates 7 closed days');
select tests.ok(public.admin_set_schedule_exception((select v::uuid from tests.ctx where k = 'salonA'),
  current_date + 12, current_date + 12, false, '10:00', '14:00', 'Posebni dan') = 1, 'special day replaces closed day');
select tests.ok((select count(*) from public.schedule_exceptions where salon_id = (select v::uuid from tests.ctx where k = 'salonA')) = 7,
  'no duplicate exceptions for the same date');
select tests.expect_error(format($q$select public.admin_set_schedule_exception(%L, current_date, current_date + 200, true)$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF422');

-- ---------------------------------------------------------------- blocked time + availability input
select tests.ok((public.admin_add_blocked_time((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::timestamptz from tests.ctx where k = 't0') + interval '1 hour 30 minutes',
  (select v::timestamptz from tests.ctx where k = 't0') + interval '2 hours', 'Zasebno'))->>'overlappingAppointments' = '2',
  'blocking over an appointment reports the overlap');
select tests.ok(jsonb_array_length(public.admin_availability_data((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), null, now(), now() + interval '30 days')->'exceptions') = 7,
  'availability data includes exceptions');

-- ---------------------------------------------------------------- customer summary (individual duration UI)
select tests.ok((select custom_duration_minutes = 20 and visit_count = 1 and avg_actual_minutes = 22
  from public.customer_service_summary((select v::uuid from tests.ctx where k = 'custA'))
  where service_id = (select v::uuid from tests.ctx where k = 'serviceA')),
  'customer summary shows custom duration and actual average');
-- upsert of preference (PostgREST upsert = insert ... on conflict)
insert into public.customer_service_preferences (salon_id, customer_id, service_id, custom_duration_minutes)
values ((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'custA'),
        (select v::uuid from tests.ctx where k = 'serviceA'), 25)
on conflict (customer_id, service_id) do update set custom_duration_minutes = excluded.custom_duration_minutes;
select tests.ok((select custom_duration_minutes from public.customer_service_preferences
  where customer_id = (select v::uuid from tests.ctx where k = 'custA')) = 25, 'preference upsert works under RLS');

-- duplicate phone in same salon is rejected
select tests.expect_error(format($q$insert into public.customers (salon_id, first_name, phone_normalized) values (%L, 'Dvojnik', '+38641111111')$q$,
  (select v from tests.ctx where k = 'salonA')), '23505');

-- ---------------------------------------------------------------- roles
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003'; -- employee
select tests.expect_error(format($q$select public.admin_save_working_hours(%L, '[]')$q$, (select v from tests.ctx where k = 'salonA')), 'SF403');
select tests.expect_error(format($q$select public.admin_move_service(%L, 1)$q$, (select v from tests.ctx where k = 'serviceA')), 'SF403');
select tests.expect_error(format($q$select public.admin_set_schedule_exception(%L, current_date, current_date, true)$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF403');
select tests.ok((public.admin_add_blocked_time((select v::uuid from tests.ctx where k = 'salonA'),
  -- fixed local time (18:00) so the block never collides with other tests, whatever time the suite runs
  (date_trunc('day', now() at time zone 'Europe/Ljubljana') + interval '20 days 18 hours') at time zone 'Europe/Ljubljana',
  (date_trunc('day', now() at time zone 'Europe/Ljubljana') + interval '20 days 19 hours') at time zone 'Europe/Ljubljana',
  'Zobozdravnik'))->>'id' is not null,
  'employee can block time');
with u as (update public.salon_settings set min_notice_minutes = 0 returning 1)
select tests.ok((select count(*) from u) = 0, 'employee cannot change booking settings');
with u as (update public.salons set name = 'X' returning 1)
select tests.ok((select count(*) from u) = 0, 'employee cannot rename salon');

set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002'; -- other salon owner
select tests.expect_error(format($q$select public.admin_add_blocked_time(%L, now() + interval '1 day', now() + interval '1 day 1 hour')$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF403');
select tests.ok((select count(*) from public.customer_service_summary((select v::uuid from tests.ctx where k = 'custA'))) = 0,
  'other salon gets nothing from customer summary');
with u as (update public.salon_settings set min_notice_minutes = 0 where salon_id = (select v::uuid from tests.ctx where k = 'salonA') returning 1)
select tests.ok((select count(*) from u) = 0, 'other salon cannot change settings of salon A');
reset role;

set role anon;
select tests.expect_error($q$select public.customer_service_summary(gen_random_uuid())$q$, '42501');
select tests.expect_error($q$select public.admin_move_service(gen_random_uuid(), 1)$q$, '42501');
reset role;

\echo 'ALL PHASE 3 SQL TESTS PASSED'
