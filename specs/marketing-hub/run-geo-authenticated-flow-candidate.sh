#!/usr/bin/env bash
# One actual canonical PG17 auth/import/readback + two-session CAS proof.
# Existing disposable runner's psql connection environment only. No credentials
# in this script, no live DB, no provider, no new service. Runner destroys DB.
set -euo pipefail
umask 077
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/geo-candidate.XXXXXXXX")"
a_pid=''
b_pid=''
cleanup(){ if [[ -n "$a_pid" ]]; then wait "$a_pid" 2>/dev/null || true;fi; if [[ -n "$b_pid" ]]; then wait "$b_pid" 2>/dev/null || true;fi; rm -f "$work"/a.log "$work"/b.log "$work"/entries.json; rmdir "$work" 2>/dev/null || true; }
trap cleanup EXIT
: "${GEO_MANIFEST_OUT:?manifest output path in isolated runner required}"
# The existing CI stack exposes only its loopback local DB, not a linked project.
# Guard the exact dedicated job and container before connecting to its conventional
# postgres database name, otherwise allow only the explicit disposable database.
if [[ "${PGDATABASE:-}" == postgres ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_WORKFLOW:-}" == 'CRM and booking validation' &&
    "${GITHUB_JOB:-}" == geo_pg17_prepare && "${PGHOST:-}" == 127.0.0.1 && "${PGPORT:-}" == 54322 &&
    "${PGUSER:-}" == postgres && -z "${PGHOSTADDR:-}" && -z "${PGSERVICE:-}" ]] ||
    { echo 'HOLD not exact local CI route';exit 1; }
  test ! -e "$here/../../supabase/.temp/project-ref"
  grep -qx 'project_id = "vishar-geo-1738-local-ci"' "$here/../../supabase/config.toml"
  docker inspect --format '{{.State.Running}}' supabase_db_vishar-geo-1738-local-ci | grep -qx true
  export PGOPTIONS='-c geo.candidate_ci=1738-local'
elif [[ ! "${PGDATABASE:-}" =~ ^geo_candidate_[a-z0-9_]+$ ]]; then
  echo 'HOLD no explicitly disposable database';exit 1
fi
db="$(psql -XqAt -v ON_ERROR_STOP=1 -c "select current_database() || ':' || current_setting('server_version_num')")"
[[ "$db" =~ ^geo_candidate_[a-z0-9_]+:17[0-9]{4}$ || ( "$db" =~ ^postgres:17[0-9]{4}$ && "${PGOPTIONS:-}" == "-c geo.candidate_ci=1738-local" ) ]] || { echo 'HOLD disposable PG17 required'; exit 1; }
# This same actual test creates fixture rows only inside the disposable DB.
psql -X -v ON_ERROR_STOP=1 -v geo_concurrency=1 -v "geo_manifest_out=$GEO_MANIFEST_OUT" -f "$here/test-geo-authenticated-flow-candidate.sql"
# Exclude receipt generation from the concurrent payload; both sessions use
# exact same synthetic entries and expected generation1 before any write.
psql -XqAt -v ON_ERROR_STOP=1 >"$work/entries.json" <<'SQL'
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true) \gset
with held as (
 select public.service_marketing_geo_snapshot_candidate('f1738000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','geo-test','geo-project','["geo.example.test"]')->'entries' as entries
), added as (
 select entries,(entries->0)||jsonb_build_object('record',(entries->0->'record')||jsonb_build_object(
 'evidence','e-'||repeat('3',32),'run_id','2026-01-05.'||repeat('3',32),'digest',repeat('c',64))) as entry from held
)
select entries||jsonb_build_array(entry) from added;
rollback;
SQL
[[ -s "$work/entries.json" ]] || { echo 'HOLD no fixture payload'; exit 1; }
entries="$(cat "$work/entries.json")"
# A confirms the write, holds the property lock briefly, then commits.
psql -XqAt -v ON_ERROR_STOP=1 -v "entries=$entries" >"$work/a.log" 2>&1 <<'SQL' &
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true) \gset
select public.service_marketing_geo_commit_candidate('f1738000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','geo-test',1,:'entries'::jsonb)->>'generation';
\echo A_LOCK_HELD
select pg_sleep(8);
commit;
SQL
a_pid=$!
for _ in $(seq 1 50); do
  grep -qx 'A_LOCK_HELD' "$work/a.log" && break
  kill -0 "$a_pid" 2>/dev/null || break
  sleep 0.1
done
grep -qx 'A_LOCK_HELD' "$work/a.log" && kill -0 "$a_pid" 2>/dev/null || { echo 'HOLD first transaction did not hold lock'; exit 1; }
# B reaches the same row while A transaction holds it. It must fail 40001.
PGAPPNAME=geo-candidate-cas-b psql -XqAt -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -v "entries=$entries" >"$work/b.log" 2>&1 <<'SQL' &
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true) \gset
select public.service_marketing_geo_commit_candidate('f1738000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','geo-test',1,:'entries'::jsonb);
commit;
SQL
b_pid=$!
# Prove actual concurrent lock wait, not just a sequential stale transaction.
blocked=false
for _ in $(seq 1 30); do
  if [[ "$(psql -XqAt -v ON_ERROR_STOP=1 -c "select count(*) from pg_stat_activity where datname=current_database() and application_name='geo-candidate-cas-b' and wait_event_type='Lock'")" == '1' ]]; then blocked=true;break;fi
  kill -0 "$b_pid" 2>/dev/null || break
  sleep 0.1
done
[[ "$blocked" == true ]] || { echo 'HOLD no observed concurrent lock wait'; exit 1; }
wait "$a_pid";a_pid=''
if wait "$b_pid"; then b_pid='';echo 'HOLD stale concurrent commit succeeded';exit 1;fi
b_pid=''
grep -qx '2' "$work/a.log" && grep -q '40001: stale_snapshot' "$work/b.log" || { echo 'HOLD exact concurrent outcome missing'; exit 1; }
# Current authorized readback must show precisely two current rows, generation2.
after="$(psql -XqAt -v ON_ERROR_STOP=1 <<'SQL'
begin;
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1738000-0000-4000-8000-000000000001"}',true) \gset
with v as (select public.marketing_geo_read_candidate('a1111111-1111-4111-8111-111111111111','geo-test','2026-01-05','2026-01-11',null,50) data)
select (data->>'generation')||':'||jsonb_array_length(data->'entries') from v;
rollback;
SQL
)"
[[ "$after" == '2:2' ]] || { echo 'HOLD current readback mismatch'; exit 1; }
echo 'PASS canonical authenticated PG17 import/replay/readback + one exact concurrent stale CAS rejection'
