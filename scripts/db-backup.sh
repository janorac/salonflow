#!/usr/bin/env bash
# Encrypted logical backup of the Salončić DATA (Supabase Free has no automatic backups).
# The schema is versioned in supabase/migrations; the backup holds the data of schema public
# plus auth.users / auth.identities (logins), so a restore = migrations + this file.
#   DATABASE_URL       connection string (Supabase → Connect → Session pooler, port 5432)
#   BACKUP_PASSPHRASE  passphrase for symmetric GPG encryption (AES256)
# Output: backup-<UTC>.sql.gz.gpg. Contains personal data – never store it unencrypted or commit it.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL ni nastavljen}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE ni nastavljen}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="backup-${STAMP}.sql.gz.gpg"
{
  echo "-- Salončić data backup ${STAMP}; restore with scripts/db-restore.sh after applying all migrations"
  pg_dump "$DATABASE_URL" --data-only --no-owner --no-privileges --quote-all-identifiers \
    --table='auth.users' --table='auth.identities'
  pg_dump "$DATABASE_URL" --data-only --no-owner --no-privileges --quote-all-identifiers \
    --schema=public --exclude-table='public.rate_limit_buckets'
} | gzip -9 \
  | gpg --batch --yes --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" --symmetric --cipher-algo AES256 -o "$OUT"
# sanity check: decrypts and contains the core tables
gpg --batch --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" -d "$OUT" 2>/dev/null | gunzip \
  | grep -q 'COPY "public"."appointments"' || { echo "Varnostna kopija ni popolna"; exit 1; }
echo "$OUT ($(stat -c %s "$OUT") B)"
