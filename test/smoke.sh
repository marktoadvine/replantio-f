#!/bin/bash
# Deep-link smoke test: the one path that fails silently if the app breaks.
# Usage: test/smoke.sh [port]   (starts its own server if the port is free)
#
# Needs outbound network: the screening is live against GBIF, Overpass and
# Open-Meteo, and the page pulls Leaflet from unpkg. In a sandbox with
# restricted egress this test cannot pass and is not meaningful -- run
# `node test/check.mjs` there instead, which covers the whole model layer
# offline.
set -u
PORT=${1:-8899}
DIR="$(cd "$(dirname "$0")/.." && pwd)"
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
[ -x "$CHROME" ] || CHROME=$(command -v chromium || command -v google-chrome || echo "/opt/pw-browsers/chromium/chrome-linux/chrome")

if ! curl -s -o /dev/null "http://localhost:$PORT/index.html"; then
  (cd "$DIR" && python3 -m http.server "$PORT" >/dev/null 2>&1 &)
  SERVER_PID=$!
  trap 'kill $SERVER_PID 2>/dev/null' EXIT
  sleep 1
fi

# a ~1 km plot inside Serra dos Orgaos national park, Rio de Janeiro: dense
# Atlantic Forest occurrence data and a strictly protected area, so a working
# build must return threatened species AND a protected-area overlap
DOM=$("$CHROME" --headless=new --disable-gpu --virtual-time-budget=45000 \
  --user-data-dir="$(mktemp -d)" --dump-dom \
  "http://localhost:$PORT/index.html#p=-22.46,-43.00;-22.46,-42.98;-22.44,-42.98;-22.44,-43.00" 2>/dev/null)

fail=0
for needle in "loc-title" "tier-v" "kpi-grid" "sp-row"; do
  if ! grep -q "$needle" <<<"$DOM"; then
    echo "SMOKE FAIL: '$needle' missing from rendered DOM"
    fail=1
  fi
done
if grep -q "Screening area" <<<"$DOM"; then
  echo "SMOKE FAIL: screening never completed (still on the loading state)"
  fail=1
fi
if grep -q "Screening failed" <<<"$DOM"; then
  echo "SMOKE FAIL: the panel rendered its error state"
  fail=1
fi
[ $fail -eq 0 ] && echo "smoke ok: deep link renders a full screening"
exit $fail
