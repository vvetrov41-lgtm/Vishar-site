#!/bin/bash
# Requires the exact base archive's migrations, shim and four tests only.
# Never takes an external connection string or production credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
SOURCE="$(cd "${1:?pass directory containing exact base migrations and shim}" && pwd)"
C="wa-receipt-real-$$"
IMG=public.ecr.aws/supabase/postgres:17.6.1.143
D=specs/whatsapp-inbound-reliability
test "$(find "$SOURCE/supabase/migrations" -name '*.sql' | wc -l | tr -d ' ')" = 452
trap 'docker rm -f "$C" >/dev/null 2>&1 || true' EXIT
docker run --pull never --network none --name "$C" -d --user postgres \
 -v "$SOURCE/supabase/migrations:/src/migrations:ro" \
 -v "$SOURCE/scripts/test-support/supabase-shim.sql:/src/shim.sql:ro" \
 -v "$SOURCE/supabase/tests:/src/tests:ro" \
 --entrypoint bash "$IMG" -c 'set -e; initdb -D /tmp/wa-proof -A trust >/tmp/init.log; exec postgres -D /tmp/wa-proof -c listen_addresses= -c unix_socket_directories=/tmp' >/dev/null
for n in $(seq 1 40); do if docker exec "$C" pg_isready -h /tmp -U postgres >/dev/null 2>&1; then break; fi; sleep 1; done
docker exec "$C" bash -c '
set -euo pipefail
export PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres PGOPTIONS="-c client_min_messages=warning"
psql -X -q -v ON_ERROR_STOP=1 -f /src/shim.sql
n=0
for f in /src/migrations/*.sql; do
  if ! psql -X -q -v ON_ERROR_STOP=1 -f "$f" >/tmp/migration.log 2>&1; then echo "FAILED $(basename "$f")"; tail -50 /tmp/migration.log; exit 1; fi
  n=$((n+1))
done
echo "MIGRATIONS OK $n"
for test in 201_whatsapp_webhook_ingest.sql 310_booking_card_whatsapp_actions.sql 357_whatsapp_audio_transcriptions.sql 404_communication_media.sql; do
  psql -X -At -v ON_ERROR_STOP=1 -f "/src/tests/$test" >/tmp/test.log 2>&1 || { tail -60 /tmp/test.log; exit 1; }
  if grep -q "^not ok" /tmp/test.log; then grep -A5 "^not ok" /tmp/test.log; exit 1; fi
  echo "BASELINE $test $(grep -c "^ok " /tmp/test.log) passed"
done'
apply(){ docker exec -i "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < "$D/$1"; }
apply receipt-candidate.sql
apply receipt-real-rpc-candidate.sql
apply receipt-real-rpc-test.sql
bash "$D/receipt-real-rpc-concurrency.sh" "$C"
apply receipt-bounds-candidate.sql
apply receipt-bounds-test.sql
bash "$D/receipt-bounds-concurrency.sh" "$C"
apply receipt-security-candidate.sql
apply receipt-security-test.sql
apply receipt-change-candidate.sql
apply receipt-change-test.sql
node "$D/receipt-worker-e2e.mjs" "$C"
apply receipt-gateway-candidate.sql
apply receipt-gateway-test.sql
apply receipt-status-candidate.sql
apply receipt-status-test.sql
apply receipt-media-candidate.sql
apply receipt-media-test.sql
bash "$D/receipt-media-concurrency.sh" "$C"
apply receipt-retention-candidate.sql
apply receipt-retention-test.sql

apply receipt-external-candidate.sql
