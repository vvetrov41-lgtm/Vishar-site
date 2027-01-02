#!/usr/bin/env bash
# Applies every tracked migration, then this candidate and its test, to a
# throwaway local PostgreSQL cluster. Takes no connection string or credential.
# Same shim as scripts/run-crm-db-tests.sh, minus pgTAP, which this test does not use.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/reel-insights-XXXXXX")"
as() { if [ "$(id -u)" -eq 0 ]; then su postgres -s /bin/bash -c "$1"; else bash -c "$1"; fi; }
trap 'as "$BIN/pg_ctl -D $WORK/data -m immediate stop" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
if [ "$(id -u)" -eq 0 ]; then chown postgres "$WORK"; fi
as "$BIN/initdb -D $WORK/data -U postgres --auth=trust --encoding=UTF8 --locale=C" >/dev/null
as "$BIN/pg_ctl -D $WORK/data -l $WORK/log -o \"-k $WORK -h '' -c fsync=off -c full_page_writes=off\" -w start" >/dev/null
sql() { as "PGOPTIONS='-c client_min_messages=warning' $BIN/psql -h $WORK -U postgres -d postgres -X -q -v ON_ERROR_STOP=1"; }
sed -E '/create extension if not exists pgtap/d' "$ROOT/scripts/test-support/supabase-shim.sql" | sql >/dev/null
# Hosted columns the shim does not model yet.
sql <<'SQL'
alter table auth.sessions add column if not exists oauth_client_id uuid,
  add column if not exists not_after timestamptz;
alter table auth.refresh_tokens add column if not exists session_id uuid,
  add column if not exists revoked boolean;
alter table storage.objects add column if not exists updated_at timestamptz default now();
SQL
for file in "$ROOT"/supabase/migrations/*.sql; do
  sql < "$file" >/dev/null 2>"$WORK/error" || { echo "FAILED $(basename "$file")" >&2; tail -5 "$WORK/error" >&2; exit 1; }
done
echo "migrations applied: $(ls "$ROOT"/supabase/migrations/*.sql | wc -l)"
# Draft to check: reel-insights (already mounted) or another specs directory.
NAME="${1:-reel-insights}"
if [ "$NAME" != reel-insights ]; then
  sql < "$ROOT/specs/$NAME/candidate.sql"
fi
sql < "$ROOT/specs/$NAME/candidate-test.sql"
echo "$NAME candidate: ok"
