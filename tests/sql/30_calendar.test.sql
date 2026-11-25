-- Faza 4: calendar data, appointment editing/moving, realtime privacy.
-- Runs after 10_* and 20_* (reuses tests.* helpers and ctx).
\set ON_ERROR_STOP on

insert into tests.ctx values ('t1', ((select v::timestamptz from tests.ctx where k = 't0') + interval '1 day')::text);

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
with x as (
  insert into public.customers (salon_id, first_name, last_name, phone_normalized)
  values ((select v::uuid from tests.ctx where k = 'salonA'), 'Cene', 'Car', '+38640333444') returning id)
insert into tests.ctx select 'custC', id from x;

insert into tests.ctx select 'apX', (public.admin_create_appointment(
  (select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custA'), (select v::timestamptz from tests.ctx where k = 't1'), 'phone'))->>'id';
insert into tests.ctx select 'apY', (public.admin_create_appointment(
  (select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custC'), (select v::timestamptz from tests.ctx where k = 't1') + interval '1 hour'))->>'id';
select tests.ok((select duration_minutes = 25 and buffer_minutes = 0 and booking_source = 'phone'
  from public.appointments where id = (select v::uuid from tests.ctx where k = 'apX')),
  'admin booking uses current customer preference (25 min, buffer 0)');

-- ---------------------------------------------------------------- calendar data
insert into tests.ctx select 'cal', public.admin_calendar_data((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::timestamptz from tests.ctx where k = 't1') - interval '10 hours',
  (select v::timestamptz from tests.ctx where k = 't1') + interval '14 hours')::text;
select tests.ok((select jsonb_array_length(v::jsonb->'appointments') = 2 from tests.ctx where k = 'cal'),
  'calendar returns appointments of the range');
select tests.ok((select (v::jsonb->'appointments'->0->'customer'->>'firstName') = 'Ana'
  and (v::jsonb->'appointments'->0->>'bufferMinutes') = '0'
  and (v::jsonb->'appointments'->0->'service'->>'name') = 'Moško striženje' from tests.ctx where k = 'cal'),
  'calendar card data: customer, service, buffer');
select tests.ok((select v::jsonb->>'timezone' = 'Europe/Ljubljana' and jsonb_typeof(v::jsonb->'workingHours') = 'array'
  from tests.ctx where k = 'cal'), 'calendar includes timezone and working hours');
select tests.ok((select not (v::jsonb::text ~ 'cancellation|idempotency|token') from tests.ctx where k = 'cal'),
  'calendar payload contains no tokens');
select tests.expect_error(format($q$select public.admin_calendar_data(%L, now(), now() + interval '90 days')$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF422');

-- ---------------------------------------------------------------- move
insert into tests.ctx select 'outboxBefore', count(*)::text from public.notification_outbox
  where appointment_id = (select v::uuid from tests.ctx where k = 'apX') and template_key = 'booking_rescheduled';
select tests.ok((public.admin_update_appointment((select v::uuid from tests.ctx where k = 'apX'),
  (select v::timestamptz from tests.ctx where k = 't1') + interval '30 minutes'))->>'changed' = 'true', 'appointment moved');
select tests.ok((select start_at = (select v::timestamptz from tests.ctx where k = 't1') + interval '30 minutes'
  and duration_minutes = 25 and service_end_at = start_at + interval '25 minutes'
  from public.appointments where id = (select v::uuid from tests.ctx where k = 'apX')),
  'move keeps the booked duration snapshot');
select tests.ok((select count(*) from public.notification_outbox
  where appointment_id = (select v::uuid from tests.ctx where k = 'apX') and template_key = 'booking_rescheduled')
  > (select v::int from tests.ctx where k = 'outboxBefore'), 'move queues a "rescheduled" notification');
select tests.ok(exists (select 1 from public.audit_logs where entity = 'appointment'
  and entity_id = (select v::uuid from tests.ctx where k = 'apX')), 'move is written to the audit log');

-- conflict with another appointment -> 23P01 (HTTP 409), nothing changes
select tests.expect_error(format($q$select public.admin_update_appointment(%L, %L::timestamptz + interval '50 minutes')$q$,
  (select v from tests.ctx where k = 'apX'), (select v from tests.ctx where k = 't1')), '23P01');
select tests.ok((select start_at = (select v::timestamptz from tests.ctx where k = 't1') + interval '30 minutes'
  from public.appointments where id = (select v::uuid from tests.ctx where k = 'apX')), 'failed move leaves appointment unchanged');

-- conflict with blocked time -> SF409
select public.admin_add_blocked_time((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::timestamptz from tests.ctx where k = 't1') + interval '3 hours',
  (select v::timestamptz from tests.ctx where k = 't1') + interval '4 hours', 'Sestanek');
select tests.expect_error(format($q$select public.admin_update_appointment(%L, %L::timestamptz + interval '2 hours 45 minutes')$q$,
  (select v from tests.ctx where k = 'apX'), (select v from tests.ctx where k = 't1')), 'SF409');

-- admin may book outside working hours (e.g. 21:00) but never over a blocked time
select tests.ok((public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::uuid from tests.ctx where k = 'custC'),
  (select v::timestamptz from tests.ctx where k = 't1') + interval '11 hours'))->>'id' is not null,
  'admin booking outside working hours is allowed');
select tests.expect_error(format($q$select public.admin_create_appointment(%L, %L, %L, %L::timestamptz + interval '3 hours 30 minutes')$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceA'),
  (select v from tests.ctx where k = 'custC'), (select v from tests.ctx where k = 't1')), 'SF409');

-- ---------------------------------------------------------------- service change
select public.admin_update_appointment((select v::uuid from tests.ctx where k = 'apX'), null,
  (select v::uuid from tests.ctx where k = 'serviceBeard'));
select tests.ok((select service_id = (select v::uuid from tests.ctx where k = 'serviceBeard') and duration_minutes = 15
  and block_end_at = start_at + interval '15 minutes' from public.appointments where id = (select v::uuid from tests.ctx where k = 'apX')),
  'service change recalculates duration from the new service');
update public.services set default_duration_minutes = 40, price_cents = 999 where id = (select v::uuid from tests.ctx where k = 'serviceBeard');
select tests.ok((select duration_minutes = 15 and price_cents = 0 from public.appointments where id = (select v::uuid from tests.ctx where k = 'apX')),
  'later service edits do not touch the booked appointment');

-- note only: no notification, no token rotation
insert into tests.ctx select 'outboxBefore2', count(*)::text from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'apX');
select tests.ok((public.admin_update_appointment((select v::uuid from tests.ctx where k = 'apX'), null, null, 'Prinese svojo barvo', true))->>'changed' = 'false',
  'note update is not a time change');
select tests.ok((select customer_note = 'Prinese svojo barvo' from public.appointments where id = (select v::uuid from tests.ctx where k = 'apX')), 'note saved');
select tests.ok((select count(*) from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'apX'))
  = (select v::int from tests.ctx where k = 'outboxBefore2'), 'note update sends no notification');

-- completed appointments are history and cannot be edited
select tests.expect_error(format($q$select public.admin_update_appointment(%L, now() + interval '9 days')$q$,
  (select v from tests.ctx where k = 'apptA1')), 'SF422');

-- old entry point delegates to the same logic
select tests.ok((public.admin_reschedule_appointment((select v::uuid from tests.ctx where k = 'apY'),
  (select v::timestamptz from tests.ctx where k = 't1') + interval '5 hours'))->>'changed' = 'true', 'reschedule wrapper still works');

-- ---------------------------------------------------------------- roles
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003'; -- employee of A
select tests.ok((public.admin_update_appointment((select v::uuid from tests.ctx where k = 'apY'),
  (select v::timestamptz from tests.ctx where k = 't1') + interval '6 hours'))->>'changed' = 'true', 'employee can move appointments');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002'; -- owner of B
select tests.expect_error(format($q$select public.admin_calendar_data(%L, now(), now() + interval '1 day')$q$,
  (select v from tests.ctx where k = 'salonA')), 'SF403');
select tests.expect_error(format($q$select public.admin_update_appointment(%L, now() + interval '3 days')$q$,
  (select v from tests.ctx where k = 'apY')), 'SF403');
reset role;
set role anon;
select tests.expect_error($q$select public.admin_calendar_data(gen_random_uuid(), now(), now() + interval '1 day')$q$, '42501');
select tests.expect_error($q$select public.admin_update_appointment(gen_random_uuid(), now())$q$, '42501');
select tests.expect_error($q$select * from realtime.messages$q$, '42501');
reset role;

-- ---------------------------------------------------------------- realtime privacy
insert into tests.ctx values ('topicA', 'salon:' || (select v from tests.ctx where k = 'salonA') || ':calendar');
select tests.ok((select count(*) from realtime.messages where topic = (select v from tests.ctx where k = 'topicA')) > 0,
  'appointment changes are broadcast on the salon topic');
select tests.ok(not exists (select 1 from realtime.messages
  where (select array_agg(k order by k) from jsonb_object_keys(payload) k) <> array['id', 'op', 'table']),
  'broadcast payload is only {table, op, id}');
select tests.ok(not exists (select 1 from realtime.messages where payload::text ~ 'Ana|Novak|\+386|@'),
  'broadcast payload contains no personal data');
select tests.ok(bool_and(private), 'all calendar broadcasts are private') from realtime.messages;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select set_config('realtime.topic', (select v from tests.ctx where k = 'topicA'), false);
select tests.ok((select count(*) from realtime.messages where topic = (select v from tests.ctx where k = 'topicA')) > 0,
  'salon member can receive own calendar topic');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.ok((select count(*) from realtime.messages) = 0, 'other salon cannot subscribe to salon A topic');
select tests.ok(not public.calendar_topic_allowed('salon:not-a-uuid:calendar') and not public.calendar_topic_allowed(null)
  and not public.calendar_topic_allowed('salon:' || (select v from tests.ctx where k = 'salonA') || ':calendar'),
  'topic check rejects malformed and foreign topics');
select tests.ok(public.calendar_topic_allowed('salon:' || (select v from tests.ctx where k = 'salonB') || ':calendar'),
  'owner B may use own topic');
select set_config('realtime.topic', '', false);
reset role;

-- a realtime outage must not break bookings
begin;
alter function realtime.send(jsonb, text, text, boolean) rename to send_disabled;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
set local client_min_messages = error;
select tests.ok((public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::uuid from tests.ctx where k = 'custC'),
  (select v::timestamptz from tests.ctx where k = 't1') + interval '8 hours'))->>'id' is not null,
  'booking succeeds even when realtime broadcast fails');
rollback;

\echo 'ALL PHASE 4 SQL TESTS PASSED'
