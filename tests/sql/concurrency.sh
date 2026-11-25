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
