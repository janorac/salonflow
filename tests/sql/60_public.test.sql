-- Faza 6: public booking support (token only for the public flow, replay,
-- token lookup without personal data, rate limiting, privileges).
\set ON_ERROR_STOP on

insert into tests.ctx values ('tp', ((select v::timestamptz from tests.ctx where k = 't0') + interval '10 days 1 hour')::text);

set role service_role;
insert into tests.ctx select 'pubRes', public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 'tp'), 'Petra', 'Javna', '031 444 555', '+38631444555',
  'petra@example.com', null, false, 'pub:test-key-1')::text;
select tests.ok((select (v::jsonb->>'cancelToken') ~ '^[0-9a-f]{64}$' and (v::jsonb->>'serviceName') = 'Moško striženje'
  and (v::jsonb->>'salonName') = 'Salon Marko' from tests.ctx where k = 'pubRes'),
  'public booking returns the cancel token and confirmation details');
insert into tests.ctx select 'pubToken', v::jsonb->>'cancelToken' from tests.ctx where k = 'pubRes';
insert into tests.ctx select 'pubId', v::jsonb->>'id' from tests.ctx where k = 'pubRes';

-- replay: same key -> same booking, no token again
select tests.ok((select (r->>'idempotentReplay') = 'true' and (r->>'id') = (select v from tests.ctx where k = 'pubId') and not (r ? 'cancelToken')
  from (select public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
    (select v::timestamptz from tests.ctx where k = 'tp'), 'Petra', 'Javna', '031 444 555', '+38631444555',
    null, null, false, 'pub:test-key-1') r) x), 'public replay returns the original booking without a new token');

-- replay lookup is scoped to public keys and the salon
select tests.ok((public.public_find_booking_by_key('salon-marko', 'pub:test-key-1')->>'id') = (select v from tests.ctx where k = 'pubId'),
  'public replay lookup finds the booking');
select tests.ok(public.public_find_booking_by_key('salon-marko', 'api-key-1') is null, 'admin keys are never found by the public lookup');
select tests.ok(public.public_find_booking_by_key('salon-petra', 'pub:test-key-1') is null, 'lookup is scoped to the salon slug');
-- (id and timestamps excluded: a random UUID may contain '444')
select tests.ok(not ((public.public_find_booking_by_key('salon-marko', 'pub:test-key-1') - 'id' - 'startAt' - 'serviceEndAt')::text ~ 'Petra|Javna|444|@'),
  'replay lookup returns no personal data');

-- token -> booking details without personal data
select tests.ok((select (b->>'serviceName') = 'Moško striženje' and (b->>'canCancel') = 'true' and (b->>'status') = 'confirmed'
  and (b->>'salonSlug') = 'salon-marko'
  from (select public.public_booking_by_token((select v from tests.ctx where k = 'pubToken')) b) x), 'token shows the booking');
select tests.ok(not ((public.public_booking_by_token((select v from tests.ctx where k = 'pubToken')) - 'calendarUid' - 'startAt' - 'serviceEndAt')::text ~ 'Petra|Javna|444|petra@|customer'),
  'token view contains no customer data');
select tests.ok(public.public_booking_by_token(repeat('0', 64)) is null and public.public_booking_by_token('short') is null
  and public.public_booking_by_token(null) is null, 'unknown/short/null token returns nothing');

-- cancel with the token, then the token view reflects it
select public.public_cancel_booking((select v from tests.ctx where k = 'pubToken'));
select tests.ok((select (b->>'status') = 'cancelled' and (b->>'canCancel') = 'false'
  from (select public.public_booking_by_token((select v from tests.ctx where k = 'pubToken')) b) x), 'cancelled booking shown as cancelled');
select tests.expect_error(format($q$select public.public_cancel_booking(%L)$q$, (select v from tests.ctx where k = 'pubToken')), 'SF404');
reset role;

-- admin entry points never return the token
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.ok(not (public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custC'), (select v::timestamptz from tests.ctx where k = 'tp') + interval '3 hours') ? 'cancelToken'),
  'admin_create_appointment does not return the cancel token');
select tests.ok(not (public.admin_create_appointment_new_customer((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 'tp') + interval '5 hours', 'Brez', 'Žetona', null, null, null) ? 'cancelToken'),
  'admin_create_appointment_new_customer does not return the cancel token');
reset role;

-- ================================================================ rate limiting
set role service_role;
select tests.ok((select bool_and((public.rate_limit_hit('test:rl', 3, 60)->>'allowed')::boolean) from generate_series(1, 3)),
  'first 3 hits within the limit are allowed');
select tests.ok((select (r->>'allowed') = 'false' and (r->>'remaining') = '0' and (r->>'retryAfterSeconds')::int between 1 and 60
  from (select public.rate_limit_hit('test:rl', 3, 60) r) x), '4th hit is rejected with Retry-After');
select tests.ok((public.rate_limit_hit('test:other', 3, 60)->>'allowed') = 'true', 'limits are per key');
reset role;
update public.rate_limit_buckets set window_start = now() - interval '2 minutes' where key = 'test:rl';
set role service_role;
select tests.ok((public.rate_limit_hit('test:rl', 3, 60)->>'allowed') = 'true', 'a new window starts after expiry');
select tests.expect_error($q$select public.rate_limit_hit('x', 0, 60)$q$, 'SF422');
reset role;

-- ================================================================ privileges
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.expect_error($q$select public.rate_limit_hit('x', 5, 60)$q$, '42501');
select tests.expect_error($q$select public.public_booking_by_token('x')$q$, '42501');
select tests.expect_error($q$select public.public_find_booking_by_key('salon-marko', 'pub:x')$q$, '42501');
select tests.expect_error($q$select * from public.rate_limit_buckets$q$, '42501');
reset role;
set role anon;
select tests.expect_error($q$select public.rate_limit_hit('x', 5, 60)$q$, '42501');
select tests.expect_error($q$select public.public_booking_by_token('x')$q$, '42501');
select tests.expect_error($q$select public.public_create_booking('salon-marko', gen_random_uuid(), now(), 'a', 'b', 'c', '+38640000000', null, null, false, null)$q$, '42501');
select tests.expect_error($q$select * from public.rate_limit_buckets$q$, '42501');
reset role;

-- ================================================================ disabled booking page
update public.salon_settings set booking_page_enabled = false where salon_id = (select v::uuid from tests.ctx where k = 'salonA');
set role service_role;
select tests.ok(public.public_salon('salon-marko') is null, 'disabled booking page: salon not public');
select tests.expect_error(format($q$select public.public_availability_data('salon-marko', %L, now(), now() + interval '1 day')$q$,
  (select v from tests.ctx where k = 'serviceA')), 'SF404');
select tests.expect_error(format($q$select public.public_create_booking('salon-marko', %L, %L::timestamptz + interval '7 hours', 'A', 'B', '1', '+38640111222', null, null, false, 'pub:x')$q$,
  (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 'tp')), 'SF404');
reset role;
update public.salon_settings set booking_page_enabled = true where salon_id = (select v::uuid from tests.ctx where k = 'salonA');

-- public salon data contains no staff/customer data
set role service_role;
select tests.ok(not (public.public_salon('salon-marko')::text ~ 'staff|customer|Ana|Novak|\+386'), 'public salon profile has no staff/customer data');
reset role;

-- reserved slug
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.expect_error($q$select public.create_salon('Manage', 'manage', 'X')$q$, '23514');
reset role;

\echo 'ALL PHASE 6 SQL TESTS PASSED'
