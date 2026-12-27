#!/usr/bin/env bash
# Start the plugin's RomM API on a small published library (hosted/scripts/serve-fixture.ts) in the
# background on 127.0.0.1:8790, and wait until it answers. Its log is compat/.serve.log.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
port="${1:-8790}"
cd "$root/hosted"
[ -d node_modules ] || npm ci --silent
# A server left from an earlier run still holds that run's saves and would answer for the new one
# (Argosy's save upload then gets 409), so stop it first.
pkill -f "scripts/serve-fixture.ts $port" 2>/dev/null && sleep 1 || true
nohup node scripts/serve-fixture.ts "$port" >"$root/compat/.serve.log" 2>&1 </dev/null &
for _ in $(seq 60); do
  curl -fsS "http://127.0.0.1:$port/romm/api/heartbeat" >/dev/null 2>&1 && { echo "serving on http://127.0.0.1:$port/romm"; exit 0; }
  sleep 1
done
cat "$root/compat/.serve.log"
exit 1
