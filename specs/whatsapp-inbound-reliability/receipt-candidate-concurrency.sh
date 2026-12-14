#!/bin/bash
# Synthetic test harness. Requires caller-created isolated Docker container.
set -euo pipefail
C="$1"
case "$C" in wa-receipt-proof-*) ;; *) exit 2;; esac
q() { docker exec "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq -c "$1"; }
R=44444444-4444-4444-8444-444444444444
q "insert into wa_candidate.routes values ('$R','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true)"
# Hold the first transaction open until the second begins. The second must
# wait on the unique index and return the existing committed receipt.
q "begin; select wa_candidate.capture('$R','[{\"concurrent\":1}]'); select pg_sleep(2); commit" > /tmp/"$C"-a & A=$!
sleep 0.4
q "select wa_candidate.capture('$R','[{\"concurrent\":1}]')" > /tmp/"$C"-b & B=$!
wait "$A"; wait "$B"
test "$(grep -E '^\{[0-9]+\}$' /tmp/"$C"-a)" = "$(cat /tmp/"$C"-b)"
test "$(q "select count(*) from wa_candidate.receipts where route_id='$R'")" = 1
echo 'PASS concurrency: simultaneous capture deduplicates'
q "select wa_candidate.capture('$R','[{\"concurrent\":2}]')" >/dev/null
q "begin; select receipt_id from wa_candidate.claim('$R'); select pg_sleep(2); commit" > /tmp/"$C"-a & A=$!
sleep 0.4
q "select receipt_id from wa_candidate.claim('$R')" > /tmp/"$C"-b & B=$!
wait "$A"; wait "$B"
ID1=$(grep -E '^[0-9]+$' /tmp/"$C"-a)
ID2=$(cat /tmp/"$C"-b)
test -n "$ID1"; test -n "$ID2"; test "$ID1" != "$ID2"
test "$(q "select count(*) from wa_candidate.receipts where route_id='$R' and state='leased'")" = 2
echo 'PASS concurrency: simultaneous claims are distinct'
# Simulated canonical side effect and finish share a transaction. A failure
# between them rolls back both. No actual CRM function is invoked here.
q "create table wa_candidate.synthetic_effects (id bigint primary key)"
q "begin; insert into wa_candidate.synthetic_effects values ($ID1); select wa_candidate.finish('$R',$ID1,1,'committed'); rollback" >/dev/null
test "$(q 'select count(*) from wa_candidate.synthetic_effects')" = 0
test "$(q "select state from wa_candidate.receipts where id=$ID1")" = leased
echo 'PASS transaction: effect and receipt rollback together'
q "begin; insert into wa_candidate.synthetic_effects values ($ID1); select wa_candidate.finish('$R',$ID1,1,'committed'); commit" >/dev/null
test "$(q 'select count(*) from wa_candidate.synthetic_effects')" = 1
test "$(q "select state from wa_candidate.receipts where id=$ID1")" = committed
echo 'PASS transaction: effect and receipt commit together'
rm -f /tmp/"$C"-a /tmp/"$C"-b
