-- Faza 5: read helpers for lib/booking + admin idempotency.
\set ON_ERROR_STOP on

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

-- admin path idempotency: same key twice -> one appointment, replay flagged
insert into tests.ctx select 'apI', (public.admin_create_appointment(
  (select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custC'), (select v::timestamptz from tests.ctx where k = 't1') + interval '2 days 4 hours',
  'manual', null, 'api-key-1'))->>'id';
select tests.ok((public.admin_create_appointment(
  (select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custC'), (select v::timestamptz from tests.ctx where k = 't1') + interval '2 days 4 hours',
  'manual', null, 'api-key-1'))->>'idempotentReplay' = 'true', 'admin create with same idempotency key is a replay');
select tests.ok((select count(*) from public.appointments where idempotency_key = 'api-key-1') = 1, 'replay creates no duplicate');
select tests.ok((public.admin_find_by_idempotency_key((select v::uuid from tests.ctx where k = 'salonA'), 'api-key-1')->>'id')
  = (select v from tests.ctx where k = 'apI'), 'lookup by idempotency key finds the appointment');
select tests.ok(public.admin_find_by_idempotency_key((select v::uuid from tests.ctx where k = 'salonA'), 'unknown-key') is null,
  'unknown idempotency key returns null');

-- get appointment
select tests.ok((select (j->'customer'->>'firstName') = 'Cene' and (j->>'status') = 'confirmed' and j->'visit' = 'null'::jsonb
  from (select public.admin_get_appointment((select v::uuid from tests.ctx where k = 'apI')) j) x), 'get appointment returns details');
select tests.ok((public.admin_get_appointment((select v::uuid from tests.ctx where k = 'apptA1'))->'visit'->>'actualDurationMinutes') = '22',
  'completed appointment includes its visit');
select tests.ok(not (public.admin_get_appointment((select v::uuid from tests.ctx where k = 'apI'))::text ~ 'cancellation|idempotency|token'),
  'appointment detail exposes no tokens');
select tests.expect_error($q$select public.admin_get_appointment(gen_random_uuid())$q$, 'SF404');

-- the key is scoped per salon: salon B cannot see salon A keys or appointments
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.expect_error(format($q$select public.admin_get_appointment(%L)$q$, (select v from tests.ctx where k = 'apI')), 'SF403');
select tests.expect_error(format($q$select public.admin_find_by_idempotency_key(%L, 'api-key-1')$q$, (select v from tests.ctx where k = 'salonA')), 'SF403');
select tests.ok(public.admin_find_by_idempotency_key((select v::uuid from tests.ctx where k = 'salonB'), 'api-key-1') is null,
  'salon B does not see salon A idempotency keys');
reset role;

set role anon;
select tests.expect_error($q$select public.admin_get_appointment(gen_random_uuid())$q$, '42501');
select tests.expect_error($q$select public.admin_find_by_idempotency_key(gen_random_uuid(), 'x')$q$, '42501');
reset role;

\echo 'ALL PHASE 5 SQL TESTS PASSED'
