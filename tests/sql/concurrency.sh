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
