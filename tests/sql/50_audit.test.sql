-- Technical audit (before Faza 6): catalog-level security checks and
-- regression tests for every finding fixed in migration 6.
\set ON_ERROR_STOP on

-- ================================================================ catalog checks
select tests.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and not coalesce(p.proconfig @> array['search_path=""'], false)
), 'every SECURITY DEFINER function pins search_path to empty');

select tests.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE')
), 'anon can execute no function in public');

select tests.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname like '\_%' and has_function_privilege('authenticated', p.oid, 'EXECUTE')
), 'internal _functions are not executable by authenticated');

select tests.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and (p.proname like 'public\_%' or p.proname in ('claim_notifications', 'mark_notification_sent', 'mark_notification_failed'))
    and has_function_privilege('authenticated', p.oid, 'EXECUTE')
), 'public booking and outbox functions are service_role only');

select tests.ok(not exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
), 'RLS is enabled on every table in public');

select tests.ok(not exists (
  select 1 from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public'
), 'anon has no table privileges');

select tests.ok(not exists (
  select 1 from information_schema.role_table_grants
  where grantee = 'authenticated' and table_schema = 'public' and privilege_type in ('INSERT', 'UPDATE', 'DELETE')
    and table_name in ('appointments', 'visits', 'notification_outbox', 'audit_logs', 'salon_memberships', 'salons')
    and not (table_name = 'salons' and privilege_type = 'UPDATE')
), 'appointments, visits, outbox, audit log and memberships are not directly writable');

select tests.ok((select count(*) = 14 from pg_trigger where tgname like '%\_tenant\_immutable'),
  'tenant-immutability trigger on all 14 tenant tables');

-- ================================================================ setup
-- user A becomes an employee of salon B too (member of two salons)
insert into public.salon_memberships (salon_id, user_id, role)
values ((select v::uuid from tests.ctx where k = 'salonB'), 'aaaaaaaa-0000-0000-0000-000000000001', 'employee');
insert into tests.ctx values ('t2', ((select v::timestamptz from tests.ctx where k = 't0') + interval '6 days')::text);

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ================================================================ R1 tenant columns immutable
select tests.expect_error(format($q$update public.customers set salon_id = %L where id = %L$q$,
  (select v from tests.ctx where k = 'salonB'), (select v from tests.ctx where k = 'custC')), 'SF422');
select tests.expect_error(format($q$update public.services set salon_id = %L where id = %L$q$,
  (select v from tests.ctx where k = 'salonB'), (select v from tests.ctx where k = 'serviceBeard')), 'SF422');
select tests.expect_error(format($q$update public.customers set id = gen_random_uuid() where id = %L$q$,
  (select v from tests.ctx where k = 'custC')), 'SF422');
select tests.ok((select salon_id = (select v::uuid from tests.ctx where k = 'salonA') from public.customers
  where id = (select v::uuid from tests.ctx where k = 'custC')), 'member of two salons cannot move a customer between them');
-- the PostgREST upsert path (same salon_id) still works
insert into public.customer_service_preferences (salon_id, customer_id, service_id, custom_duration_minutes)
values ((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'custC'),
        (select v::uuid from tests.ctx where k = 'serviceBeard'), 25)
on conflict (customer_id, service_id) do update set custom_duration_minutes = excluded.custom_duration_minutes;
select tests.ok(true, 'upsert of preferences still allowed (salon unchanged)');

-- ================================================================ R3 inactive service
update public.services set is_active = false where id = (select v::uuid from tests.ctx where k = 'serviceBeard');
select tests.expect_error(format($q$select public.admin_create_appointment(%L, %L, %L, %L::timestamptz)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceBeard'),
  (select v from tests.ctx where k = 'custC'), (select v from tests.ctx where k = 't2')), 'SF404');
update public.services set is_active = true where id = (select v::uuid from tests.ctx where k = 'serviceBeard');

-- ================================================================ service change with individual duration
-- custC has 25 min for serviceBeard (default 40 after phase-4 test); serviceA default 60 + 5
insert into tests.ctx select 'apS', (public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::uuid from tests.ctx where k = 'custC'),
  (select v::timestamptz from tests.ctx where k = 't2')))->>'id';
select tests.ok((select duration_minutes = 60 and buffer_minutes = 5 from public.appointments where id = (select v::uuid from tests.ctx where k = 'apS')),
  'booked with service A defaults (60 + 5)');
select public.admin_update_appointment((select v::uuid from tests.ctx where k = 'apS'), null, (select v::uuid from tests.ctx where k = 'serviceBeard'));
select tests.ok((select duration_minutes = 25 and buffer_minutes = 0 and price_cents = 999
  and block_end_at = start_at + interval '25 minutes' from public.appointments where id = (select v::uuid from tests.ctx where k = 'apS')),
  'service change applies the customer''s individual duration and the new price');
-- a pure move keeps that snapshot even if the preference changes later
update public.customer_service_preferences set custom_duration_minutes = 50
 where customer_id = (select v::uuid from tests.ctx where k = 'custC') and service_id = (select v::uuid from tests.ctx where k = 'serviceBeard');
select public.admin_update_appointment((select v::uuid from tests.ctx where k = 'apS'), (select v::timestamptz from tests.ctx where k = 't2') + interval '15 minutes');
select tests.ok((select duration_minutes = 25 and price_cents = 999 from public.appointments where id = (select v::uuid from tests.ctx where k = 'apS')),
  'move keeps duration/buffer/price snapshot');

-- ================================================================ move onto occupied slot / across a blocked time
insert into tests.ctx select 'apT', (public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::uuid from tests.ctx where k = 'custA'),
  (select v::timestamptz from tests.ctx where k = 't2') + interval '2 hours'))->>'id';
select tests.expect_error(format($q$select public.admin_update_appointment(%L, %L::timestamptz + interval '2 hours 10 minutes')$q$,
  (select v from tests.ctx where k = 'apS'), (select v from tests.ctx where k = 't2')), '23P01');
select public.admin_add_blocked_time((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::timestamptz from tests.ctx where k = 't2') + interval '5 hours', (select v::timestamptz from tests.ctx where k = 't2') + interval '6 hours', 'Sestanek');
-- starts before the block and ends inside it
select tests.expect_error(format($q$select public.admin_update_appointment(%L, %L::timestamptz + interval '4 hours 50 minutes')$q$,
  (select v from tests.ctx where k = 'apS'), (select v from tests.ctx where k = 't2')), 'SF409');
select tests.ok((select start_at = (select v::timestamptz from tests.ctx where k = 't2') + interval '15 minutes'
  from public.appointments where id = (select v::uuid from tests.ctx where k = 'apS')), 'rejected moves leave the appointment unchanged');

-- ================================================================ R6 status state machine
select tests.expect_error(format($q$select public.admin_set_appointment_status(%L, 'no_show')$q$,
  (select v from tests.ctx where k = 'apT')), 'SF422');   -- start is in the future
select public.admin_set_appointment_status((select v::uuid from tests.ctx where k = 'apT'), 'in_progress');
select public.admin_set_appointment_status((select v::uuid from tests.ctx where k = 'apT'), 'confirmed');
select tests.ok((select status = 'confirmed' from public.appointments where id = (select v::uuid from tests.ctx where k = 'apT')),
  'confirmed <-> in_progress is allowed');
reset role;
update public.appointments set status = 'no_show' where id = (select v::uuid from tests.ctx where k = 'apT');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.expect_error(format($q$select public.admin_set_appointment_status(%L, 'confirmed')$q$,
  (select v from tests.ctx where k = 'apT')), 'SF422');
select tests.expect_error(format($q$select public.admin_set_appointment_status(%L, 'in_progress')$q$,
  (select v from tests.ctx where k = 'apT')), 'SF422');
select tests.expect_error(format($q$select public.admin_update_appointment(%L, null, null, 'x', true)$q$,
  (select v from tests.ctx where k = 'apT')), 'SF422');
select tests.expect_error(format($q$select public.admin_cancel_appointment(%L)$q$,
  (select v from tests.ctx where k = 'apT')), 'SF422');
select tests.expect_error(format($q$select public.admin_set_appointment_status(%L, 'in_progress')$q$,
  (select v from tests.ctx where k = 'apptA1')), 'SF422');   -- completed
select tests.ok(true, 'no_show and completed appointments are final');

-- ================================================================ R7 repeated cancel
select public.admin_cancel_appointment((select v::uuid from tests.ctx where k = 'apS'));
insert into tests.ctx select 'outboxAfterCancel', count(*)::text from public.notification_outbox
  where appointment_id = (select v::uuid from tests.ctx where k = 'apS');
select public.admin_cancel_appointment((select v::uuid from tests.ctx where k = 'apS'));
select tests.ok((select count(*) from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'apS'))
  = (select v::int from tests.ctx where k = 'outboxAfterCancel'), 'repeated cancel is a no-op (no second notification)');
select tests.ok((select status = 'cancelled' from public.appointments where id = (select v::uuid from tests.ctx where k = 'apS')), 'still cancelled');

-- ================================================================ R4 new customer + booking in one transaction
insert into tests.ctx select 'customersBefore', count(*)::text from public.customers where salon_id = (select v::uuid from tests.ctx where k = 'salonA');
-- fails on the blocked time (SF409) and on an existing appointment (23P01) -> no customer row
select tests.expect_error(format($q$select public.admin_create_appointment_new_customer(%L, %L, %L::timestamptz + interval '5 hours', 'Orfej', '', null, null, null)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 't2')), 'SF409');
select public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custC'), (select v::timestamptz from tests.ctx where k = 't2') + interval '11 hours');
select tests.expect_error(format($q$select public.admin_create_appointment_new_customer(%L, %L, %L::timestamptz + interval '11 hours', 'Orfej', '', null, null, null)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 't2')), '23P01');
select tests.ok((select count(*) from public.customers where salon_id = (select v::uuid from tests.ctx where k = 'salonA'))
  = (select v::int from tests.ctx where k = 'customersBefore') and not exists (select 1 from public.customers where first_name = 'Orfej'),
  'failed booking with a new customer leaves no customer record');

insert into tests.ctx select 'apN', public.admin_create_appointment_new_customer((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::timestamptz from tests.ctx where k = 't2') + interval '8 hours',
  'Nova', 'Stranka', '041 555 000', '+38641555000', null, 'phone', null, 'new-cust-key-1')::text;
select tests.ok((select (v::jsonb->>'customerReused') = 'false' and exists (select 1 from public.customers where phone_normalized = '+38641555000')
  from tests.ctx where k = 'apN'), 'new customer and booking created together');
select tests.ok((public.admin_create_appointment_new_customer((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::timestamptz from tests.ctx where k = 't2') + interval '8 hours',
  'Nova', 'Stranka', '041 555 000', '+38641555000', null, 'phone', null, 'new-cust-key-1')->>'idempotentReplay') = 'true'
  and (select count(*) from public.customers where phone_normalized = '+38641555000') = 1, 'replay with a new customer creates nothing');
select tests.ok((public.admin_create_appointment_new_customer((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::timestamptz from tests.ctx where k = 't2') + interval '9 hours 30 minutes',
  'Drugo Ime', '', '041555000', '+38641555000', null)->>'customerReused') = 'true'
  and (select first_name from public.customers where phone_normalized = '+38641555000') = 'Nova',
  'existing customer with the same phone is reused and not modified');

-- ================================================================ cross-salon access (user B)
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.expect_error(format($q$select public.admin_create_appointment_new_customer(%L, %L, now() + interval '3 days', 'X', '', null, null, null)$q$,
  (select v from tests.ctx where k = 'salonA'), (select v from tests.ctx where k = 'serviceA')), 'SF403');
select tests.expect_error(format($q$select public.admin_set_appointment_status(%L, 'in_progress')$q$, (select v from tests.ctx where k = 'apN')::jsonb->>'id'), 'SF403');
select tests.expect_error(format($q$select public.admin_cancel_appointment(%L)$q$, (select v from tests.ctx where k = 'apN')::jsonb->>'id'), 'SF403');
select tests.ok((select count(*) from public.customers where salon_id = (select v::uuid from tests.ctx where k = 'salonA')) = 0,
  'user B reads no customers of salon A');
-- user A (employee in B) sees B data only through B membership, not A data inside B
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.expect_error(format($q$select public.admin_create_appointment(%L, %L, %L, now() + interval '3 days')$q$,
  (select v from tests.ctx where k = 'salonB'), (select v from tests.ctx where k = 'serviceA'), (select v from tests.ctx where k = 'custA')), 'SF404');
reset role;

-- ================================================================ R8 audit of customer deletion
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
with x as (insert into public.customers (salon_id, first_name) values ((select v::uuid from tests.ctx where k = 'salonA'), 'Izbriši') returning id)
insert into tests.ctx select 'custDel', id from x;
delete from public.customers where id = (select v::uuid from tests.ctx where k = 'custDel');
reset role;
select tests.ok(exists (select 1 from public.audit_logs where entity = 'customer' and action = 'delete'
  and entity_id = (select v::uuid from tests.ctx where k = 'custDel') and actor_user_id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  'customer deletion is audited with the acting user');

\echo 'ALL AUDIT SQL TESTS PASSED'
