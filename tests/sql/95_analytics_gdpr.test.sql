-- Faza 8: statistika, GDPR izvoz / anonimizacija, politika hrambe.
\set ON_ERROR_STOP on

-- ---------------------------------------------------------------- fixtures (salon A, ~10 days in the past)
reset role;
insert into tests.ctx values ('anDay', ((now() at time zone 'Europe/Ljubljana')::date - 10)::text);
with c as (
  insert into public.customers (salon_id, first_name, last_name, phone, phone_normalized, email, notes, marketing_consent, marketing_consent_at)
  values ((select v::uuid from tests.ctx where k = 'salonA'), 'Gdpr', 'Testna', '031 999 001', '+38631999001', 'gdpr@example.si',
          'Alergija na barvo X', true, now()) returning id)
insert into tests.ctx select 'custG', id from c;
insert into public.customer_service_preferences (salon_id, customer_id, service_id, custom_duration_minutes)
values ((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'custG'),
        (select v::uuid from tests.ctx where k = 'serviceA'), 40);

-- three past appointments for Gdpr: completed (final price 25 €), cancelled, no_show
with ins as (
  insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at,
                                   duration_minutes, buffer_minutes, price_cents, status, booking_source, customer_note)
  select s.salon_id, s.id, (select v::uuid from tests.ctx where k = 'custG'), (select v::uuid from tests.ctx where k = 'serviceA'),
         t, t + interval '30 min', t + interval '35 min', 30, 5, 2000, st::public.appointment_status, src::public.booking_source, 'Opomba stranke'
    from public.staff_members s,
         (values (((select v::date from tests.ctx where k = 'anDay') + time '09:00') at time zone 'Europe/Ljubljana', 'completed', 'online'),
                 (((select v::date from tests.ctx where k = 'anDay') + time '10:00') at time zone 'Europe/Ljubljana', 'cancelled', 'online'),
                 (((select v::date from tests.ctx where k = 'anDay') + time '11:00') at time zone 'Europe/Ljubljana', 'no_show', 'phone')) x(t, st, src)
   where s.salon_id = (select v::uuid from tests.ctx where k = 'salonA') and s.is_active
  returning id, status)
insert into tests.ctx select 'apptG_' || status, id from ins;
insert into public.visits (salon_id, appointment_id, customer_id, service_id, actual_start_at, actual_end_at, final_price_cents, notes)
select a.salon_id, a.id, a.customer_id, a.service_id, a.start_at, a.start_at + interval '42 min', 2500, 'Zapisek o obisku'
  from public.appointments a where a.id = (select v::uuid from tests.ctx where k = 'apptG_completed');
insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload, status, sent_at)
select a.salon_id, a.id, 'email', 'gdpr@example.si', 'booking_confirmed', '{"firstName":"Gdpr"}', 'sent', now()
  from public.appointments a where a.id = (select v::uuid from tests.ctx where k = 'apptG_completed');

-- ---------------------------------------------------------------- statistics
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into tests.ctx select 'an', public.admin_analytics((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::date from tests.ctx where k = 'anDay'), (select v::date from tests.ctx where k = 'anDay'))::text;
select tests.ok((select (v::jsonb->'totals'->>'visits')::int = 1 from tests.ctx where k = 'an'), 'analytics: 1 visit');
select tests.ok((select (v::jsonb->'totals'->>'revenueCents')::int = 2500 from tests.ctx where k = 'an'), 'analytics: revenue uses final visit price');
select tests.ok((select (v::jsonb->'totals'->>'cancelled')::int = 1 and (v::jsonb->'totals'->>'noShow')::int = 1 from tests.ctx where k = 'an'), 'analytics: cancellations and no-shows');
select tests.ok((select (v::jsonb->'totals'->>'booked')::int = 2 and (v::jsonb->'totals'->>'online')::int = 1 from tests.ctx where k = 'an'), 'analytics: booked excludes cancelled; online count');
select tests.ok((select (v::jsonb->'totals'->>'avgActualMinutes')::int = 42 from tests.ctx where k = 'an'), 'analytics: average actual duration');
select tests.ok((select v::jsonb->'services'->0->>'name' = 'Moško striženje' and (v::jsonb->'services'->0->>'avgActualMinutes')::int = 42 from tests.ctx where k = 'an'), 'analytics: per service');
select tests.ok((select v::jsonb->'customers'->0->>'name' = 'Gdpr Testna' and (v::jsonb->'customers'->0->>'visits')::int = 1 from tests.ctx where k = 'an'), 'analytics: top customers');
select tests.ok((select jsonb_array_length(v::jsonb->'days') = 1 from tests.ctx where k = 'an'), 'analytics: daily series');
select tests.expect_error($q$select public.admin_analytics((select v::uuid from tests.ctx where k = 'salonA'), current_date, current_date - 1)$q$, 'SF422');
select tests.expect_error($q$select public.admin_analytics((select v::uuid from tests.ctx where k = 'salonA'), current_date - 400, current_date)$q$, 'SF422');

-- other salon / employee / anon
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.expect_error($q$select public.admin_analytics((select v::uuid from tests.ctx where k = 'salonA'), current_date - 30, current_date)$q$, 'SF403');
select tests.ok((public.admin_analytics((select v::uuid from tests.ctx where k = 'salonB'), (select v::date from tests.ctx where k = 'anDay'), (select v::date from tests.ctx where k = 'anDay'))->'totals'->>'visits')::int = 0,
  'salon B statistics do not include salon A');
select tests.expect_error($q$select public.admin_export_customer((select v::uuid from tests.ctx where k = 'custG'))$q$, 'SF403');
select tests.expect_error($q$select public.admin_anonymize_customer((select v::uuid from tests.ctx where k = 'custG'))$q$, 'SF403');
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
select tests.expect_error($q$select public.admin_analytics((select v::uuid from tests.ctx where k = 'salonA'), current_date - 30, current_date)$q$, 'SF403');
select tests.expect_error($q$select public.admin_export_customer((select v::uuid from tests.ctx where k = 'custG'))$q$, 'SF403');
select tests.expect_error($q$select public.admin_anonymize_customer((select v::uuid from tests.ctx where k = 'custG'))$q$, 'SF403');
reset role;
set role anon;
select tests.expect_error($q$select public.admin_analytics(gen_random_uuid(), current_date, current_date)$q$, '42501');
reset role;
set role service_role;
select tests.expect_error($q$select public._anonymize_customer(gen_random_uuid(), null, 'x')$q$, '42501');
reset role;
set role authenticated;
select tests.expect_error($q$select public.apply_data_retention()$q$, '42501');
select tests.expect_error($q$select public.apply_data_retention(1, false)$q$, '42501');

-- ---------------------------------------------------------------- export
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into tests.ctx select 'exp', public.admin_export_customer((select v::uuid from tests.ctx where k = 'custG'))::text;
select tests.ok((select v::jsonb->'customer'->>'email' = 'gdpr@example.si' and v::jsonb->'customer'->>'notes' = 'Alergija na barvo X' from tests.ctx where k = 'exp'), 'export: customer data');
select tests.ok((select jsonb_array_length(v::jsonb->'appointments') = 3 from tests.ctx where k = 'exp'), 'export: all appointments');
select tests.ok((select (v::jsonb->'appointments'->0->'visit'->>'finalPriceCents')::int = 2500 from tests.ctx where k = 'exp'), 'export: visit included');
select tests.ok((select jsonb_array_length(v::jsonb->'servicePreferences') = 1 and jsonb_array_length(v::jsonb->'notifications') = 1 from tests.ctx where k = 'exp'), 'export: preferences and notifications');
select tests.ok((select not (v::jsonb ? 'payload') and v::text not like '%cancelToken%' from tests.ctx where k = 'exp'), 'export: no internal tokens');
reset role;
select tests.ok(exists (select 1 from public.audit_logs where action = 'export' and entity_id = (select v::uuid from tests.ctx where k = 'custG')), 'export is audited');

-- ---------------------------------------------------------------- anonymized_at cannot be faked
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.expect_error($q$update public.customers set anonymized_at = now() where id = (select v::uuid from tests.ctx where k = 'custG')$q$, 'SF403');
select tests.expect_error($q$insert into public.customers (salon_id, first_name, anonymized_at) values ((select v::uuid from tests.ctx where k = 'salonA'), 'X', now())$q$, 'SF403');

-- ---------------------------------------------------------------- anonymization refused with a future booking
insert into tests.ctx select 'apptGfuture', (public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'),
  (select v::uuid from tests.ctx where k = 'serviceA'), (select v::uuid from tests.ctx where k = 'custG'),
  (((now() at time zone 'Europe/Ljubljana')::date + 50 - (extract(isodow from (now() at time zone 'Europe/Ljubljana')::date + 50)::int - 2)) + time '13:00') at time zone 'Europe/Ljubljana',
  'phone', null, 'gdpr-future', true))->>'id';
select tests.expect_error($q$select public.admin_anonymize_customer((select v::uuid from tests.ctx where k = 'custG'))$q$, 'SF422');
select tests.ok((select anonymized_at is null and email is not null from public.customers where id = (select v::uuid from tests.ctx where k = 'custG')), 'refused: nothing changed');
select public.admin_cancel_appointment((select v::uuid from tests.ctx where k = 'apptGfuture'), false);

-- ---------------------------------------------------------------- anonymization
select tests.ok((public.admin_anonymize_customer((select v::uuid from tests.ctx where k = 'custG'))->>'anonymized')::boolean, 'anonymize: done');
select tests.ok(not (public.admin_anonymize_customer((select v::uuid from tests.ctx where k = 'custG'))->>'anonymized')::boolean, 'anonymize: repeated call is a no-op');
reset role;
select tests.ok((select first_name = 'Anonimizirana' and phone is null and phone_normalized is null and email is null and notes is null
                        and not marketing_consent and marketing_consent_at is null and anonymized_at is not null
                   from public.customers where id = (select v::uuid from tests.ctx where k = 'custG')), 'anonymize: personal fields cleared');
select tests.ok(not exists (select 1 from public.customer_service_preferences where customer_id = (select v::uuid from tests.ctx where k = 'custG')), 'anonymize: preferences removed');
select tests.ok(not exists (select 1 from public.appointments where customer_id = (select v::uuid from tests.ctx where k = 'custG') and (customer_note is not null or cancellation_token_hash is not null)), 'anonymize: appointment notes and tokens removed');
select tests.ok((select count(*) = 4 from public.appointments where customer_id = (select v::uuid from tests.ctx where k = 'custG')), 'anonymize: appointment history kept');
select tests.ok((select notes is null and final_price_cents = 2500 from public.visits where customer_id = (select v::uuid from tests.ctx where k = 'custG')), 'anonymize: visit kept without notes');
select tests.ok(not exists (select 1 from public.notification_outbox o join public.appointments a on a.id = o.appointment_id
                             where a.customer_id = (select v::uuid from tests.ctx where k = 'custG')
                               and (o.recipient <> 'anonimizirano' or o.payload <> '{}'::jsonb or o.status in ('pending', 'processing', 'failed'))),
  'anonymize: notification recipients/payloads removed, nothing left to send');
select tests.ok(exists (select 1 from public.audit_logs where action = 'anonymize' and entity_id = (select v::uuid from tests.ctx where k = 'custG')
                         and details->>'reason' = 'request'), 'anonymize is audited');
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.ok((public.admin_analytics((select v::uuid from tests.ctx where k = 'salonA'), (select v::date from tests.ctx where k = 'anDay'), (select v::date from tests.ctx where k = 'anDay'))->'totals'->>'revenueCents')::int = 2500,
  'statistics unchanged after anonymization');
-- no new booking for the anonymized profile, by any path
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.expect_error($q$select public.admin_create_appointment((select v::uuid from tests.ctx where k = 'salonA'), (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::uuid from tests.ctx where k = 'custG'),
  (((now() at time zone 'Europe/Ljubljana')::date + 50 - (extract(isodow from (now() at time zone 'Europe/Ljubljana')::date + 50)::int - 2)) + time '15:30') at time zone 'Europe/Ljubljana',
  'phone', null, 'gdpr-anon-booking', true)$q$, 'SF422');
reset role;
-- the same phone books again -> a new customer (the anonymized profile is not re-identified)
reset role;
set role service_role;
select public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (((now() at time zone 'Europe/Ljubljana')::date + 50 - (extract(isodow from (now() at time zone 'Europe/Ljubljana')::date + 50)::int - 2)) + time '14:00') at time zone 'Europe/Ljubljana',
  'Gdpr', 'Nova', '031 999 001', '+38631999001', null, null, false, 'pub:gdpr-again');
reset role;
select tests.ok((select customer_id <> (select v::uuid from tests.ctx where k = 'custG') from public.appointments where idempotency_key = 'pub:gdpr-again'), 'same phone after anonymization -> new profile');

-- ---------------------------------------------------------------- retention
-- an inactive customer (created and last seen 30 months ago) and an active one (old profile, recent visit)
with c as (
  insert into public.customers (salon_id, first_name, phone_normalized, email, created_at)
  values ((select v::uuid from tests.ctx where k = 'salonA'), 'Stara', '+38631999002', 'stara@example.si', now() - interval '30 months')
  returning id)
insert into tests.ctx select 'custOld', id from c;
with c as (
  insert into public.customers (salon_id, first_name, phone_normalized, created_at)
  values ((select v::uuid from tests.ctx where k = 'salonA'), 'Redna', '+38631999003', now() - interval '30 months')
  returning id)
insert into tests.ctx select 'custActive', id from c;
insert into public.appointments (salon_id, staff_id, customer_id, service_id, start_at, service_end_at, block_end_at,
                                 duration_minutes, buffer_minutes, price_cents, status, booking_source, created_at)
select s.salon_id, s.id, x.cust, (select v::uuid from tests.ctx where k = 'serviceA'), x.t, x.t + interval '30 min', x.t + interval '35 min',
       30, 5, 2000, 'completed', 'manual', x.t
  from public.staff_members s,
       (values ((select v::uuid from tests.ctx where k = 'custOld'), now() - interval '29 months'),
               ((select v::uuid from tests.ctx where k = 'custActive'), date_trunc('hour', now()) - interval '20 days 3 hours')) x(cust, t)
 where s.salon_id = (select v::uuid from tests.ctx where k = 'salonA') and s.is_active;
-- salon B keeps data longer (36 months): its old customer stays
update public.salon_settings set retention_months = 36 where salon_id = (select v::uuid from tests.ctx where k = 'salonB');
with c as (
  insert into public.customers (salon_id, first_name, phone_normalized, created_at)
  values ((select v::uuid from tests.ctx where k = 'salonB'), 'StaraB', '+38631999004', now() - interval '30 months') returning id)
insert into tests.ctx select 'custOldB', id from c;
-- old notification content
update public.notification_outbox set created_at = now() - interval '100 days'
 where appointment_id = (select v::uuid from tests.ctx where k = 'apptA1');
insert into public.audit_logs (salon_id, action, entity, created_at)
values ((select v::uuid from tests.ctx where k = 'salonA'), 'test', 'old', now() - interval '40 months');

set role service_role;
insert into tests.ctx select 'dry', public.apply_data_retention()::text;
reset role;
select tests.ok((select (v::jsonb->>'dryRun')::boolean and (v::jsonb->>'customersAnonymized')::int >= 1 from tests.ctx where k = 'dry'), 'retention: dry-run by default, reports candidates');
select tests.ok((select anonymized_at is null and email is not null from public.customers where id = (select v::uuid from tests.ctx where k = 'custOld')), 'retention dry-run: nothing changed');
select tests.ok(exists (select 1 from public.audit_logs where action = 'test' and entity = 'old'), 'retention dry-run: audit kept');
set role service_role;
insert into tests.ctx select 'ret', public.apply_data_retention(500, false)::text;
reset role;
select tests.ok((select anonymized_at is not null and email is null from public.customers where id = (select v::uuid from tests.ctx where k = 'custOld')), 'retention: inactive customer anonymized');
select tests.ok((select anonymized_at is null from public.customers where id = (select v::uuid from tests.ctx where k = 'custActive')), 'retention: customer with a recent visit kept');
select tests.ok((select anonymized_at is null from public.customers where id = (select v::uuid from tests.ctx where k = 'custOldB')), 'retention: per-salon period respected (salon B 36 months)');
select tests.ok((select anonymized_at is null from public.customers where id = (select v::uuid from tests.ctx where k = 'custA')), 'retention: recent customers untouched');
select tests.ok(exists (select 1 from public.audit_logs where action = 'anonymize' and entity_id = (select v::uuid from tests.ctx where k = 'custOld') and details->>'reason' = 'retention'), 'retention: audited');
select tests.ok(not exists (select 1 from public.notification_outbox where created_at < now() - interval '90 days' and status in ('sent', 'failed', 'cancelled')
                              and (payload <> '{}'::jsonb or recipient not in ('odstranjeno', 'anonimizirano'))), 'retention: old notification contents cleared');
select tests.ok(not exists (select 1 from public.audit_logs where action = 'test' and entity = 'old'), 'retention: audit older than 36 months deleted');
select tests.ok((select (v::jsonb->>'customersAnonymized')::int >= 1 from tests.ctx where k = 'ret'), 'retention: result counts');
set role service_role;
select tests.ok((public.apply_data_retention(500, false)->>'customersAnonymized')::int = 0, 'retention: second run is a no-op');
reset role;
select tests.expect_error($q$update public.salon_settings set retention_months = 6 where salon_id = (select v::uuid from tests.ctx where k = 'salonA')$q$, '23514');

\echo ALL ANALYTICS/GDPR SQL TESTS PASSED
