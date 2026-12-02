-- Obvestila: e-pošta privzeto, SMS izbirno (vklopi upravljavec) z mesečno mejo, e-poštni opomnik,
-- e-pošta iz javnega obrazca za profil brez e-pošte.
\set ON_ERROR_STOP on

reset role;
-- salon B: defaults (SMS off). A bookable service and a weekday ~40 days ahead.
with x as (
  insert into public.services (salon_id, name, price_cents, default_duration_minutes, buffer_minutes)
  values ((select v::uuid from tests.ctx where k = 'salonB'), 'Striženje B', 1500, 30, 0) returning id)
insert into tests.ctx select 'serviceB', id from x;
insert into tests.ctx values ('ef', ((now() at time zone 'Europe/Ljubljana')::date + 40
  - (extract(isodow from (now() at time zone 'Europe/Ljubljana')::date + 40)::int - 3))::text); -- a Wednesday
create function tests.ef_at(p_time text) returns timestamptz language sql as
  $$ select ((select v::date from tests.ctx where k = 'ef') + p_time::time) at time zone 'Europe/Ljubljana' $$;
grant execute on function tests.ef_at(text) to service_role, authenticated;

select tests.ok((select not sms_enabled and sms_monthly_limit = 0 from public.salon_settings
                  where salon_id = (select v::uuid from tests.ctx where k = 'salonB')), 'new salons: SMS off by default');

-- ---------------------------------------------------------------- e-mail only
set role service_role;
select tests.ok(not (public.public_salon('salon-petra')->>'smsNotifications')::boolean, 'public profile says: no SMS');
insert into tests.ctx select 'ef1', public.public_create_booking('salon-petra', (select v::uuid from tests.ctx where k = 'serviceB'),
  tests.ef_at('09:00'), 'Eva', 'Email', '031 500 001', '+38631500001', 'eva@example.si', null, false, 'pub:ef-1')::text;
reset role;
select tests.ok((select count(*) = 2 and count(*) filter (where channel = 'email' and template_key = 'booking_confirmed' and payload ? 'cancelToken') = 1
                        and count(*) filter (where channel = 'email' and template_key = 'reminder' and not payload ? 'cancelToken' and scheduled_at > now()) = 1
                   from public.notification_outbox where appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef1')),
  'SMS off: e-mail confirmation + e-mail reminder, no SMS');
select tests.ok((select v::jsonb->'notifications' = '{"email": true, "sms": false}'::jsonb from tests.ctx where k = 'ef1'), 'booking result reports the channels');

set role service_role;
insert into tests.ctx select 'ef2', public.public_create_booking('salon-petra', (select v::uuid from tests.ctx where k = 'serviceB'),
  tests.ef_at('10:00'), 'Brez', 'Emaila', '031 500 002', '+38631500002', null, null, false, 'pub:ef-2')::text;
reset role;
select tests.ok(not exists (select 1 from public.notification_outbox where appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef2')),
  'SMS off and no e-mail: nothing queued (and nothing to pay)');
select tests.ok((select v::jsonb->'notifications' = '{"email": false, "sms": false}'::jsonb from tests.ctx where k = 'ef2'), 'result: no channels');

-- ---------------------------------------------------------------- existing profile without e-mail + e-mail typed now
set role service_role;
insert into tests.ctx select 'ef3', public.public_create_booking('salon-petra', (select v::uuid from tests.ctx where k = 'serviceB'),
  tests.ef_at('11:00'), 'Brez', 'Emaila', '031 500 002', '+38631500002', 'brez@example.si', null, false, 'pub:ef-3')::text;
reset role;
select tests.ok((select email is null from public.customers where phone_normalized = '+38631500002'
                  and salon_id = (select v::uuid from tests.ctx where k = 'salonB')), 'profile is not changed from the public form');
select tests.ok((select notify_email = 'brez@example.si' from public.appointments where id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef3')),
  'typed e-mail kept on this appointment');
select tests.ok((select count(*) = 2 and bool_and(recipient = 'brez@example.si') and count(*) filter (where payload ? 'cancelToken') = 1
                   from public.notification_outbox where appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef3')),
  'confirmation (with cancel link) and reminder go to the typed e-mail');
select tests.ok(not exists (select 1 from public.notification_outbox where appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef2')),
  'the earlier booking of that profile is not affected');
-- later events for that booking also reach the typed address
set role service_role;
select public.public_cancel_booking((select o.payload->>'cancelToken' from public.notification_outbox o
  where o.appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef3') and o.template_key = 'booking_confirmed'));
reset role;
select tests.ok(exists (select 1 from public.notification_outbox where appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef3')
                          and template_key = 'booking_cancelled' and channel = 'email' and recipient = 'brez@example.si'),
  'cancellation e-mail reaches the typed address');
select tests.ok((select status = 'cancelled' from public.notification_outbox where appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef3')
                   and template_key = 'reminder'), 'reminder cancelled with the booking');

-- ---------------------------------------------------------------- the salon cannot switch on paid SMS itself
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.expect_error($q$update public.salon_settings set sms_enabled = true where salon_id = (select v::uuid from tests.ctx where k = 'salonB')$q$, '42501');
select tests.expect_error($q$update public.salon_settings set sms_monthly_limit = 9999 where salon_id = (select v::uuid from tests.ctx where k = 'salonB')$q$, '42501');
update public.salon_settings set min_notice_minutes = 60 where salon_id = (select v::uuid from tests.ctx where k = 'salonB');
select tests.ok(true, 'booking settings stay editable by the salon');
reset role;

-- ---------------------------------------------------------------- SMS enabled by the operator, with a monthly limit
update public.salon_settings set sms_enabled = true, sms_monthly_limit = 4 where salon_id = (select v::uuid from tests.ctx where k = 'salonB');
set role service_role;
select tests.ok((public.public_salon('salon-petra')->>'smsNotifications')::boolean, 'public profile says: SMS');
insert into tests.ctx select 'ef4', public.public_create_booking('salon-petra', (select v::uuid from tests.ctx where k = 'serviceB'),
  tests.ef_at('12:00'), 'Sms', 'Ena', '031 500 004', '+38631500004', null, null, false, 'pub:ef-4')::text;
insert into tests.ctx select 'ef5', public.public_create_booking('salon-petra', (select v::uuid from tests.ctx where k = 'serviceB'),
  tests.ef_at('13:00'), 'Sms', 'Dva', '031 500 005', '+38631500005', 'dva@example.si', null, false, 'pub:ef-5')::text;
reset role;
select tests.ok((select count(*) = 2 from public.notification_outbox where channel = 'sms'
                  and appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef4')), 'SMS under the limit: confirmation + reminder');
select tests.ok((select count(*) filter (where channel = 'sms') = 0 and count(*) filter (where channel = 'email') = 2
                   from public.notification_outbox where appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef5')),
  'monthly limit reached: no SMS, e-mail still sent');
select tests.ok((select count(*) * 2 <= 4 from public.notification_outbox where channel = 'sms' and status <> 'cancelled'
                  and salon_id = (select v::uuid from tests.ctx where k = 'salonB')), 'planned SMS parts (2 per message) stay within the limit');
select tests.ok((select v::jsonb->'notifications' = '{"email": true, "sms": false}'::jsonb from tests.ctx where k = 'ef5'), 'result reflects the limit');

-- ---------------------------------------------------------------- hard limit when sending (parts of multi-part SMS)
-- simulate the worker: claim both SMS of ef4 and reserve their real part counts
update public.notification_outbox set status = 'processing', claim_token = gen_random_uuid(), locked_at = now(), scheduled_at = now()
 where channel = 'sms' and appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef4');
insert into tests.ctx select 'smsConf', id::text from public.notification_outbox where channel = 'sms' and template_key = 'booking_confirmed'
  and appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef4');
insert into tests.ctx select 'smsRem', id::text from public.notification_outbox where channel = 'sms' and template_key = 'reminder'
  and appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef4');
set role service_role;
select tests.ok(public.reserve_sms_units((select v::uuid from tests.ctx where k = 'smsConf'),
  (select claim_token from public.notification_outbox where id = (select v::uuid from tests.ctx where k = 'smsConf')), 3), 'reserve 3 parts (multi-part SMS)');
select tests.ok(public.reserve_sms_units((select v::uuid from tests.ctx where k = 'smsConf'),
  (select claim_token from public.notification_outbox where id = (select v::uuid from tests.ctx where k = 'smsConf')), 3), 'retry of the same row does not count again');
select tests.ok(not public.reserve_sms_units((select v::uuid from tests.ctx where k = 'smsRem'),
  (select claim_token from public.notification_outbox where id = (select v::uuid from tests.ctx where k = 'smsRem')), 2), '3 + 2 parts > limit 4: refused');
select tests.ok(not public.reserve_sms_units((select v::uuid from tests.ctx where k = 'smsConf'), gen_random_uuid(), 1), 'foreign claim token: refused');
reset role;
select tests.ok((select status = 'cancelled' and error_message like 'sms_quota%' and sms_units is null
                   from public.notification_outbox where id = (select v::uuid from tests.ctx where k = 'smsRem')), 'over-limit SMS cancelled, never sent');
select tests.ok((select coalesce(sum(sms_units), 0) <= 4 from public.notification_outbox where salon_id = (select v::uuid from tests.ctx where k = 'salonB')
                  and channel = 'sms'), 'reserved parts never exceed the limit');
-- operator switches SMS off: a claimed SMS is not sent
update public.salon_settings set sms_enabled = false where salon_id = (select v::uuid from tests.ctx where k = 'salonB');
update public.notification_outbox set status = 'processing', claim_token = gen_random_uuid(), sms_units = null, error_message = null
 where id = (select v::uuid from tests.ctx where k = 'smsRem');
set role service_role;
select tests.ok(not public.reserve_sms_units((select v::uuid from tests.ctx where k = 'smsRem'),
  (select claim_token from public.notification_outbox where id = (select v::uuid from tests.ctx where k = 'smsRem')), 1), 'SMS switched off: refused');
reset role;
update public.salon_settings set sms_enabled = true where salon_id = (select v::uuid from tests.ctx where k = 'salonB');
-- usage for the settings page
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.ok((select (u->>'smsUnitsUsed')::int = 3 and (u->>'smsLimit')::int = 4 from (select public.admin_notification_usage((select v::uuid from tests.ctx where k = 'salonB')) u) x),
  'usage: SMS parts used this month');
select tests.expect_error($q$select public.admin_notification_usage((select v::uuid from tests.ctx where k = 'salonA'))$q$, 'SF403');
reset role;

-- ---------------------------------------------------------------- delivery status (provider webhook)
update public.notification_outbox set status = 'sent', provider_message_id = 'resend-ef5', sent_at = now()
 where channel = 'email' and template_key = 'booking_confirmed' and appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef5');
set role service_role;
select tests.ok(public.record_delivery_event('resend-ef5', 'delivered', now(), null), 'delivered event recorded');
select tests.ok(public.record_delivery_event('resend-ef5', 'delayed', now(), null), 'late "delayed" event accepted');
select tests.ok(not public.record_delivery_event('unknown-id', 'delivered', now(), null), 'unknown message id ignored');
select tests.ok(not public.record_delivery_event('resend-ef5', 'opened', now(), null), 'unknown status ignored');
reset role;
select tests.ok((select delivery_status = 'delivered' and delivered_at is not null from public.notification_outbox where provider_message_id = 'resend-ef5'),
  'final "delivered" not overwritten by "delayed"');
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.expect_error($q$select public.record_delivery_event('resend-ef5', 'bounced')$q$, '42501');
select tests.expect_error($q$select public.reserve_sms_units(gen_random_uuid(), gen_random_uuid(), 1)$q$, '42501');
select tests.ok((select delivery_status = 'delivered' from public.notification_outbox where provider_message_id = 'resend-ef5'), 'salon sees the delivery status');
reset role;

-- manage page data: channels only, no addresses
set role service_role;
select tests.ok((select public.public_booking_by_token((select o.payload->>'cancelToken' from public.notification_outbox o
  where o.appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef4') and o.template_key = 'booking_confirmed' limit 1))->'notifications'
  = '{"email": false, "sms": true}'::jsonb), 'manage page knows the channels');
select tests.ok(public.public_booking_by_token((select o.payload->>'cancelToken' from public.notification_outbox o
  where o.appointment_id = (select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef5') and o.template_key = 'booking_confirmed' limit 1))::text
  not like '%example.si%', 'manage page data contains no e-mail address');
reset role;

-- internal helpers are not callable from the API roles
set role service_role;
select tests.expect_error($q$select public._enqueue_notifications(gen_random_uuid(), 'booking_confirmed')$q$, '42501');
select tests.expect_error($q$select public._notification_channels(gen_random_uuid())$q$, '42501');
reset role;

-- ---------------------------------------------------------------- GDPR covers notify_email
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.ok((select a->>'contactEmail' = 'brez@example.si' from jsonb_array_elements(public.admin_export_customer(
  (select id from public.customers where phone_normalized = '+38631500002' and salon_id = (select v::uuid from tests.ctx where k = 'salonB')))->'appointments') a
  where a->>'contactEmail' is not null), 'export includes the e-mail typed for a booking');
select public.admin_cancel_appointment((select (v::jsonb->>'id')::uuid from tests.ctx where k = 'ef2'), false);
select public.admin_anonymize_customer((select id from public.customers where phone_normalized = '+38631500002'
  and salon_id = (select v::uuid from tests.ctx where k = 'salonB')));
reset role;
select tests.ok(not exists (select 1 from public.appointments where notify_email = 'brez@example.si'), 'anonymization clears the typed e-mail');

\echo ALL EMAIL-FIRST SQL TESTS PASSED
