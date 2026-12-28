#!/usr/bin/env bash
# Temporary CI-only migration preparation. No remote database or deployment.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${GITHUB_HEAD_REF:-}" = agent/1636-direct-image-read
scratch="$(mktemp -d "${RUNNER_TEMP:?}/image-migration.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/supabase/migrations"
cp supabase/config.toml "$scratch/supabase/config.toml"
supabase migration new --help >/dev/null
(cd "$scratch" && supabase migration new mcp_private_image_read)
mapfile -t generated < <(find "$scratch/supabase/migrations" -type f -name '*_mcp_private_image_read.sql')
test "${#generated[@]}" -eq 1
name="$(basename "${generated[0]}")"
[[ "$name" =~ ^[0-9]{14}_mcp_private_image_read\.sql$ ]]
latest="$(find supabase/migrations -maxdepth 1 -type f -name '*.sql' -printf '%f\n' | LC_ALL=C sort | tail -1)"
[[ "$name" > "$latest" ]]
echo "CLI_GENERATED_MIGRATION $name"
dir=specs/1636-direct-image-read
{
  printf 'begin;\ncreate extension if not exists pgtap with schema extensions;\nset local search_path = public, extensions;\n'
  cat "$dir/source-locator-candidate.sql"
  sed -e '/^begin;$/d' -e '/^commit;$/d' -e 's/:image_size/70/g' "$dir/local-storage-fixtures.sql"
  cat "$dir/canonical-sql-probe.sql"
  cat scripts/function-manifest.sql
  printf 'rollback;\n'
} | PGPASSWORD=postgres psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -X -A -t -q -v ON_ERROR_STOP=1 >"$scratch/probe.log"
grep -E '^(ok [0-9]+|not ok [0-9]+|1\.\.|public\.gpt_(resolve_private_image|list_conversation_images)\()' "$scratch/probe.log"
if grep -Eq '^not ok' "$scratch/probe.log"; then exit 1; fi
test "$(grep -Ec '^public\.gpt_(resolve_private_image|list_conversation_images)\(' "$scratch/probe.log")" -eq 2
echo "CANDIDATE_SQL_ROLLED_BACK"
