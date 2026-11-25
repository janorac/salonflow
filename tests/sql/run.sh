#!/usr/bin/env bash
# Runs migrations + SQL tests against a throwaway database.
# Requires a local PostgreSQL 15+ superuser connection (PGHOST/PGUSER or local socket).
set -eo pipefail
cd "$(dirname "$0")/../.."

DB="salonflow_test_$$"
PSQL="psql -X -q -v ON_ERROR_STOP=1"

createdb "$DB"
trap 'dropdb --if-exists "$DB"' EXIT

$PSQL -d "$DB" -f tests/sql/00_supabase_stub.sql
for f in supabase/migrations/*.sql; do
  $PSQL -d "$DB" -f "$f"
done
$PSQL -d "$DB" -f supabase/seed.sql >/dev/null
for t in tests/sql/*.test.sql; do
  $PSQL -o /dev/null -d "$DB" -f "$t" 2>&1 | sed "s/^psql:[^ ]* //"
done
bash tests/sql/concurrency.sh "$DB"
