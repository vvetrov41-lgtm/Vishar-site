#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
C="wa-receipt-proof-$$"
IMG=public.ecr.aws/supabase/postgres:17.6.1.143
trap 'docker rm -f "$C" >/dev/null 2>&1 || true' EXIT
docker run --pull never --network none --name "$C" -d --user postgres --entrypoint bash "$IMG" -c 'set -e; initdb -D /tmp/wa-proof -A trust >/tmp/init.log; exec postgres -D /tmp/wa-proof -c listen_addresses= -c unix_socket_directories=/tmp' >/dev/null
for n in $(seq 1 40); do if docker exec "$C" pg_isready -h /tmp -U postgres >/dev/null 2>&1; then break; fi; sleep 1; done
docker exec "$C" psql -X -h /tmp -U postgres -d postgres -Atc 'select version()'
docker exec -i "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < specs/whatsapp-inbound-reliability/receipt-candidate.sql
docker exec -i "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < specs/whatsapp-inbound-reliability/receipt-candidate-test.sql
bash specs/whatsapp-inbound-reliability/receipt-candidate-concurrency.sh "$C"

docker exec -i "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < specs/whatsapp-inbound-reliability/receipt-candidate-fenced-test.sql
