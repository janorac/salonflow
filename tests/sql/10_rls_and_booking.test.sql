-- SalonFlow DB tests: RLS isolation, booking rules, outbox.
-- Run with: npm run test:db   (creates a throwaway database)
\set ON_ERROR_STOP on
set client_min_messages = warning;

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;

create function tests.expect_error(p_sql text, p_code text) returns void
language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECTED ERROR % but statement succeeded: %', p_code, p_sql;
exception when others then
  if sqlstate <> p_code then
    raise exception 'EXPECTED % got % (%) for: %', p_code, sqlstate, sqlerrm, p_sql;
  end if;
end;
$$;
create function tests.ok(p_cond boolean, p_msg text) returns void
language plpgsql as $$
begin
  if p_cond is distinct from true then raise exception 'FAILED: %', p_msg; end if;
  raise notice 'ok - %', p_msg;
end;
$$;
grant execute on all functions in schema tests to anon, authenticated, service_role;
create table tests.ctx (k text primary key, v text);
grant all on tests.ctx to anon, authenticated, service_role;

set client_min_messages = notice;

-- ---------------------------------------------------------------- setup
insert into auth.users values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@salon.si'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@salon.si'),
  ('cccccccc-0000-0000-0000-000000000003', 'employee-a@salon.si');

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into tests.ctx select 'salonA', public.create_salon('Salon Marko', 'salon-marko', 'Marko');
with x as (
  insert into public.services (salon_id, name, price_cents, default_duration_minutes, buffer_minutes)
  values ((select v::uuid from tests.ctx where k = 'salonA'), 'Moško striženje', 2000, 30, 5) returning id)
insert into tests.ctx select 'serviceA', id from x;
with x as (
  insert into public.customers (salon_id, first_name, last_name, phone, phone_normalized)
  values ((select v::uuid from tests.ctx where k = 'salonA'), 'Ana', 'Novak', '041 111 111', '+38641111111') returning id)
insert into tests.ctx select 'custA', id from x;
-- custom duration for Ana: 20 min, buffer 0
insert into public.customer_service_preferences (salon_id, customer_id, service_id, custom_duration_minutes, custom_buffer_minutes)
values ((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'custA'),
        (select v::uuid from tests.ctx where k = 'serviceA'), 20, 0);

set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
insert into tests.ctx select 'salonB', public.create_salon('Salon Petra', 'salon-petra', 'Petra');
with x as (
  insert into public.customers (salon_id, first_name, phone_normalized)
  values ((select v::uuid from tests.ctx where k = 'salonB'), 'Bojan', '+38640222222') returning id)
insert into tests.ctx select 'custB', id from x;
reset role;

-- salon A has paid SMS switched on by the platform operator (salon B keeps the default: e-mail only)
update public.salon_settings set sms_enabled = true, sms_monthly_limit = 10000
 where salon_id = (select v::uuid from tests.ctx where k = 'salonA');

-- employee of salon A
insert into public.salon_memberships (salon_id, user_id, role)
values ((select v::uuid from tests.ctx where k = 'salonA'), 'cccccccc-0000-0000-0000-000000000003', 'employee');

-- base time: day after tomorrow 10:00 Ljubljana
insert into tests.ctx values ('t0', ((date_trunc('day', now() at time zone 'Europe/Ljubljana') + interval '2 days 10 hours') at time zone 'Europe/Ljubljana')::text);

-- ---------------------------------------------------------------- 7. tenant isolation
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.ok((select count(*) from public.customers) = 1, 'user A sees only own customers');
select tests.ok((select count(*) from public.salons) = 1, 'user A sees only own salon');
select tests.ok(not exists (select 1 from public.customers where id = (select v::uuid from tests.ctx where k = 'custB')),
  'user A cannot read customer of salon B');
select tests.expect_error(format(
  $q$insert into public.customers (salon_id, first_name) values (%L, 'Hacker')$q$,
  (select v from tests.ctx where k = 'salonB')), '42501');
with u as (update public.customers set notes = 'x'
  where id = (select v::uuid from tests.ctx where k = 'custB') returning 1)
select tests.ok((select count(*) from u) = 0,
  'user A cannot update customer of salon B');
select tests.expect_error(format(
  $q$select public.admin_create_appointment(%L, %L, %L, now() + interval '3 days')$q$,
  (select v from tests.ctx where k = 'salonB'), (select v from tests.ctx where k = 'serviceA'),
  (select v from tests.ctx where k = 'custB')), 'SF403');
-- cross-salon FK: customer of B in salon A preference is impossible even for owner A
select tests.expect_error(format(
  $q$insert into public.customer_service_preferences (salon_id, customer_id, service_id, custom_duration_minutes) values (%L, %L, %L, 10)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'custB'),
  (select v from tests.ctx where k = 'serviceA')), '23503');

-- direct writes to appointments / memberships are forbidden
select tests.expect_error(format(
  $q$insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at, duration_minutes, buffer_minutes, price_cents, booking_source)
     select %L, id, %L, %L, now(), now() + interval '1 minute', now() + interval '1 minute', 1, 0, 0, 'manual' from public.staff_members limit 1$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'custA'),
  (select v from tests.ctx where k = 'serviceA')), '42501');
select tests.expect_error($q$update public.salon_memberships set role = 'owner'$q$, '42501');
select tests.expect_error(format($q$select public.public_create_booking('salon-marko', %L, now() + interval '3 days', 'X', 'Y', '1', '+38640000000', null, null, false, null)$q$,
  (select v from tests.ctx where k = 'serviceA')), '42501');

-- employee: may book, may not edit services
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
with u as (update public.services set price_cents = 1 returning 1)
select tests.ok((select count(*) from u) = 0,
  'employee cannot change service price');
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
reset role;

-- anon has no table access and cannot call booking functions
set role anon;
select tests.expect_error('select * from public.customers', '42501');
select tests.expect_error('select * from public.appointments', '42501');
select tests.expect_error($q$select public.public_salon('salon-marko')$q$, '42501');
reset role;

-- ---------------------------------------------------------------- 4. individual duration
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into tests.ctx select 'apptA1', (public.admin_create_appointment(
  (select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custA'), (select v::timestamptz from tests.ctx where k = 't0')))->>'id';
select tests.ok((select duration_minutes = 20 and buffer_minutes = 0 and price_cents = 2000
  from public.appointments where id = (select v::uuid from tests.ctx where k = 'apptA1')),
  'admin booking for known customer uses individual duration (20 min)');
reset role;

-- public path ignores preferences even for the same phone number
set role service_role;
insert into tests.ctx select 'apptPub1', (public.public_create_booking('salon-marko',
  (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 't0') + interval '1 hour',
  'Ana', 'Novak', '041 111 111', '+38641111111', null, null, false, 'idem-1'))->>'id';
select tests.ok((select duration_minutes = 30 and buffer_minutes = 5 and block_end_at - start_at = interval '35 minutes'
  from public.appointments where id = (select v::uuid from tests.ctx where k = 'apptPub1')),
  'public booking uses default duration 30 + buffer 5');
select tests.ok((select first_name = 'Ana' and last_name = 'Novak' from public.customers
  where phone_normalized = '+38641111111'), 'public booking does not modify existing customer');

-- ---------------------------------------------------------------- 9. idempotency
select tests.ok((public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 't0') + interval '1 hour',
  'Ana', 'Novak', '041 111 111', '+38641111111', null, null, false, 'idem-1'))->>'idempotentReplay' = 'true',
  'same idempotency key returns existing booking');
select tests.ok((select count(*) from public.appointments where salon_id = (select v::uuid from tests.ctx where k = 'salonA')
  and status = 'confirmed') = 2, 'no duplicate appointment created');

-- ---------------------------------------------------------------- 1. overlap
select tests.expect_error(format(
  $q$select public.public_create_booking('salon-marko', %L, %L::timestamptz + interval '1 hour 15 minutes', 'Eva', 'K', '1', '+38641999999', null, null, false, null)$q$,
  (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 't0')), '23P01');
-- buffer is respected: 11:30 starts exactly at block end of 11:00 booking (11:35)? -> 11:30 overlaps
select tests.expect_error(format(
  $q$select public.public_create_booking('salon-marko', %L, %L::timestamptz + interval '1 hour 30 minutes', 'Eva', 'K', '1', '+38641999999', null, null, false, null)$q$,
  (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 't0')), '23P01');
select tests.ok((public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 't0') + interval '1 hour 35 minutes',
  'Eva', 'K', '1', '+38641999999', 'eva@example.com', null, false, null))->>'id' is not null,
  'booking right after the buffer succeeds');

-- ---------------------------------------------------------------- 2. blocked time
insert into public.blocked_times (salon_id, staff_id, start_at, end_at, reason)
select s.salon_id, s.id, (select v::timestamptz from tests.ctx where k = 't0') + interval '3 hours',
       (select v::timestamptz from tests.ctx where k = 't0') + interval '4 hours', 'Kosilo'
from public.staff_members s where s.salon_id = (select v::uuid from tests.ctx where k = 'salonA');
select tests.expect_error(format(
  $q$select public.public_create_booking('salon-marko', %L, %L::timestamptz + interval '2 hours 40 minutes', 'Eva', 'K', '1', '+38641999999', null, null, false, null)$q$,
  (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 't0')), 'SF409');

-- minimum notice
select tests.expect_error(format(
  $q$select public.public_create_booking('salon-marko', %L, now() + interval '10 minutes', 'Eva', 'K', '1', '+38641999999', null, null, false, null)$q$,
  (select v from tests.ctx where k = 'serviceA')), 'SF422');

-- ---------------------------------------------------------------- 11. outbox & email
select tests.ok((select count(*) from public.notification_outbox
  where appointment_id = (select v::uuid from tests.ctx where k = 'apptPub1') and channel = 'email') = 0,
  'no e-mail notification when e-mail not given');
select tests.ok((select count(*) from public.notification_outbox
  where appointment_id = (select v::uuid from tests.ctx where k = 'apptPub1') and template_key = 'booking_confirmed' and channel = 'sms') = 1,
  'SMS confirmation queued in same transaction');
select tests.ok((select count(*) from public.notification_outbox
  where appointment_id = (select v::uuid from tests.ctx where k = 'apptPub1') and template_key = 'reminder') = 1,
  'reminder scheduled');
select tests.ok((select count(*) from public.notification_outbox o join public.customers c on c.phone_normalized = '+38641999999'
  join public.appointments a on a.id = o.appointment_id and a.customer_id = c.id where o.channel = 'email' and o.template_key = 'booking_confirmed') = 1,
  'e-mail notification queued when e-mail given');
select tests.ok((select count(*) from public.notification_outbox o join public.customers c on c.phone_normalized = '+38641999999'
  join public.appointments a on a.id = o.appointment_id and a.customer_id = c.id where o.channel = 'email' and o.template_key = 'reminder') = 1,
  'e-mail reminder scheduled as well');

-- ---------------------------------------------------------------- 6. cancellation frees the slot
insert into tests.ctx select 'tokenPub1', o.payload->>'cancelToken' from public.notification_outbox o
  where o.appointment_id = (select v::uuid from tests.ctx where k = 'apptPub1') and o.template_key = 'booking_confirmed';
select tests.expect_error($q$select public.public_cancel_booking('not-a-token')$q$, 'SF404');
select public.public_cancel_booking((select v from tests.ctx where k = 'tokenPub1'));
select tests.ok((select status = 'cancelled' from public.appointments where id = (select v::uuid from tests.ctx where k = 'apptPub1')),
  'customer cancelled via token');
select tests.ok((select status = 'cancelled' from public.notification_outbox
  where appointment_id = (select v::uuid from tests.ctx where k = 'apptPub1') and template_key = 'reminder'),
  'pending reminder cancelled');
select tests.expect_error(format($q$select public.public_cancel_booking(%L)$q$, (select v from tests.ctx where k = 'tokenPub1')), 'SF404');
select tests.ok((public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 't0') + interval '1 hour',
  'Nina', 'Z', '1', '+38641888888', null, null, false, null))->>'id' is not null,
  'cancelled slot can be booked again');

-- ---------------------------------------------------------------- outbox worker
update public.notification_outbox set scheduled_at = now() - interval '1 second'
 where template_key = 'booking_confirmed';
insert into tests.ctx select 'claimed', count(*)::text from public.claim_notifications(100, '{sms,email}');
select tests.ok((select v::int from tests.ctx where k = 'claimed') >= 3, 'worker claims due notifications');
select tests.ok((select count(*) from public.claim_notifications(100, '{sms,email}')) = 0, 'claimed rows are not claimed twice');
select public.mark_notification_failed(id, claim_token, 'SMS ponudnik ne deluje', true)
  from public.notification_outbox where status = 'processing' and channel = 'sms';
select tests.ok((select count(*) from public.appointments where status = 'confirmed') >= 3,
  'failed SMS provider does not affect stored bookings');
select public.mark_notification_sent(id, claim_token, 'msg-1') from public.notification_outbox where status = 'processing';
select tests.ok(not exists (select 1 from public.notification_outbox where status = 'sent' and payload ? 'cancelToken'),
  'cancel token scrubbed from payload after sending');
reset role;

-- ---------------------------------------------------------------- 5. history unchanged
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
update public.services set default_duration_minutes = 60, price_cents = 3000
 where id = (select v::uuid from tests.ctx where k = 'serviceA');
select tests.ok((select duration_minutes = 20 and price_cents = 2000 from public.appointments
  where id = (select v::uuid from tests.ctx where k = 'apptA1')),
  'changing service defaults leaves existing appointments unchanged');

-- complete + stats
select public.admin_complete_appointment((select v::uuid from tests.ctx where k = 'apptA1'),
  (select v::timestamptz from tests.ctx where k = 't0'), (select v::timestamptz from tests.ctx where k = 't0') + interval '22 minutes');
select tests.ok((select avg_duration_minutes = 22 and visit_count = 1
  from public.customer_duration_stats((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'custA'))),
  'visit recorded with actual duration');

-- availability data never returns personal data
select tests.ok(not (public.admin_availability_data((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), null, now(), now() + interval '7 days')::text ~ 'Ana|Novak|\+386'),
  'availability payload contains no personal data');
reset role;

-- user B cannot read appointments of A
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.ok((select count(*) from public.appointments) = 0, 'user B sees no appointments of salon A');
select tests.ok((select count(*) from public.visits) = 0, 'user B sees no visits of salon A');
select tests.expect_error(format($q$select public.admin_cancel_appointment(%L)$q$, (select v from tests.ctx where k = 'apptA1')), 'SF403');
reset role;

\echo 'ALL SQL TESTS PASSED'
