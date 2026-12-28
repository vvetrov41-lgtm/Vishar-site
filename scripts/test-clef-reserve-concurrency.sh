#!/usr/bin/env bash
# #1639: what one pgTAP transaction cannot show about the Clef shadow
# reservation: a reserve that had to wait decides on what is true after the wait.
#
# COMMITS synthetic rows. Run only against a disposable local database:
#   CLEF_RESERVE_DISPOSABLE=1 DATABASE_URL=postgresql://... bash <this file>
set -euo pipefail

[[ "${CLEF_RESERVE_DISPOSABLE:-}" == 1 ]] || { echo 'Set CLEF_RESERVE_DISPOSABLE=1 for a disposable database.' >&2; exit 2; }
: "${DATABASE_URL:?DATABASE_URL is required}"
case "$DATABASE_URL" in
  *@127.0.0.1:*|*@localhost:*|*@/*|*%2F*) ;;
  *) echo 'Refusing to run against a database that is not local.' >&2; exit 2 ;;
esac

q() { psql "$DATABASE_URL" -X -q -A -t -v ON_ERROR_STOP=1 "$@"; }
out=$(mktemp -d)
trap 'q -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name like '"'"'clef_%'"'"'" >/dev/null 2>&1 || true; rm -rf "$out"' EXIT

expect() {
  if [[ "$2" != "$3" ]]; then
    echo "not ok - $1: expected $3, got $2" >&2
    exit 1
  fi
  echo "ok - $1"
}

for n in 1 2; do
q >/dev/null <<SQL
insert into public.clients (id, full_name, email)
values ('c1f0${n}000-0000-4000-8000-000000000001', 'Synthetic Clef ${n}', 'clef-lock-${n}@example.test');
insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('c1f0${n}000-0000-4000-8000-000000000002', 'a1111111-1111-4111-8111-111111111111', 'whatsapp',
  'c1f0${n}000-0000-4000-8000-000000000001', 'linked', 'vladimir-production', '44770090099${n}');
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values ('c1f0${n}000-0000-4000-8000-000000000003', 'c1f0${n}000-0000-4000-8000-000000000002',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received', 'Hi', now() - interval '1 hour');
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('c1f0${n}000-0000-4000-8000-000000000003', 'vladimir-production');
insert into public.crm_agent_jobs (
  id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts
)
select 'c1f0${n}000-0000-4000-8000-000000000004', a.id, a.workspace_id, 'c1f0${n}000-0000-4000-8000-000000000001',
  'refresh_client_ai_state', 'clef-lock:${n}', repeat('0', 64), 'pending', 0
from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';
SQL
done
q -c "update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day'" >/dev/null

# A fresh pilot, then both jobs claimed under it.
admit() { # day_calls, expires, lease
  q >/dev/null <<SQL
update crm_private.clef_reply_shadow_admission set daily_call_limit = 0;
update crm_private.clef_reply_shadow_admission set budget_identity = 'clef-lock', daily_call_limit = $1,
  daily_neuron_limit = 5000, monthly_call_limit = 10, monthly_neuron_limit = 38000, expires_at = now() + interval '$2';
update public.crm_agent_jobs set status = 'processing', created_at = clock_timestamp(),
  lease_token = overlay(id::text placing '5' from 36)::uuid, lease_until = now() + interval '$3',
  snapshot_hash = crm_private.client_ai_watermark(artist_id, client_id)
  where source_event_id like 'clef-lock:%';
SQL
}
backend="select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false) \\g /dev/null"
reserve() { echo "select public.service_reserve_clef_reply_shadow('c1f0${1}000-0000-4000-8000-000000000004', 'c1f0${1}000-0000-4000-8000-000000000005') ->> 'status';"; }
ledger() { q -c 'select count(*) from crm_private.clef_reply_shadow_budget_ledger'; }
until_true() {
  for _ in $(seq 1 100); do
    [[ "$(q -c "$1")" == t ]] && return 0
    sleep 0.1
  done
  echo "not ok - never became true: $1" >&2
  exit 1
}
# Run the statement in an open transaction for the given seconds, then commit.
hold() {
  printf '%s\nbegin;\n%s\nselect pg_sleep(%s) \\g /dev/null\ncommit;\n' "$backend" "$1" "$2" \
    | PGAPPNAME=clef_holder q >"$out/holder" &
  holder=$!
  until_true "select exists (select 1 from pg_stat_activity where application_name = 'clef_holder' and wait_event = 'PgSleep')"
}
# Start a statement that must block behind the holder, and confirm it does.
behind() {
  printf '%s\n%s\n' "$backend" "$1" | PGAPPNAME=clef_waiter q >"$out/waiter" &
  waiter=$!
  until_true "select exists (select 1 from pg_stat_activity where application_name = 'clef_waiter' and wait_event_type = 'Lock')"
}
finish() { wait "$holder" "$waiter"; }
waited() { tr -d '\n' < "$out/waiter"; }
serial="select pg_advisory_xact_lock(hashtextextended('crm-clef-reply-shadow-budget', 0)) \\g /dev/null"

admit 5 '1 day' '5 minutes'
hold 'update crm_private.clef_reply_shadow_admission set daily_call_limit = 0;' 2
behind "$(reserve 1)"
finish
expect 'a reserve waiting on a disable sees it' "$(waited)" off

admit 5 '3 seconds' '5 minutes'
hold "$serial" 4
behind "$(reserve 1)"
finish
expect 'a pilot that expired during the wait admits nothing' "$(waited)" off

admit 5 '1 day' '3 seconds'
hold "$serial" 4
behind "$(reserve 1)"
finish
expect 'a lease that ran out during the wait admits nothing' "$(waited)" ineligible
expect 'and nothing was spent' "$(ledger)" 0

admit 1 '1 day' '5 minutes'
hold "$(reserve 1)" 2
behind "$(reserve 2)"
finish
expect 'the first of two overlapping reserves wins' "$(tr -d '\n' < "$out/holder")" reserved
expect 'the second counts it' "$(waited)" budget
expect 'one reservation on the ledger' "$(ledger)" 1

admit 5 '1 day' '5 minutes'
hold "$(reserve 2)" 2
behind 'update crm_private.clef_reply_shadow_admission set daily_call_limit = 0;'
finish
expect 'a disable waits for the reservation in flight' "$(tr -d '\n' < "$out/holder")" reserved
expect 'and then holds' "$(q -c 'select daily_call_limit from crm_private.clef_reply_shadow_admission')" 0

echo 'Clef reservation concurrency checks passed.'
