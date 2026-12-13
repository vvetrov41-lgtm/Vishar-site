#!/usr/bin/env bash
# Temporary #1539 joint acceptance gate. Never applies changes to a hosted DB.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_EVENT_NAME:-}" == pull_request ]]
[[ "${GITHUB_BASE_REF:-}" == agent/platform-telegram-self-service ]]
[[ "${GITHUB_REF:-}" == refs/pull/1539/merge ]]
[[ ! -e supabase/.temp/project-ref ]]
[[ "$(supabase --version)" == 2.110.0 ]]
base=0f8f4ccfe3d1dc57cfdf9832427866c5472f2ad6
intake=ff44fbb50df0a81ace65fdc99566d2152b1ed6e6
contacts=fa12ad57966f880bb215019eb2412b7da8385c3e
muse=12410a6e9653851c71a95714829416b7563d7773
expected_tree=7bf5e88aae0c4f62a6b7bb95a05d864c98b625b5
previous=e0336a7377aedc83c35ba19287240fc0ad7aa150
# Only the tested inputs are accepted. No branch-tip substitution.
git merge-base --is-ancestor "$base" HEAD
git merge-base --is-ancestor "$muse" HEAD
for ref in "$base" "$intake" "$contacts" "$muse" "$previous"; do
  test "$(git rev-parse "$ref^{commit}")" = "$ref"
done
test "$(git rev-parse origin/agent/platform-telegram-self-service)" = "$base"
tmp=$(mktemp -d "$RUNNER_TEMP/m08-joint.XXXXXX")
root=$(git rev-parse --show-toplevel)
work="$tmp/composed"
cleanup() {
  cd "$root"
  git worktree remove --force "$work" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
git worktree add --detach "$work" "$base"
cd "$work"
merge() {
  git -c user.name='Vishar CI' -c user.email='ci@example.invalid' -c core.hooksPath=/dev/null merge --no-edit --no-ff "$1"
}
# #1588 (intake) and #1595 (contacts) are already merged into base 0f8f4ccf.
git merge-base --is-ancestor "$intake" HEAD
git merge-base --is-ancestor "$contacts" HEAD
# Dot's exact rehearsal identified shared ACL entries. Preserve both PR-specific validation steps too.
if merge "$muse"; then
  echo 'Expected ACL conflict absent: re-pin the joint composition' >&2
  exit 1
fi
acl=supabase/tests/050_rls_roles.sql
workflow=.github/workflows/crm-booking-validation.yml
test "$(git diff --name-only --diff-filter=U)" = "$(printf '%s\n' "$workflow" "$acl")"
test "$(git rev-parse ":1:$workflow")" = c1264cab8dbce9104ba75146f6f5c836c6ee2ce4
test "$(git rev-parse ":2:$workflow")" = 388dcdc2db5adb4adb07494eb0cd62e6a8922b94
test "$(git rev-parse ":3:$workflow")" = 93e4f9bcb3957c8bb38b49678f826af8a8c1b020
python3 - "$workflow" "$muse" <<'PYWORKFLOW'
from pathlib import Path
import sys
p = Path(sys.argv[1])
prefix, change = p.read_text().split('<<<<<<< HEAD\n')
intake, change = change.split('=======\n')
marketing, suffix = change.split('>>>>>>> ' + sys.argv[2] + '\n')
p.write_text(prefix + intake + '\n' + marketing + suffix)
PYWORKFLOW
test "$(git hash-object "$workflow")" = bd228a0596a6faaf15ecffeff29a138f62ddfaca
git add "$workflow"
test "$(git rev-parse ":1:$acl")" = 17df57224f89ffbc11fd8fa129f819bed12a82e5
test "$(git rev-parse ":2:$acl")" = 19c55af61d110366bb7571e14a86bf91c5da7b32
test "$(git rev-parse ":3:$acl")" = fbafd088010414698e463a55ec4f0f7ea20f0f10
# Preserve both explicit service-only ACL inventories; no privilege change.
git show ":2:$acl" > "$acl"
python3 - "$acl" <<'PY'
import pathlib, sys
p=pathlib.Path(sys.argv[1])
s=p.read_text()
anchor="  -- Private helpers required by RLS; crm_private is not a PostgREST schema.\n"
assert s.count(anchor)==1 and "muse_m08_transaction(" not in s
extra="""  -- M08 Muse admission and read-only reconciliation are CRM Worker only.
  ('crm_private.muse_m08_transaction(text,text,jsonb,jsonb,jsonb)', false, false, true),
  ('public.service_muse_m08_admit(text,jsonb,jsonb,jsonb)', false, false, true),
  ('public.service_muse_m08_reconcile(text,jsonb,jsonb)', false, false, true),

"""
p.write_text(s.replace(anchor,extra+anchor))
PY
test "$(git hash-object "$acl")" = 7dd11ed40a3eeede29c85bcbaad7a26360b89bd9
git add "$acl"
git diff --cached --check
test "$(git write-tree)" = "$expected_tree"
git -c user.name='Vishar CI' -c user.email='ci@example.invalid' -c core.hooksPath=/dev/null commit --no-edit
test "$(git rev-parse HEAD^{tree})" = "$expected_tree"
test -z "$(git status --porcelain)"
for ref in "$base" "$intake" "$contacts" "$muse"; do git merge-base --is-ancestor "$ref" HEAD; done
test "$(git hash-object supabase/function-manifest.tsv)" = eff5b743334bb1ba00e218c22b49495dc7d2ff91
test "$(git hash-object specs/1587-optional-email-intake/legacy-crm-migrated-db.test.jsx)" = d87068bb9862599715fc0bbec2f14c06e2436b3f
test "$(git hash-object specs/1587-optional-email-intake/native-receipt-and-public-gate.sql)" = cef357f83fb8ed32603bac7734c4b92669e8feb7
test "$(git rev-parse "$previous:admin/package-lock.json")" = 91e46d7af78c8790a6fbec5301638b4e77898fec
test "$(grep -c '^MUSE_M08_RECEIVE_ENABLED = "false"$' wrangler.toml)" = 2
test ! -e supabase/.temp/project-ref
unset DATABASE_URL SUPABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD PGHOST PGSERVICE PGOPTIONS PGSSLMODE
export PGPASSWORD=postgres
psql_local=(psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -X -qAt -v ON_ERROR_STOP=1)
# Reuse only this job's disposable stack. No linked/project reset.
supabase db reset --local --no-seed
ledger="select version from supabase_migrations.schema_migrations where version > '20261206190040' order by version"
cmp <("${psql_local[@]}" -c "$ledger") <(printf '%s\n' 20261206230935 20261212212806 20261212213006 20261212213008 20261212213009 20261212213011 20261212213013 20261212213014 20261212213016)
"${psql_local[@]}" -f scripts/function-manifest.sql > "$tmp/function-manifest.tsv"
node scripts/check-function-manifest.mjs --compare "$tmp/function-manifest.tsv"
zero_rows() {
  test "$("${psql_local[@]}" -c "select concat_ws(':',
    (select count(*) from crm_private.google_contacts_oauth_generations),
    (select count(*) from crm_private.google_contacts_recovery_receipts),
    (select count(*) from crm_private.google_contacts_send_intents),
    (select count(*) from crm_private.muse_m08_authority),
    (select count(*) from crm_private.muse_m08_receipt),
    (select count(*) from crm_private.muse_m08_fact))")" = '0:0:0:0:0:0'
}
zero_rows
supabase test db
node specs/marketing-hub/muse-crm-installed-integration.mjs
# Run the outer PR-owned lock regression against this exact installed joint SQL.
node "$root/specs/marketing-hub/muse-crm-locking-integration.mjs"
mkdir "$tmp/legacy"
git archive "$previous" -- admin config | tar -x -C "$tmp/legacy"
cp specs/1587-optional-email-intake/legacy-crm-migrated-db.test.jsx "$tmp/legacy/admin/src/test/"
(cd "$tmp/legacy/admin"; npm ci --ignore-scripts --no-audit --no-fund; CRM_ROLLBACK_DISPOSABLE=1 node node_modules/vitest/vitest.mjs run src/test/legacy-crm-migrated-db.test.jsx)
zero_rows
printf 'VISHAR_M08_JOINT_DB_PASS: %s\n' "$expected_tree"
# Historical predecessor replay is a distinct test, not joint M08 acceptance.
supabase db reset --local --no-seed --version 20261206190040
test "$("${psql_local[@]}" -c 'select max(version) from supabase_migrations.schema_migrations')" = 20261206190040
"${psql_local[@]}" -f specs/1587-optional-email-intake/native-receipt-and-public-gate.sql | tee "$tmp/1588-native-sql.log"
grep -Fqx 'VISHAR_1588_NATIVE_SQL_PASS: manual,GPT trusted,hosted, no write' "$tmp/1588-native-sql.log"
