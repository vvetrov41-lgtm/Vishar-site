#!/bin/bash
# Network-isolated PostgreSQL only; no external connection or credentials.
set -euo pipefail
C="$1"
D="$2"
case "$C" in wa-receipt-real-[0-9]*) ;; *) exit 2;; esac
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
q(){ docker exec "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq -c "$1"; }
manifest(){ q "select md5(pg_get_functiondef('public.record_communication_inbound_message(uuid,text,text,text,text,timestamptz,text,text,jsonb,jsonb)'::regprocedure)) || ':' || pg_get_constraintdef(oid) from pg_constraint where conrelid='public.communication_messages'::regclass and conname='communication_messages_body_length'"; }
BEFORE=$(manifest)
q "begin;lock public.communication_messages in access share mode;select pg_advisory_xact_lock(160965);select pg_sleep(5);commit" > "$T/holder" & HOLDER=$!
ready=0
for n in $(seq 1 40); do
 if [ "$(q 'select pg_try_advisory_xact_lock(160965)')" = f ];then ready=1;break;fi
 sleep .05
done
test "$ready" = 1
set +e
docker exec -i "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 < "$D/long-text-storage-candidate.sql" > "$T/contended" 2>&1
rc=$?
set -e
test "$rc" -ne 0
grep -q 'lock timeout' "$T/contended"
wait "$HOLDER"
test "$(manifest)" = "$BEFORE"
echo 'PASS long migration: busy table causes bounded lock timeout and complete rollback'
