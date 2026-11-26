-- Faza 7: outbox worker (claim tokens, retry/backoff, final failure, stale locks,
-- obsolete messages, token scrubbing, privileges).
\set ON_ERROR_STOP on

-- isolate: earlier tests left due rows; push them out of the way
update public.notification_outbox set scheduled_at = now() + interval '100 days' where status in ('pending', 'failed', 'processing');

insert into tests.ctx values ('tn', ((select v::timestamptz from tests.ctx where k = 't0') + interval '12 days')::text);

set role service_role;
insert into tests.ctx select 'nRes', public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 'tn'), 'Neža', 'Obvestila', '070 100 200', '+38670100200',
  'neza@example.com', null, false, 'pub:notif-1')::text;
insert into tests.ctx select 'nId', v::jsonb->>'id' from tests.ctx where k = 'nRes';
reset role;

select tests.ok((select count(*) = 3 and count(*) filter (where channel = 'email') = 1
                   and count(*) filter (where template_key = 'reminder' and channel = 'sms' and scheduled_at > now()) = 1
                   and count(*) filter (where payload ? 'cancelToken') = 2
                 from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'nId')),
  'booking queues SMS + e-mail confirmation (with token) and an SMS reminder (without token)');

-- ------------------------------------------------------------ channel filter + claim token
set role service_role;
create temp table c1 as select * from public.claim_notifications(10, '{email}');
reset role;
select tests.ok((select count(*) = 1 and bool_and(channel = 'email' and status = 'processing' and attempts = 1 and claim_token is not null) from c1),
  'worker claims only configured channels');
set role service_role;
select tests.ok(not public.mark_notification_sent((select id from c1), gen_random_uuid(), 'x'), 'a foreign claim token cannot mark a message sent');
select tests.ok(public.mark_notification_failed((select id from c1), gen_random_uuid(), 'x', true) = 'lost', 'a foreign claim token cannot mark a message failed');
select tests.ok(public.mark_notification_sent((select id from c1), (select claim_token from c1), 'resend-1'), 'the holder marks it sent');
select tests.ok(not public.mark_notification_sent((select id from c1), (select claim_token from c1), 'resend-2'), 'marking twice has no effect');
reset role;
select tests.ok((select status = 'sent' and not (payload ? 'cancelToken') and claim_token is null and provider_message_id = 'resend-1'
                 from public.notification_outbox where id = (select id from c1)), 'sent: token scrubbed, provider id stored');

-- ------------------------------------------------------------ retry with backoff, then permanent failure
set role service_role;
create temp table c2 as select * from public.claim_notifications(10, '{sms}');
select tests.ok((select count(*) from c2) = 1, 'SMS confirmation claimed (reminder not due yet)');
select tests.ok(public.mark_notification_failed((select id from c2), (select claim_token from c2), 'provider timeout', true) = 'retry', 'temporary error -> retry');
reset role;
select tests.ok((select status = 'failed' and attempts = 1 and payload ? 'cancelToken'
                   and scheduled_at between now() + interval '55 seconds' and now() + interval '65 seconds'
                 from public.notification_outbox where id = (select id from c2)), 'retry keeps the token and waits 1 minute');
set role service_role;
select tests.ok((select count(*) from public.claim_notifications(10, '{sms}')) = 0, 'not retried before the backoff expires');
reset role;
update public.notification_outbox set scheduled_at = now() where id = (select id from c2);
set role service_role;
create temp table c3 as select * from public.claim_notifications(10, '{sms}');
select tests.ok((select attempts = 2 from c3), 'retried after backoff (attempt 2)');
select tests.ok(public.mark_notification_failed((select id from c3), (select claim_token from c3), 'provider 503', true, 600) = 'retry', 'second temporary error');
reset role;
select tests.ok((select scheduled_at > now() + interval '9 minutes' from public.notification_outbox where id = (select id from c3)),
  'provider Retry-After is respected');
update public.notification_outbox set scheduled_at = now() where id = (select id from c3);
set role service_role;
create temp table c4 as select * from public.claim_notifications(10, '{sms}');
select tests.ok(public.mark_notification_failed((select id from c4), (select claim_token from c4), 'invalid number', false) = 'failed', 'permanent error -> final');
reset role;
select tests.ok((select status = 'failed' and attempts = max_attempts and not (payload ? 'cancelToken')
                 from public.notification_outbox where id = (select id from c4)), 'final failure: no more attempts, token scrubbed');
update public.notification_outbox set scheduled_at = now() where id = (select id from c4);
set role service_role;
select tests.ok((select count(*) from public.claim_notifications(10, '{sms,email}')) = 0, 'final failures are never claimed again');
reset role;
select tests.ok((select status = 'confirmed' from public.appointments where id = (select v::uuid from tests.ctx where k = 'nId')),
  'notification failures never touch the booking');

-- ------------------------------------------------------------ attempts limit
update public.notification_outbox set status = 'pending', attempts = 4, max_attempts = 5, scheduled_at = now(),
       payload = payload || '{"cancelToken":"t"}'
 where id = (select id from c4);
set role service_role;
create temp table c5 as select * from public.claim_notifications(10, '{sms}');
select tests.ok((select attempts = 5 from c5), 'last attempt claimed');
select tests.ok(public.mark_notification_failed((select id from c5), (select claim_token from c5), 'timeout', true) = 'failed',
  'temporary error on the last attempt -> final');
reset role;
select tests.ok((select attempts <= max_attempts and not (payload ? 'cancelToken') from public.notification_outbox where id = (select id from c5)),
  'attempts never exceed the maximum');

-- ------------------------------------------------------------ crashed worker (stale lock)
update public.notification_outbox set status = 'pending', attempts = 0, max_attempts = 5, scheduled_at = now(),
       payload = payload || '{"cancelToken":"t"}', error_message = null
 where id = (select id from c5);
set role service_role;
create temp table c6 as select * from public.claim_notifications(10, '{sms}');
select tests.ok((select count(*) from public.claim_notifications(10, '{sms}', 30)) = 0, 'a fresh lock is respected');
reset role;
update public.notification_outbox set locked_at = now() - interval '10 minutes' where id = (select id from c6);
set role service_role;
create temp table c7 as select * from public.claim_notifications(10, '{sms}', 300);
select tests.ok((select attempts = 2 and claim_token <> (select claim_token from c6) from c7), 'a stale lock is reclaimed with a new claim token');
select tests.ok(not public.mark_notification_sent((select id from c6), (select claim_token from c6), 'late'),
  'the crashed worker can no longer mark the message');
reset role;
update public.notification_outbox set locked_at = now() - interval '10 minutes', attempts = max_attempts where id = (select id from c7);
set role service_role;
select tests.ok((select count(*) from public.claim_notifications(10, '{sms}', 300)) = 0, 'stale row without attempts left is not claimed');
reset role;
select tests.ok((select status = 'failed' and not (payload ? 'cancelToken') and error_message like '%did not finish%'
                 from public.notification_outbox where id = (select id from c7)), 'stale row without attempts left becomes a final failure');

-- ------------------------------------------------------------ obsolete messages are not sent
-- move the appointment: the pending reminder is replaced; an unsent old confirmation must not go out
update public.notification_outbox set status = 'pending', attempts = 0, max_attempts = 5, scheduled_at = now(), error_message = null
 where id = (select id from c7);
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select public.admin_reschedule_appointment((select v::uuid from tests.ctx where k = 'nId'),
  (select v::timestamptz from tests.ctx where k = 'tn') + interval '2 hours', true);
reset role;
update public.notification_outbox set scheduled_at = now()
 where appointment_id = (select v::uuid from tests.ctx where k = 'nId') and status = 'pending' and template_key <> 'reminder';
set role service_role;
create temp table c8 as select * from public.claim_notifications(10, '{sms,email}');
reset role;
select tests.ok((select status = 'cancelled' and error_message = 'obsolete: appointment moved' and not (payload ? 'cancelToken')
                 from public.notification_outbox where id = (select id from c7)), 'old confirmation of a moved appointment is not sent');
select tests.ok((select count(*) = 2 and bool_and(template_key = 'booking_rescheduled') from c8), 'the change notice (SMS + e-mail) is sent');
select tests.ok((select bool_and(payload ? 'cancelToken') from c8), 'change notice carries the new cancel link');

-- cancelled appointment: pending change notice is dropped, cancellation notice goes out
update public.notification_outbox set status = 'pending', claim_token = null, locked_at = null, attempts = 0
 where id in (select id from c8);
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select public.admin_cancel_appointment((select v::uuid from tests.ctx where k = 'nId'), true);
reset role;
update public.notification_outbox set scheduled_at = now()
 where appointment_id = (select v::uuid from tests.ctx where k = 'nId') and status = 'pending';
set role service_role;
create temp table c9 as select * from public.claim_notifications(10, '{sms,email}');
reset role;
select tests.ok((select count(*) = 2 and bool_and(template_key = 'booking_cancelled') and not bool_or(payload ? 'cancelToken') from c9),
  'cancellation notice is sent (without a cancel link)');
select tests.ok(not exists (select 1 from public.notification_outbox where id in (select id from c8) and status <> 'cancelled'),
  'change notice of a cancelled appointment is not sent');
select tests.ok(not exists (select 1 from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'nId')
                            and template_key = 'reminder' and status in ('pending', 'processing')), 'reminders of a cancelled appointment are cancelled');
update public.notification_outbox set status = 'sent', claim_token = null where id in (select id from c9);

-- reminder less than 30 minutes before the start is not sent
set role service_role;
insert into tests.ctx select 'rRes', public.public_create_booking('salon-marko', (select v::uuid from tests.ctx where k = 'serviceA'),
  (select v::timestamptz from tests.ctx where k = 'tn') + interval '4 hours', 'Rok', 'Opomnik', '070 100 201', '+38670100201',
  null, null, false, 'pub:notif-2')::text;
reset role;
insert into tests.ctx select 'rId', v::jsonb->>'id' from tests.ctx where k = 'rRes';
update public.notification_outbox set status = 'sent' where appointment_id = (select v::uuid from tests.ctx where k = 'rId') and template_key <> 'reminder';
update public.appointments set start_at = now() + interval '20 minutes',
       service_end_at = now() + interval '20 minutes' + make_interval(mins => duration_minutes),
       block_end_at = now() + interval '20 minutes' + make_interval(mins => duration_minutes + buffer_minutes) where id = (select v::uuid from tests.ctx where k = 'rId');
update public.notification_outbox set scheduled_at = now(),
       payload = jsonb_set(payload, '{startAt}', to_jsonb((select start_at from public.appointments where id = (select v::uuid from tests.ctx where k = 'rId'))))
 where appointment_id = (select v::uuid from tests.ctx where k = 'rId') and template_key = 'reminder';
set role service_role;
select tests.ok((select count(*) from public.claim_notifications(10, '{sms,email}')) = 0, 'late reminder is not claimed');
reset role;
select tests.ok((select status = 'cancelled' and error_message = 'obsolete: less than 30 minutes before start'
                 from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'rId') and template_key = 'reminder'),
  'reminder less than 30 minutes before the appointment is cancelled');

-- no reminder is scheduled when the reminder time has already passed
update public.appointments set start_at = now() + interval '2 hours',
       service_end_at = now() + interval '2 hours' + make_interval(mins => duration_minutes),
       block_end_at = now() + interval '2 hours' + make_interval(mins => duration_minutes + buffer_minutes) where id = (select v::uuid from tests.ctx where k = 'rId');
select public._enqueue_notifications((select v::uuid from tests.ctx where k = 'rId'), 'booking_rescheduled', 'tok');
select tests.ok((select count(*) from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'rId')
                 and template_key = 'reminder' and status = 'pending') = 0, 'no reminder when the appointment is within the reminder window');
select tests.ok((select count(*) from public.notification_outbox where appointment_id = (select v::uuid from tests.ctx where k = 'rId')
                 and channel = 'email') = 0, 'no e-mail notifications without an e-mail address');
update public.notification_outbox set status = 'cancelled' where appointment_id = (select v::uuid from tests.ctx where k = 'rId');

-- ------------------------------------------------------------ parameters and privileges
set role service_role;
select tests.expect_error($q$select * from public.claim_notifications(0, '{sms}')$q$, 'SF422');
select tests.expect_error($q$select * from public.claim_notifications(10, '{sms}', 5)$q$, 'SF422');
select tests.ok((public.notification_outbox_stats() ? 'due') and not (public.notification_outbox_stats()::text ~ '@|\+386'),
  'stats endpoint data contains no personal data');
reset role;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.expect_error($q$select payload from public.notification_outbox limit 1$q$, '42501');
select tests.ok((select count(*) from public.notification_outbox) >= 0, 'owner can still read notification status (without payload)');
select tests.expect_error($q$select * from public.claim_notifications(10, '{sms}')$q$, '42501');
select tests.expect_error($q$select public.mark_notification_sent(gen_random_uuid(), gen_random_uuid(), 'x')$q$, '42501');
select tests.expect_error($q$select public.mark_notification_failed(gen_random_uuid(), gen_random_uuid(), 'x', true)$q$, '42501');
select tests.expect_error($q$select public.notification_outbox_stats()$q$, '42501');
select tests.expect_error($q$update public.notification_outbox set status = 'sent'$q$, '42501');
reset role;
set role anon;
select tests.expect_error($q$select status from public.notification_outbox limit 1$q$, '42501');
select tests.expect_error($q$select * from public.claim_notifications(10, '{sms}')$q$, '42501');
reset role;

-- leave a clean state for the concurrency script
update public.notification_outbox set scheduled_at = now() + interval '100 days' where status in ('pending', 'failed');

\echo 'ALL PHASE 7 SQL TESTS PASSED'
