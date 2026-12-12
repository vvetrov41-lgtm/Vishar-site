#!/bin/bash
# Requires the exact base archive's migrations, shim and four tests only.
# Never takes an external connection string or production credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
SOURCE="$(cd "${1:?pass directory containing exact base migrations and shim}" && pwd)"
C="wa-receipt-real-$$"
IMG=public.ecr.aws/supabase/postgres:17.6.1.143
D=specs/whatsapp-inbound-reliability
count="$(find "$SOURCE/supabase/migrations" -name '*.sql' | wc -l | tr -d ' ')"
if [ "${3:-}" = prefix-1611 ]; then
  test "$count" = 453
  python3 - "$SOURCE/supabase/migrations/20261206230935_muse_inbound_queue.sql" <<'PYHASH'
import hashlib,sys
from pathlib import Path
b=Path(sys.argv[1]).read_bytes()
assert hashlib.sha1(b'blob '+str(len(b)).encode()+b'\0'+b).hexdigest()=='2cb7bfe2b3c5a197b4d12a7e8288dc36094e263e'
print('Verified #1611 migration blob')
PYHASH
else
  test "$count" = 452
fi
T=$(mktemp -d)
trap 'docker rm -f "$C" >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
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
for test in 201_whatsapp_webhook_ingest.sql 310_booking_card_whatsapp_actions.sql 357_whatsapp_audio_transcriptions.sql 404_communication_media.sql 265_gpt_communications_inbox.sql; do
  psql -X -At -v ON_ERROR_STOP=1 -f "/src/tests/$test" >/tmp/test.log 2>&1 || { tail -60 /tmp/test.log; exit 1; }
  if grep -q "^not ok" /tmp/test.log; then grep -A5 "^not ok" /tmp/test.log; exit 1; fi
  echo "BASELINE $test $(grep -c "^ok " /tmp/test.log) passed"
done'
apply(){ docker exec -i "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < "$D/$1"; }
run_length_test() {
  docker exec -i "$C" psql -X -At -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -v candidate="$1" < "$D/long-text-storage-test.sql" > "/tmp/wa-length-$$.log" 2>&1 || { tail -45 "/tmp/wa-length-$$.log"; return 1; }
  if grep -q '^not ok' "/tmp/wa-length-$$.log"; then grep -A4 '^not ok' "/tmp/wa-length-$$.log"; return 1; fi
  echo "LONG TEXT candidate=$1 $(grep -c '^ok ' "/tmp/wa-length-$$.log") passed"
  rm -f "/tmp/wa-length-$$.log"
}
if [ "${2:-}" = signed ]; then
  node "$D/long-text-worker-e2e.mjs" "$C" before
  apply long-text-storage-candidate.sql
  node "$D/long-text-worker-e2e.mjs" "$C" after
  exit 0
fi
run_length_test false
bash "$D/long-text-migration-lock.sh" "$C" "$D"
docker exec -i "$C" psql -X -Atq -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < "$SOURCE/scripts/function-manifest.sql" > "$T/before.tsv"
apply long-text-storage-candidate.sql
docker exec -i "$C" psql -X -Atq -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < "$SOURCE/scripts/function-manifest.sql" > "$T/after.tsv"
python3 "$D/long-text-manifest-check.py" "$T/before.tsv" "$T/after.tsv"
run_length_test true
docker exec "$C" bash -c '
set -euo pipefail
export PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres PGOPTIONS="-c client_min_messages=warning"
for test in 201_whatsapp_webhook_ingest.sql 310_booking_card_whatsapp_actions.sql 357_whatsapp_audio_transcriptions.sql 404_communication_media.sql 265_gpt_communications_inbox.sql; do
  psql -X -At -v ON_ERROR_STOP=1 -f "/src/tests/$test" >/tmp/test.log 2>&1 || { tail -60 /tmp/test.log; exit 1; }
  if grep -q "^not ok" /tmp/test.log; then grep -A5 "^not ok" /tmp/test.log; exit 1; fi
  echo "POST-CANDIDATE $test $(grep -c "^ok " /tmp/test.log) passed"
done'

docker exec -i "$C" psql -X -At -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < "$D/long-text-reader-test.sql" > "/tmp/wa-length-reader-$$.log" 2>&1 || { tail -45 "/tmp/wa-length-reader-$$.log"; exit 1; }
if grep -q '^not ok' "/tmp/wa-length-reader-$$.log"; then grep -A4 '^not ok' "/tmp/wa-length-reader-$$.log"; exit 1; fi
echo "LONG READER $(grep -c '^ok ' "/tmp/wa-length-reader-$$.log") passed"
rm -f "/tmp/wa-length-reader-$$.log"

