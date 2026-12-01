-- Sočasnost: sprememba urnika med izračunom prostih terminov in rezervacijo.
-- Every working-hours / schedule-exception change bumps staff_members.schedule_version;
-- public_create_booking refuses (SF409) a slot computed from an older schedule.
\set ON_ERROR_STOP on

-- a Monday ~45 days ahead, 14:00 local (inside the regular hours, inside max advance)
insert into tests.ctx values ('sv', ((now() at time zone 'Europe/Ljubljana')::date + 45
  - (extract(isodow from (now() at time zone 'Europe/Ljubljana')::date + 45)::int - 1))::text);

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
-- the version the customer's slot list was computed with
insert into tests.ctx select 'svVer', public.admin_availability_data((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), null,
  (select (v::date)::timestamptz from tests.ctx where k = 'sv'), (select (v::date + 1)::timestamptz from tests.ctx where k = 'sv'))->>'scheduleVersion';
select tests.ok((select v ~ '^[0-9]+$' from tests.ctx where k = 'svVer'), 'availability data carries scheduleVersion');

-- meanwhile the hairdresser closes that day
select public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v from tests.ctx where k = 'sv'), 'mode', 'closed')));
select tests.ok((select schedule_version > (select v::bigint from tests.ctx where k = 'svVer') from public.staff_members
                 where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active), 'day plan bumps the version');
reset role;

-- the customer submits the slot computed from the old schedule -> refused, nothing created
set role service_role;
select tests.expect_error(format($q$select public.public_create_booking('salon-marko', %L, %L::timestamptz, 'Iva', 'K', '041 222 333', '+38641222333', null, null, false, 'pub:sv-1', %s)$q$,
  (select v from tests.ctx where k = 'serviceA'),
  (select ((v::date + time '14:00') at time zone 'Europe/Ljubljana')::text from tests.ctx where k = 'sv'),
  (select v from tests.ctx where k = 'svVer')), 'SF409');
reset role;
select tests.ok(not exists (select 1 from public.appointments where idempotency_key = 'pub:sv-1'), 'stale slot: no booking');
select tests.ok(not exists (select 1 from public.customers where phone_normalized = '+38641222333'), 'stale slot: no customer left behind');

-- reopening the day with the current version works
set role authenticated;
select public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v from tests.ctx where k = 'sv'), 'mode', 'regular')));
reset role;
set role service_role;
select tests.ok((public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select (v::date + time '14:00') at time zone 'Europe/Ljubljana' from tests.ctx where k = 'sv'),
  'Iva', 'K', '041 222 333', '+38641222333', null, null, false, 'pub:sv-2',
  (select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active))
  ->>'idempotentReplay') = 'false', 'current version: booking succeeds');
reset role;

-- weekly schedule edits bump it too (INSERT / UPDATE / DELETE)
insert into tests.ctx select 'svVer2', schedule_version::text from public.staff_members
  where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active;
update public.working_hours set end_time = end_time where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and weekday = 1;
select tests.ok((select schedule_version > (select v::bigint from tests.ctx where k = 'svVer2') from public.staff_members
                 where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active), 'weekly hours edit bumps the version');

-- other salons are not affected by salon A's changes
insert into tests.ctx select 'svB', schedule_version::text from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonB') and is_active;
update public.working_hours set end_time = end_time where salon_id = (select v::uuid from tests.ctx where k = 'salonA');
select tests.ok((select schedule_version::text = (select v from tests.ctx where k = 'svB') from public.staff_members
                 where salon_id = (select v::uuid from tests.ctx where k = 'salonB') and is_active), 'salon B version unchanged by salon A edits');

-- privileges: helper trigger function is not callable by API roles
select tests.ok(not has_function_privilege('anon', 'public._bump_schedule_version()', 'execute')
            and not has_function_privilege('authenticated', 'public._bump_schedule_version()', 'execute'), 'trigger fn not executable by API roles');
select tests.ok(not has_function_privilege('anon', 'public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint)', 'execute')
            and not has_function_privilege('authenticated', 'public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint)', 'execute'),
  'public booking still only via service_role');

\echo 'ALL SCHEDULE VERSION SQL TESTS PASSED'
