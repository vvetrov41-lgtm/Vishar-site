#!/bin/bash
# Requires the disposable, fully migrated test database and real RPC fixtures.
set -euo pipefail
C="$1"
case "$C" in wa-receipt-real-*) ;; *) exit 2;; esac
R=66666666-6666-4666-8666-666666666666
I=da111111-1111-4111-8111-111111111111
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
q(){ docker exec "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq -c "$1"; }
q "select wa_candidate.capture('$R','[{\"from\":\"447700910010\",\"id\":\"wamid.SYNTHETICREVOCATION1\",\"timestamp\":\"1786777600\",\"type\":\"text\",\"text\":{\"body\":\"route revoke race\"}}]')" >/dev/null
read -r ID F < <(q "select receipt_id||' '||fence from wa_candidate.claim('$R')")
# Revocation owns the actual integration row first; processor must wait and
# reject the now-disabled integration before any CRM write.
q "begin; update public.artist_integrations set is_enabled=false where id='$I'; select pg_sleep(2); commit" >"$TMP/revoke" & A=$!
sleep .4
(q "select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false); select wa_candidate.process_real('$R',$ID,$F)" >"$TMP/process" 2>&1 && exit 1 || grep -q 'integration unavailable' "$TMP/process") & B=$!
wait "$A"; wait "$B"
test "$(q "select count(*) from public.communication_messages where provider_message_id='wamid.SYNTHETICREVOCATION1'")" = 0
test "$(q "select state from wa_candidate.receipts where id=$ID")" = leased
echo 'PASS real concurrency: revoke wins, no canonical effect'
q "update public.artist_integrations set is_enabled=true where id='$I'"
# Processor wins first. Revocation must wait on the shared integration lock.
q "begin; select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true); select wa_candidate.process_real('$R',$ID,$F); select pg_sleep(2); commit" >"$TMP/commit" & A=$!
sleep .4
q "update public.artist_integrations set is_enabled=false where id='$I'" >"$TMP/revoke" & B=$!
wait "$A"; wait "$B"
grep -q '^committed$' "$TMP/commit"
test "$(q "select count(*) from public.communication_messages where provider_message_id='wamid.SYNTHETICREVOCATION1'")" = 1
test "$(q "select state from wa_candidate.receipts where id=$ID")" = committed
test "$(q "select is_enabled from public.artist_integrations where id='$I'")" = f
echo 'PASS real concurrency: process commits before revoke, exactly one effect'
q "update public.artist_integrations set is_enabled=true where id='$I'"
