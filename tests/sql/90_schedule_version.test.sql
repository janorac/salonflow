-- Sočasnost: sprememba urnika med izračunom prostih terminov in rezervacijo.
-- Every working-hours / schedule-exception change bumps staff_members.schedule_version;
-- booking entry points refuse (SF412) a slot computed from an older schedule.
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
  (select v from tests.ctx where k = 'svVer')), 'SF412');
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


-- ---------------------------------------------------------------- idempotent replay after a schedule change
set role authenticated;
select public.admin_save_day_plan((select v::uuid from tests.ctx where k = 'salonA'), jsonb_build_array(
  jsonb_build_object('date', (select v::date + 1 from tests.ctx where k = 'sv'), 'mode', 'closed')));
reset role;
set role service_role;
select tests.ok((public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select (v::date + time '14:00') at time zone 'Europe/Ljubljana' from tests.ctx where k = 'sv'),
  'Iva', 'K', '041 222 333', '+38641222333', null, null, false, 'pub:sv-2', (select v::bigint from tests.ctx where k = 'svVer'))
  ->>'idempotentReplay') = 'true', 'repeated request (same key, old version) returns the existing booking');
reset role;

-- ---------------------------------------------------------------- admin: stale "inside working hours" check is refused
set role authenticated;
insert into tests.ctx select 'svAdm', (select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active)::text;
select public.admin_set_schedule_exception((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::date + 7 from tests.ctx where k = 'sv'), (select v::date + 7 from tests.ctx where k = 'sv'), true, null, null, 'Seminar');
select tests.ok((select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active) > (select v::bigint from tests.ctx where k = 'svAdm'), 'schedule exception bumps the version');
select tests.expect_error(format($q$select public.admin_create_appointment(%L, %L, %L, %L::timestamptz, 'phone', null, 'adm-sv-1', true, %s)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 'custA'),
  (select ((v::date + 7 + time '14:00') at time zone 'Europe/Ljubljana')::text from tests.ctx where k = 'sv'),
  (select v from tests.ctx where k = 'svAdm')), 'SF412');
select tests.ok(not exists (select 1 from public.appointments where idempotency_key = 'adm-sv-1'), 'admin stale check: nothing booked');
select tests.expect_error(format($q$select public.admin_create_appointment_new_customer(%L, %L, %L::timestamptz, 'Nova', 'S', null, null, null, 'phone', null, 'adm-sv-2', true, %s)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceA'),
  (select ((v::date + 7 + time '14:00') at time zone 'Europe/Ljubljana')::text from tests.ctx where k = 'sv'),
  (select v from tests.ctx where k = 'svAdm')), 'SF412');
select tests.ok(not exists (select 1 from public.customers where first_name = 'Nova' and last_name = 'S'), 'admin stale check: no customer created');
-- explicit "book outside working hours" (no version) still works
select tests.ok((public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custA'), (select (v::date + 7 + time '14:00') at time zone 'Europe/Ljubljana' from tests.ctx where k = 'sv'),
  'phone', null, 'adm-sv-3', true))->>'idempotentReplay' = 'false', 'explicitly confirmed outside-hours booking still possible');
-- moving an appointment with a stale version is refused, nothing changes
select tests.expect_error(format($q$select public.admin_update_appointment((select id from public.appointments where idempotency_key = 'adm-sv-3'), %L::timestamptz, null, null, false, false, %s)$q$,
  (select ((v::date + 7 + time '15:00') at time zone 'Europe/Ljubljana')::text from tests.ctx where k = 'sv'),
  (select v from tests.ctx where k = 'svAdm')), 'SF412');
select tests.ok((select start_at = (select (v::date + 7 + time '14:00') at time zone 'Europe/Ljubljana' from tests.ctx where k = 'sv')
  from public.appointments where idempotency_key = 'adm-sv-3'), 'stale move: appointment unchanged');
select tests.ok((public.admin_update_appointment((select id from public.appointments where idempotency_key = 'adm-sv-3'),
  (select (v::date + 7 + time '15:00') at time zone 'Europe/Ljubljana' from tests.ctx where k = 'sv'), null, null, false, false, (select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active)))->>'changed' = 'true',
  'move with the current version works');
-- old call shape (no version) still works (previous app version stays compatible)
select tests.ok((public.admin_update_appointment((select id from public.appointments where idempotency_key = 'adm-sv-3'),
  (select (v::date + 7 + time '16:00') at time zone 'Europe/Ljubljana' from tests.ctx where k = 'sv'), null, null, false, false))->>'changed' = 'true',
  'move without a version (old app) works');
select tests.expect_error(format($q$select public.admin_update_appointment((select id from public.appointments where idempotency_key = 'adm-sv-3'), now() + interval '50 days', null, null, false, false, 0)$q$), 'SF412');

-- every path that changes the schedule bumps the version
insert into tests.ctx select 'svP1', (select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active)::text;
select public.admin_save_working_hours((select v::uuid from tests.ctx where k = 'salonA'),
  '[{"weekday":1,"start":"08:00","end":"12:00"},{"weekday":1,"start":"13:00","end":"17:00"},{"weekday":6,"start":"09:00","end":"13:00"}]');
select tests.ok((select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active) > (select v::bigint from tests.ctx where k = 'svP1'), 'weekly schedule save bumps the version');
insert into tests.ctx select 'svP2', (select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active)::text;
delete from public.schedule_exceptions where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and reason = 'Seminar';
select tests.ok((select schedule_version from public.staff_members where salon_id = (select v::uuid from tests.ctx where k = 'salonA') and is_active) > (select v::bigint from tests.ctx where k = 'svP2'), 'deleting an exception bumps the version');
reset role;

-- B cannot use A's wrappers
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
set role authenticated;
select tests.expect_error(format($q$select public.admin_create_appointment(%L, %L, %L, now() + interval '9 days', 'phone', null, 'b-x', true, 1)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 'custA')), 'SF403');
reset role;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

-- originals are not callable by API roles
select tests.ok(not has_function_privilege('authenticated', 'public._admin_create_appointment_v1(uuid, uuid, uuid, timestamptz, public.booking_source, text, text, boolean)', 'execute')
            and not has_function_privilege('authenticated', 'public._admin_update_appointment_v1(uuid, timestamptz, uuid, text, boolean, boolean)', 'execute')
            and not has_function_privilege('service_role', 'public._public_create_booking_v1(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text)', 'execute')
            and not has_function_privilege('anon', 'public._assert_schedule_version(uuid, bigint)', 'execute'), 'internal functions not callable by API roles');

-- privileges: helper trigger function is not callable by API roles
select tests.ok(not has_function_privilege('anon', 'public._bump_schedule_version()', 'execute')
            and not has_function_privilege('authenticated', 'public._bump_schedule_version()', 'execute'), 'trigger fn not executable by API roles');
select tests.ok(not has_function_privilege('anon', 'public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint)', 'execute')
            and not has_function_privilege('authenticated', 'public.public_create_booking(text, uuid, timestamptz, text, text, text, text, text, text, boolean, text, bigint)', 'execute'),
  'public booking still only via service_role');

\echo 'ALL SCHEDULE VERSION SQL TESTS PASSED'
