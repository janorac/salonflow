#!/usr/bin/env bash
# Restore a backup from db-backup.sh into an EMPTY project (never over a live database):
#   1. all files of supabase/migrations are applied in order;
#   2. the data is loaded in one transaction with triggers/FK checks deferred (session_replication_role = replica).
#   TARGET_DATABASE_URL  connection string of the new, empty project
#   BACKUP_PASSPHRASE    passphrase used for the backup
#   $1                   backup-<UTC>.sql.gz.gpg
# Set SKIP_MIGRATIONS=1 if the migrations were already applied to the target.
set -euo pipefail
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL ni nastavljen}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE ni nastavljen}"
FILE="${1:?podajte datoteko varnostne kopije}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
EXISTING=$(psql "$TARGET_DATABASE_URL" -At -c "select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'appointments'")
if [ "${SKIP_MIGRATIONS:-0}" != "1" ] && [ "$EXISTING" != "0" ]; then
  echo "Ciljna baza že vsebuje tabele Salončića – obnova je dovoljena le v prazen projekt."; exit 1
fi
if [ "${RESTORE_CONFIRM:-}" != "OBNOVI" ]; then
  echo "Za obnovo nastavite RESTORE_CONFIRM=OBNOVI (zaščita pred pomotno obnovo)."; exit 1
fi
if [ "${SKIP_MIGRATIONS:-0}" != "1" ]; then
  for f in "$DIR"/supabase/migrations/*.sql; do
    PGOPTIONS="-c client_min_messages=warning" psql "$TARGET_DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null
  done
fi
{ echo "set session_replication_role = replica;"
  gpg --batch --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" -d "$FILE" 2>/dev/null | gunzip
  echo "set session_replication_role = origin;"
} | psql "$TARGET_DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -q >/dev/null
psql "$TARGET_DATABASE_URL" -At -c "select 'saloni ' || (select count(*) from public.salons) || ', stranke ' || (select count(*) from public.customers) || ', rezervacije ' || (select count(*) from public.appointments) || ', uporabniki ' || (select count(*) from auth.users)"
