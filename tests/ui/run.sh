#!/usr/bin/env bash
# Builds the app against the mock Supabase and runs the browser smoke test.
# Requires: python3 + playwright (pip install playwright), Google Chrome at /usr/bin/google-chrome.
set -euo pipefail
cd "$(dirname "$0")/../.."
MOCK=http://127.0.0.1:54399
OUT=${UI_SHOTS:-tests/ui/screenshots}
mkdir -p "$OUT"
export NEXT_PUBLIC_SUPABASE_URL=$MOCK NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=mock
npx next build >/dev/null
node tests/ui/mock-supabase.mjs & MOCK_PID=$!
npx next start -p 3124 >/tmp/salonflow-ui.log 2>&1 & NEXT_PID=$!
trap 'kill $MOCK_PID $NEXT_PID 2>/dev/null || true' EXIT
sleep 4
python3 tests/ui/api_test.py http://localhost:3124 "$MOCK"
python3 tests/ui/screens.py http://localhost:3124 "$MOCK" "$OUT"
if grep -q "Error" /tmp/salonflow-ui.log; then echo "FAIL - server errors in log"; grep -m5 "Error" /tmp/salonflow-ui.log; exit 1; fi
