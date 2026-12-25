#!/usr/bin/env bash
# #1596: what one pgTAP transaction cannot show about the calendar recovery
# sweep: a job locked by another session, two sweeps at once, and a sweep whose
# connection dies before commit.
#
# COMMITS synthetic rows. Run only against a disposable local database:
#   CALENDAR_RECOVERY_DISPOSABLE=1 DATABASE_URL=postgresql://... bash <this file>
set -euo pipefail

[[ "${CALENDAR_RECOVERY_DISPOSABLE:-}" == 1 ]] || { echo 'Set CALENDAR_RECOVERY_DISPOSABLE=1 for a disposable database.' >&2; exit 2; }
: "${DATABASE_URL:?DATABASE_URL is required}"
case "$DATABASE_URL" in
  *@127.0.0.1:*|*@localhost:*|*@/*|*%2F*) ;;
  *) echo 'Refusing to run against a database that is not local.' >&2; exit 2 ;;
esac

backend="select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false);"
q() { psql "$DATABASE_URL" -X -q -A -t -v ON_ERROR_STOP=1 "$@"; }
one() { q -c "$1" | tail -1; }
holder_pid=''
cleanup() { [[ -n "$holder_pid" ]] && kill "$holder_pid" 2>/dev/null || true; }
trap cleanup EXIT

expect() {
  if [[ "$2" != "$3" ]]; then
    echo "not ok - $1: expected $3, got $2" >&2
    exit 1
  fi
  echo "ok - $1"
}

q >/dev/null <<'SQL'
insert into auth.users (id, email) values
  ('c4061000-0000-4000-8000-000000000001', 'recovery-lock-owner@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('c4061000-0000-4000-8000-000000000001', 'recovery-lock-owner@example.test', 'Recovery Lock Owner', 'owner', true);
update public.artist_memberships
set access_level = 'owner', can_view_finance = true, can_manage_finance = true,
    can_manage_sessions = true, can_manage_integrations = true, is_active = true
where profile_id = 'c4061000-0000-4000-8000-000000000001'
  and artist_id = 'a1111111-1111-4111-8111-111111111111';
insert into public.artist_integrations (
  artist_id, integration_type, provider, integration_key, external_account_label, configuration, is_enabled
) values (
  'a1111111-1111-4111-8111-111111111111', 'calendar', 'google', 'google_calendar_vladimir',
  'recovery-lock@example.test',
  '{"calendar_id":"studio-lock@example.test","oauth_scope":"calendar.events","connection_mode":"worker_oauth"}'::jsonb,
  true
) on conflict (artist_id, integration_type, integration_key) do update
  set external_account_label = excluded.external_account_label,
      configuration = excluded.configuration, is_enabled = true;
insert into public.clients (id, full_name, email) values
  ('c4061000-0000-4000-8000-000000000002', 'Synthetic Lock Client', 'recovery-lock-client@example.test');
insert into public.enquiries (
  id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint, status,
  intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at
) values (
  'c4061000-0000-4000-8000-000000000003', 'c4061000-0000-4000-8000-000000000002',
  'a1111111-1111-4111-8111-111111111111', 'PENDING', 'c4061000-0000-4000-8000-000000000004',
  repeat('f', 64), 'accepted', 'complete', 'Synthetic Lock Client', 'recovery-lock-client@example.test',
  '2026-08-05', now()
);
insert into public.projects (id, client_id, enquiry_id, artist_id, title, status, currency) values (
  'c4061000-0000-4000-8000-000000000005', 'c4061000-0000-4000-8000-000000000002',
  'c4061000-0000-4000-8000-000000000003', 'a1111111-1111-4111-8111-111111111111',
  'Recovery lock project', 'active', 'GBP'
);
SQL

# Three appointments from the given day offset, each dead with proof, then a
# verified reconnect.
seed() {
  q >/dev/null <<SQL
select set_config('request.jwt.claims',
  '{"sub":"c4061000-0000-4000-8000-000000000001","role":"authenticated"}', false);
create temporary table booked as
select (public.schedule_appointment(
  'a1111111-1111-4111-8111-111111111111', 'c4061000-0000-4000-8000-000000000002', 'tattoo_session',
  date_trunc('day', now()) + make_interval(days => d, hours => 9),
  date_trunc('day', now()) + make_interval(days => d, hours => 16),
  'confirmed', 'c4061000-0000-4000-8000-000000000003', 'c4061000-0000-4000-8000-000000000005',
  'Synthetic lock test') ->> 'appointment_id')::uuid as id
from generate_series($1, $1 + 2) as d;
$backend
do \$\$
declare v_job record;
begin
  loop
    perform 1 from public.claim_calendar_outbox('calendar-worker-lock', 20, 120);
    exit when not found;
    for v_job in select o.* from public.integration_outbox o
      where o.status = 'leased' and o.session_id in (select id from booked)
    loop
      perform public.service_record_calendar_attempt(v_job.id, 'calendar-worker-lock',
        (v_job.payload ->> 'calendar_version')::int, 'google_calendar_vladimir',
        'recovery-lock@example.test', 'studio-lock@example.test');
      perform public.record_calendar_outbox_result(v_job.id, 'calendar-worker-lock',
        (v_job.payload ->> 'calendar_version')::int, false, null, 'calendar_oauth_expired');
    end loop;
  end loop;
end;
\$\$;
select public.set_calendar_connection_metadata(
  'a1111111-1111-4111-8111-111111111111', 'google_calendar_vladimir', 'recovery-lock@example.test', true);
SQL
}

mine="o.session_id in (select id from public.sessions where enquiry_id = 'c4061000-0000-4000-8000-000000000003')"
dead() { one "select count(*) from public.integration_outbox o where $mine and o.status = 'dead'"; }
unconsumed() { one "select count(*) from crm_private.calendar_oauth_dead_proofs p join public.integration_outbox o on o.id = p.outbox_id where $mine and p.consumed_at is null"; }
sweep_row="crm_private.calendar_oauth_recovery_sweeps w join public.artist_integrations i on i.id = w.integration_id where i.integration_key = 'google_calendar_vladimir'"
due() { q -c "update crm_private.calendar_oauth_recovery_sweeps set next_run_at = now() where state = 'pending'" >/dev/null; }
run_sweep() { q -c "$backend" -c "select public.service_run_calendar_oauth_recovery(50) ->> 'recovered'" | tail -1; }

# Keep a transaction open after running the given statement, and wait until it
# has got there.
hold() {
  PGAPPNAME=calendar_recovery_holder psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 \
    -c "$backend" -c "begin; $1; select pg_sleep(120); commit;" >/dev/null 2>&1 &
  holder_pid=$!
  for _ in $(seq 1 100); do
    [[ "$(one "select count(*) from pg_stat_activity where application_name = 'calendar_recovery_holder' and wait_event = 'PgSleep'")" == 1 ]] && return 0
    sleep 0.1
  done
  echo 'not ok - the holding session never started' >&2
  exit 1
}
drop_holder() {
  q -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'calendar_recovery_holder'" >/dev/null
  wait "$holder_pid" 2>/dev/null || true
  holder_pid=''
  for _ in $(seq 1 100); do
    [[ "$(one "select count(*) from pg_stat_activity where application_name = 'calendar_recovery_holder'")" == 0 ]] && return 0
    sleep 0.1
  done
}

seed 400
expect 'three dead jobs to recover' "$(dead)" 3
locked="$(one "select o.id from public.integration_outbox o where $mine and o.status = 'dead' order by o.created_at, o.id limit 1")"
hold "select 1 from public.integration_outbox where id = '$locked' for update"
due
expect 'a locked job is skipped, the other two are requeued' "$(run_sweep)" 2
expect 'the sweep stays open for the locked job' "$(one "select w.state from $sweep_row")" pending
due
expect 'a run that only meets locked rows requeues nothing' "$(run_sweep)" 0
expect 'and backs off' "$(one "select (w.idle_runs = 1 and w.next_run_at > now())::text from $sweep_row")" true
drop_holder
due
expect 'once released, the job is requeued' "$(run_sweep)" 1
expect 'and the sweep is done' "$(one "select w.state from $sweep_row")" done

seed 410
expect 'three more dead jobs' "$(dead)" 3
due
hold 'select public.service_run_calendar_oauth_recovery(50)'
expect 'a second sweep cannot take the same work' "$(run_sweep)" 0
drop_holder
expect 'a dropped connection requeues nothing' "$(dead)" 3
expect 'and consumes no proof' "$(unconsumed)" 3
due
expect 'the next run takes all three' "$(run_sweep)" 3

echo 'Calendar recovery concurrency checks passed.'
