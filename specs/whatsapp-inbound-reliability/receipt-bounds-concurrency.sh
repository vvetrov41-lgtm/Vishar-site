#!/bin/bash
set -euo pipefail
C="$1"
case "$C" in wa-receipt-real-*) ;; *) exit 2;; esac
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
R=99999999-9999-4999-8999-999999999999
q(){ docker exec "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq -c "$1"; }
q "insert into wa_candidate.routes values ('$R','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true)"
q "insert into wa_candidate.capture_limits(route_id,max_rows,max_bytes) values('$R',2,10000)"
q "begin; select wa_candidate.capture('$R','[{\"id\":\"ordered-A\"},{\"id\":\"ordered-B\"}]'); select pg_sleep(2); commit" >"$T/a" & A=$!
sleep .4
q "select wa_candidate.capture('$R','[{\"id\":\"ordered-B\"},{\"id\":\"ordered-A\"}]')" >"$T/b" & B=$!
wait "$A"; wait "$B"
test "$(q "select count(*) from wa_candidate.receipts where route_id='$R'")" = 2
FIRST=$(grep -E '^\{[0-9]+,[0-9]+\}$' "$T/a")
SECOND=$(cat "$T/b")
test "$(echo "$FIRST"|sed -E 's/\{([0-9]+),([0-9]+)\}/\{\2,\1\}/')" = "$SECOND"
echo 'PASS bounds concurrency: opposite batch order preserved and deduped'
ID=$(q "select min(id) from wa_candidate.receipts where route_id='$R'")
q "begin; select id from wa_candidate.receipts where id=$ID for update; select pg_sleep(3); commit" >"$T/lock" & A=$!
sleep .4
# Under the old ON CONFLICT DO UPDATE, this would hit lock_timeout.
q "set lock_timeout='500ms'; select wa_candidate.capture('$R','[{\"id\":\"ordered-A\"}]')" >"$T/duplicate"
wait "$A"
grep -q '^{' "$T/duplicate"
echo 'PASS bounds concurrency: duplicate ACK does not wait on processor receipt lock'
# Saturated route has no spare slot. An overlapping duplicate is fine,
# but fresh items fail closed, without partial admission.
if q "select wa_candidate.capture('$R','[{\"id\":\"ordered-A\"},{\"id\":\"ordered-C\"}]')" >"$T/over" 2>&1; then exit 1; fi
grep -q 'receipt admission capacity' "$T/over"
test "$(q "select count(*) from wa_candidate.receipts where route_id='$R'")" = 2
echo 'PASS bounds concurrency: saturated mixed batch fails atomically'
