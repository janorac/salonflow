#!/usr/bin/env bash
# Test 1: 10 clients try to book the same slot at the same moment -> exactly one wins.
set -uo pipefail
DB="$1"
PSQL="psql -X -q -t -A -d $DB"

SERVICE=$($PSQL -c "select id from public.services where salon_id = (select id from public.salons where slug='salon-marko') order by created_at limit 1")
START=$($PSQL -c "select ((date_trunc('day', now() at time zone 'Europe/Ljubljana') + interval '5 days 9 hours') at time zone 'Europe/Ljubljana')")

for i in $(seq 1 10); do
  $PSQL -c "set role service_role; select pg_sleep(0.2); select public.public_create_booking('salon-marko', '$SERVICE', '$START', 'Race$i', 'T', '1', '+3864055500$i', null, null, false, null);" \
    >/dev/null 2>&1 &
done
wait

COUNT=$($PSQL -c "select count(*) from public.appointments where start_at = '$START' and status = 'confirmed'")
if [ "$COUNT" = "1" ]; then
  echo "ok - concurrent booking of same slot: exactly 1 of 10 succeeded"
else
  echo "FAILED: concurrent booking produced $COUNT appointments"; exit 1
fi

# Test 9 (concurrent): 8 identical admin requests with the SAME idempotency key at the same
# moment, incl. a brand-new customer without phone (worst case for duplicate customers).
SALON=$($PSQL -c "select id from public.salons where slug='salon-marko'")
START2=$($PSQL -c "select ((date_trunc('day', now() at time zone 'Europe/Ljubljana') + interval '20 days 9 hours') at time zone 'Europe/Ljubljana')")
OUT=$(mktemp)
for i in $(seq 1 8); do
  $PSQL -c "set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001'; select pg_sleep(0.2); select public.admin_create_appointment_new_customer('$SALON', '$SERVICE', '$START2', 'Paralel', 'Test', null, null, null, 'manual', null, 'parallel-key-1')->>'id';" \
    2>/dev/null | tail -1 >> "$OUT" &
done
wait
APPTS=$($PSQL -c "select count(*) from public.appointments where idempotency_key = 'parallel-key-1'")
CUSTS=$($PSQL -c "select count(*) from public.customers where first_name = 'Paralel'")
DISTINCT=$(sort -u "$OUT" | grep -c .)
LINES=$(grep -c . "$OUT")
rm -f "$OUT"
if [ "$APPTS" = "1" ] && [ "$CUSTS" = "1" ] && [ "$DISTINCT" = "1" ] && [ "$LINES" = "8" ]; then
  echo "ok - 8 concurrent requests with the same idempotency key: 1 appointment, 1 customer, all 8 got the same id"
else
  echo "FAILED: same-key concurrency -> appointments=$APPTS customers=$CUSTS distinct_ids=$DISTINCT answered=$LINES"; exit 1
fi

# same for an existing customer
CUST=$($PSQL -c "select id from public.customers where first_name = 'Paralel'")
START3=$($PSQL -c "select ((date_trunc('day', now() at time zone 'Europe/Ljubljana') + interval '21 days 9 hours') at time zone 'Europe/Ljubljana')")
OUT=$(mktemp)
for i in $(seq 1 8); do
  $PSQL -c "set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001'; select pg_sleep(0.2); select public.admin_create_appointment('$SALON', '$SERVICE', '$CUST', '$START3', 'manual', null, 'parallel-key-2')->>'id';" \
    2>/dev/null | tail -1 >> "$OUT" &
done
wait
APPTS=$($PSQL -c "select count(*) from public.appointments where idempotency_key = 'parallel-key-2'")
DISTINCT=$(sort -u "$OUT" | grep -c .)
LINES=$(grep -c . "$OUT")
rm -f "$OUT"
if [ "$APPTS" = "1" ] && [ "$DISTINCT" = "1" ] && [ "$LINES" = "8" ]; then
  echo "ok - 8 concurrent requests (existing customer, same key): 1 appointment, same id for all"
else
  echo "FAILED: same-key concurrency (existing customer) -> appointments=$APPTS distinct_ids=$DISTINCT answered=$LINES"; exit 1
fi

# Rate limiting under concurrency: 12 parallel hits on one key with limit 5 -> exactly 5 allowed.
OUT=$(mktemp)
for i in $(seq 1 12); do
  $PSQL -c "set role service_role; select pg_sleep(0.2); select public.rate_limit_hit('concurrency:rl', 5, 60)->>'allowed';" 2>/dev/null | tail -1 >> "$OUT" &
done
wait
ALLOWED=$(grep -c '^true$' "$OUT")
rm -f "$OUT"
if [ "$ALLOWED" = "5" ]; then
  echo "ok - rate limit under concurrency: exactly 5 of 12 parallel requests allowed"
else
  echo "FAILED: rate limit under concurrency allowed $ALLOWED of 12 (expected 5)"; exit 1
fi

# Outbox: 4 workers claim at the same moment from 40 due messages -> every message is claimed
# exactly once (no double processing), all 40 are taken.
APPT=$($PSQL -c "select id from public.appointments order by created_at limit 1")
$PSQL -c "update public.notification_outbox set scheduled_at = now() + interval '100 days' where status in ('pending','failed','processing');
  insert into public.notification_outbox (salon_id, appointment_id, channel, recipient, template_key, payload)
  select a.salon_id, a.id, 'sms', '+38640000000', 'booking_cancelled', '{}'::jsonb from public.appointments a, generate_series(1, 40)
   where a.id = '$APPT';" >/dev/null
OUT=$(mktemp)
for i in $(seq 1 4); do
  $PSQL -c "set role service_role; select pg_sleep(0.2); select id from public.claim_notifications(20, '{sms}');" 2>/dev/null >> "$OUT" &
done
wait
TOTAL=$(grep -cE '^[0-9a-f-]{36}$' "$OUT")
UNIQUE=$(grep -E '^[0-9a-f-]{36}$' "$OUT" | sort -u | grep -c .)
ATTEMPTS=$($PSQL -c "select max(attempts) from public.notification_outbox where recipient = '+38640000000'")
rm -f "$OUT"
if [ "$TOTAL" = "40" ] && [ "$UNIQUE" = "40" ] && [ "$ATTEMPTS" = "1" ]; then
  echo "ok - 4 parallel workers: 40 messages claimed exactly once (no double processing)"
else
  echo "FAILED: parallel outbox claim total=$TOTAL unique=$UNIQUE max_attempts=$ATTEMPTS"; exit 1
fi

# Schedule change racing a public booking: the customer computed the slot with version V,
# the hairdresser closes the day in an open transaction; the booking must wait for the
# per-staff lock and then be refused (SF409) - never booked on the closed day.
DAY=$($PSQL -c "select ((now() at time zone 'Europe/Ljubljana')::date + 30)::text")
SLOT=$($PSQL -c "select (('$DAY'::date + time '10:00') at time zone 'Europe/Ljubljana')")
VER=$($PSQL -c "select schedule_version from public.staff_members where salon_id = '$SALON' and is_active")
$PSQL -c "begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001'; select public.admin_save_day_plan('$SALON', jsonb_build_array(jsonb_build_object('date', '$DAY', 'mode', 'closed'))); select pg_sleep(1.5); commit;" >/dev/null 2>&1 &
sleep 0.4
RES=$($PSQL -c "set role service_role; select public.public_create_booking('salon-marko', '$SERVICE', '$SLOT', 'Tekma', 'U', '1', '+38641777001', null, null, false, 'pub:race-sv', $VER)->>'id';" 2>&1)
wait
BOOKED=$($PSQL -c "select count(*) from public.appointments where idempotency_key = 'pub:race-sv'")
CLOSED=$($PSQL -c "select count(*) from public.schedule_exceptions where salon_id = '$SALON' and exception_date = '$DAY' and is_closed")
if [ "$BOOKED" = "0" ] && [ "$CLOSED" = "1" ] && echo "$RES" | grep -q "Urnik se je vmes spremenil"; then
  echo "ok - booking racing a schedule change waits for the lock and is refused (SF412)"
else
  echo "FAILED: schedule race -> booked=$BOOKED closed=$CLOSED result=$RES"; exit 1
fi

# Anonymization racing a new booking for the same customer (GDPR):
# (a) the booking transaction holds the staff lock and commits a future booking -> the anonymization
#     waits, then sees the booking and is refused; nothing is anonymized.
CUST=$($PSQL -c "insert into public.customers (salon_id, first_name, phone, phone_normalized, email) values ('$SALON', 'Dirka', '041 777 002', '+38641777002', 'dirka@example.si') returning id")
# a Wednesday ~33 days ahead (inside default opening hours, so the public booking is allowed)
SLOT2=$($PSQL -c "select (((now() at time zone 'Europe/Ljubljana')::date + 33 - (extract(isodow from (now() at time zone 'Europe/Ljubljana')::date + 33)::int - 3)) + time '11:00') at time zone 'Europe/Ljubljana'")
$PSQL -c "begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001'; select public.admin_create_appointment('$SALON', '$SERVICE', '$CUST', '$SLOT2', 'phone', null, 'race-anon-1', true); select pg_sleep(1.5); commit;" >/dev/null 2>&1 &
sleep 0.4
RES=$($PSQL -c "set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001'; select public.admin_anonymize_customer('$CUST');" 2>&1)
wait
ANON=$($PSQL -c "select count(*) from public.customers where id = '$CUST' and anonymized_at is not null")
if [ "$ANON" = "0" ] && echo "$RES" | grep -q "prihodnje termine"; then
  echo "ok - anonymization racing a new booking waits and is refused (customer keeps the booking and contact)"
else
  echo "FAILED: anonymize race (a) -> anonymized=$ANON result=$RES"; exit 1
fi
# (b) the anonymization commits first -> a public booking with the old phone number waits, then
#     creates a NEW profile; the anonymized profile gets no booking and no personal data back.
$PSQL -c "set role authenticated; set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001'; select public.admin_cancel_appointment((select id from public.appointments where idempotency_key = 'race-anon-1'), false);" >/dev/null
$PSQL -c "begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001'; select public.admin_anonymize_customer('$CUST'); select pg_sleep(1.5); commit;" >/dev/null 2>&1 &
sleep 0.4
RESB=$($PSQL -c "set role service_role; select public.public_create_booking('salon-marko', '$SERVICE', '$SLOT2', 'Dirka', 'Nova', '041 777 002', '+38641777002', null, null, false, 'pub:race-anon-2')->>'id';" 2>&1)
wait
OLD=$($PSQL -c "select count(*) from public.customers where id = '$CUST' and anonymized_at is not null and phone_normalized is null and email is null")
NEWC=$($PSQL -c "select count(*) from public.appointments a where a.idempotency_key = 'pub:race-anon-2' and a.customer_id <> '$CUST'")
if [ "$OLD" = "1" ] && [ "$NEWC" = "1" ]; then
  echo "ok - booking racing an anonymization waits and creates a new profile (anonymized data stays removed)"
else
  DBG=$($PSQL -c "select a.customer_id = '$CUST', c.first_name, c.anonymized_at, a.created_at from public.appointments a join public.customers c on c.id = a.customer_id where a.idempotency_key = 'pub:race-anon-2'")
  echo "FAILED: anonymize race (b) -> anonymized=$OLD new_profile_booking=$NEWC result=$RESB debug=$DBG"; exit 1
fi
