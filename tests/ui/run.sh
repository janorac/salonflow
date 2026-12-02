#!/usr/bin/env bash
# Builds the app against the mock Supabase and runs the browser smoke test.
# Requires: python3 + playwright (pip install playwright), Google Chrome at /usr/bin/google-chrome.
set -euo pipefail
cd "$(dirname "$0")/../.."
MOCK=http://127.0.0.1:54399
OUT=${UI_SHOTS:-tests/ui/screenshots}
mkdir -p "$OUT"
export NEXT_PUBLIC_SUPABASE_URL=$MOCK NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=mock SUPABASE_SECRET_KEY=mock-secret-server-only
export NEXT_PUBLIC_SITE_URL=http://localhost:3124 CRON_SECRET=mock-cron-secret-0123456789
export INFOBIP_BASE_URL=$MOCK/infobip INFOBIP_API_KEY=mock-infobip-secret INFOBIP_SENDER=SalonFlow
export RESEND_BASE_URL=$MOCK/resend RESEND_API_KEY=mock-resend-secret EMAIL_FROM="SalonFlow <obvestila@salonflow.si>"
if curl -s -o /dev/null http://127.0.0.1:3124 2>/dev/null; then echo "FAIL - port 3124 is already in use (stale server)"; exit 1; fi
npx next build >/dev/null
# the service-role key must never reach the browser bundle
for secret in mock-secret-server-only mock-cron-secret-0123456789 mock-infobip-secret mock-resend-secret; do
  if grep -rq "$secret" .next/static; then echo "FAIL - secret '$secret' found in client bundle"; exit 1; fi
done
echo "ok - no server secret (Supabase, cron, Infobip, Resend) in the client bundle"
node tests/ui/mock-supabase.mjs & MOCK_PID=$!
npx next start -p 3124 >/tmp/salonflow-ui.log 2>&1 & NEXT_PID=$!
# next start spawns a separate next-server process: stop whatever listens on the test port
trap 'kill $MOCK_PID $NEXT_PID 2>/dev/null; fuser -k -n tcp 3124 >/dev/null 2>&1; true' EXIT
sleep 4
python3 tests/ui/api_test.py http://localhost:3124 "$MOCK"
python3 tests/ui/screens.py http://localhost:3124 "$MOCK" "$OUT"
python3 tests/ui/public_test.py http://localhost:3124 "$MOCK" "$OUT"
python3 tests/ui/notifications_test.py http://localhost:3124 "$MOCK"
if grep -qE "[0-9a-f]{64}|mock-(infobip|resend|cron)-secret" /tmp/salonflow-ui.log; then echo "FAIL - token or secret in server log"; exit 1; fi
echo "ok - no cancel token or provider secret in the server log"
if grep -q "Error" /tmp/salonflow-ui.log; then echo "FAIL - server errors in log"; grep -m5 "Error" /tmp/salonflow-ui.log; exit 1; fi
