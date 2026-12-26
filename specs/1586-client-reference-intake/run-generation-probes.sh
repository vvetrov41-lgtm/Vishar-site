#!/usr/bin/env bash
set -euo pipefail
# Disposable, network-none PostgreSQL only. Never uses a linked Supabase project.
here="$(cd "$(dirname "$0")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel)"
base=f48fd04b4e5ae5ba648397eb118335e21c552322
image=public.ecr.aws/supabase/postgres:15.8.1.085
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git -C "$root" show "$base:supabase/migrations/20261019200000_standalone_client_cards.sql" |
  awk '/^create or replace function crm_private.client_in_artist_scope\(/ {on=1} on {print} on && /^\$\$;$/ {exit}' > "$tmp/canonical-client-scope.sql"
grep -q '^create or replace function crm_private.client_in_artist_scope' "$tmp/canonical-client-scope.sql"
grep -q '^\$\$;$' "$tmp/canonical-client-scope.sql"
cp "$here/source-scope-candidate.sql" "$here/source-scope-probe.sql" "$here/generation-state-probe.sql" "$here/generation-state-concurrency.sh" "$tmp/"
sed '/^do \$\$/,$d' "$here/generation-state-probe.sql" > "$tmp/setup.sql"
# macOS mktemp creates a private directory; grant read/search only on this
# synthetic fixture directory to the disposable container's postgres user.
chmod 755 "$tmp"
chmod 644 "$tmp"/*
run() {
 docker run --rm --pull never --network none --memory 384m --cpus 0.5 \
   --user postgres --entrypoint /bin/sh -v "$tmp:/tmp/probe:ro" "$image" "$@"
}
run -c 'set -eu; initdb -D /tmp/pgprobe -A trust >/dev/null
printf "\nlisten_addresses = \047\047\nunix_socket_directories = \047/tmp\047\nshared_buffers = 32MB\nmax_connections = 12\n" >> /tmp/pgprobe/postgresql.conf
pg_ctl -D /tmp/pgprobe -l /tmp/pgprobe.log -w start >/dev/null
trap "pg_ctl -D /tmp/pgprobe -m fast stop >/dev/null" EXIT
psql -h /tmp -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f /tmp/probe/generation-state-probe.sql
psql -h /tmp -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f /tmp/probe/source-scope-probe.sql'
# Concurrency harness uses /tmp/setup.sql. Copy its fixture into its own
# disposable container, not a host database or an existing Docker stack.
run -c 'set -eu; cp /tmp/probe/setup.sql /tmp/setup.sql; /bin/sh /tmp/probe/generation-state-concurrency.sh'
