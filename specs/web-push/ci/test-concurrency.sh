#!/usr/bin/env bash
# Exact local disposable Supabase CI only; commits synthetic rows.
set -euo pipefail
[[ "${WEB_PUSH_DISPOSABLE:-}" == 1 && "${DATABASE_URL:-}" == 'postgresql://postgres@127.0.0.1:54322/postgres' && -n "${PGPASSWORD:-}" ]] || { echo 'disposable exact local stack required'; exit 2; }
q(){ psql "$DATABASE_URL" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
here="$(cd "$(dirname "$0")" && pwd)"
q -f "$here/concurrency-fixture.sql" >/dev/null
dir="$(mktemp -d)"
holder='' waiter=''
trap '[[ -z "$holder" ]] || kill "$holder" 2>/dev/null || true; [[ -z "$waiter" ]] || kill "$waiter" 2>/dev/null || true; rm -rf "$dir"' EXIT
backend="select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false) \\g /dev/null"
waitfor(){ for _ in $(seq 1 100); do [[ "$(q -c "$1")" == t ]] && return 0; sleep 0.1; done; echo 'lock observation failed'; exit 1; }
printf '%s\nbegin;\n%s\nselect pg_sleep(3) \\g /dev/null\ncommit;\n' "$backend" "select public.service_web_push_reserve()->>'leaseId';" | PGAPPNAME=web_push_holder q >"$dir/holder" & holder=$!
waitfor "select exists(select 1 from pg_stat_activity where application_name='web_push_holder' and wait_event='PgSleep')"
printf '%s\n%s\n' "$backend" "select coalesce(public.service_web_push_reserve()->>'leaseId','none');" | PGAPPNAME=web_push_waiter q >"$dir/waiter" & waiter=$!
waitfor "select exists(select 1 from pg_stat_activity where application_name='web_push_waiter' and cardinality(pg_blocking_pids(pid))>0)"
wait "$holder" "$waiter"; holder='' waiter=''
lease=$(tr -d '\n' <"$dir/holder")
[[ "$lease" =~ ^[0-9a-f-]{36}$ && "$(tr -d '\n' <"$dir/waiter")" == none ]]
[[ "$(q -c "select count(*) from crm_private.web_push_attempts where profile_id='f4300000-0000-4000-8000-000000000001'")" == 1 ]]
echo 'PASS actual two-connection reservation lock and single durable claim'
