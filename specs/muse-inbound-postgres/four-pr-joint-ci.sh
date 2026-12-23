#!/usr/bin/env bash
# Immutable local-only joint acceptance. No hosted database or provider credentials.
set -euo pipefail
# Canonical already contains #1588 (intake), #1595 (contacts) and #1539 (marketing).
base=a544ecb96f3cd3a2c80be4922ea96165e95bfe39
# Inbox payload was built on this prefix; its delta is applied onto base.
prefix=435c8ac15b93b1556559ff65e7172f7a8a0e91da
inbox=598f1b25ba93d7b0328c42586b2e929dca01478f
intake=ff44fbb50df0a81ace65fdc99566d2152b1ed6e6
contacts=fa12ad57966f880bb215019eb2412b7da8385c3e
marketing=12410a6e9653851c71a95714829416b7563d7773
expected_tree=10e6075f5ccaa633188e7074cd08f7a72e682a4d
root=$(git rev-parse --show-toplevel)
mode=${1:-ci}
[[ $# -le 1 && ( "$mode" == ci || "$mode" == --compose-only ) ]]
if [[ "$mode" == ci ]]; then
  [[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_EVENT_NAME:-} == pull_request ]]
  [[ ${GITHUB_REF:-} == refs/pull/1573/merge && ${GITHUB_BASE_REF:-} == agent/platform-telegram-self-service ]]
  [[ ${EXPECTED_BASE:-} == "$base" && $(git rev-parse HEAD) == "${EXPECTED_HEAD:-}" ]]
  # The PR head is the immutable Inbox payload merged with base; the composed
  # tree is compared with it below (only allowed_drift may differ).
  git merge-base --is-ancestor "$inbox" HEAD
  git merge-base --is-ancestor "$base" HEAD
  [[ $(supabase --version) == 2.110.0 ]]
fi
for ref in "$base" "$prefix" "$inbox" "$intake" "$contacts" "$marketing"; do
  [[ $(git rev-parse "$ref^{commit}") == "$ref" ]]
done
[[ ! -e "$root/supabase/.temp/project-ref" ]]
tmp=$(mktemp -d "${RUNNER_TEMP:-/tmp}/vishar-four-way.XXXXXX")
work="$tmp/composed"
stack_started=0
cleanup() {
  if [[ $stack_started == 1 ]]; then (cd "$work"; supabase stop --no-backup) || true; fi
  cd "$root"
  git worktree remove --force "$work" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
git worktree add --detach "$work" "$base"
cd "$work"
commit_local() {
  git diff --cached --check
  git -c user.name='Vishar CI' -c user.email=ci@example.invalid -c core.hooksPath=/dev/null commit -qm "$1"
}
apply_clean() {
  # Apply only the source delta from the common ancestor, preserving the prefix.
  git diff --binary "$prefix" "$1" > "$tmp/delta.patch"
  git apply --index --3way "$tmp/delta.patch"
  commit_local "$2"
}
for ref in "$prefix" "$intake" "$contacts" "$marketing"; do
  git merge-base --is-ancestor "$ref" "$base"
done
workflow=.github/workflows/crm-booking-validation.yml
acl=supabase/tests/050_rls_roles.sql
manifest=supabase/function-manifest.tsv
# The shared Inbox ACLs and hashes already live on the prefix and base.
for path in "$manifest" "$acl"; do
  [[ $(git rev-parse "$prefix:$path") == $(git rev-parse "$inbox:$path") ]]
done
[[ $(git hash-object "$manifest") == eff5b743334bb1ba00e218c22b49495dc7d2ff91 ]]
[[ $(wc -l < "$manifest") -eq 1195 ]]
apply_clean "$inbox" 'Pinned Inbox continuation and review UI'
git diff --exit-code HEAD^ HEAD -- "$manifest" "$acl" "$workflow"
actual_tree=$(git rev-parse HEAD^{tree})
if [[ "$actual_tree" != "$expected_tree" ]]; then
  echo "Joint tree mismatch: $actual_tree expected $expected_tree" >&2
  exit 1
fi
[[ -z $(git status --porcelain) ]] || exit 1
if [[ "$mode" == ci ]]; then
  allowed_drift=$(printf '%s\n' scripts/verify-today-db-release.mjs specs/muse-inbound-postgres/four-pr-joint-ci.sh supabase/release-transitions/20261212213016.json)
  [[ $(git diff --name-only "$actual_tree" "$EXPECTED_HEAD" | sort) == "$allowed_drift" ]]
fi
[[ ! -e supabase/.temp/project-ref ]]
printf 'VISHAR_FOUR_PR_TREE_PASS: %s\n' "$expected_tree"
[[ "$mode" == ci ]] || exit 0
unset DATABASE_URL SUPABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD PGHOST PGSERVICE PGOPTIONS PGSSLMODE
export PGPASSWORD=postgres
stack_started=1
started=0
for registry in docker.io ghcr.io public.ecr.aws; do
  export SUPABASE_INTERNAL_IMAGE_REGISTRY="$registry"
  if supabase start -x studio,edge-runtime,imgproxy,logflare,vector,mailpit,supavisor; then started=1; break; fi
  supabase stop --no-backup || true
done
[[ $started == 1 ]]
supabase db reset --local --no-seed
psql_local=(psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -X -qAt -v ON_ERROR_STOP=1)
[[ $("${psql_local[@]}" -c 'select count(*)||'"'"':'"'"'||max(version) from supabase_migrations.schema_migrations') == 462:20261212213017 ]]
"${psql_local[@]}" -f scripts/function-manifest.sql > "$tmp/manifest.tsv"
node scripts/check-function-manifest.mjs --compare "$tmp/manifest.tsv"
supabase test db --local
supabase db lint --local --schema public,crm_private,muse_inbound --level error --fail-on error
node --test workers/lib/gmail-inbound-capture.test.mjs specs/muse-inbound-capture/history-capture.test.mjs scripts/test-muse-meta-shared-scheduler.mjs
for fixture in installed-history-continuation-test.sql review-page-test.sql review-decision-page-test.sql recovery-catchup-test.sql; do
  "${psql_local[@]}" -f "specs/muse-inbound-postgres/$fixture"
done
# Fixture loads the current checkout Worker. The diff guard above proves its
# product source is byte-identical to the immutable Inbox payload.
MUSE_INBOUND_LOCAL_CI=true node --test "$root/specs/muse-inbound-postgres/installed-gmail-worker.test.mjs"
# Candidate-only SQL uses the composed schema; each fixture rolls back.
for fixture in capture-health recovery-generations recovery-identity oauth-lifecycle; do
  "${psql_local[@]}" -f "$root/specs/muse-inbound-postgres/activation-candidate/$fixture.test.sql"
done
node specs/marketing-hub/muse-crm-installed-integration.mjs
[[ $("${psql_local[@]}" -c "select concat_ws(':',(select count(*) from crm_private.google_contacts_oauth_generations),(select count(*) from crm_private.google_contacts_recovery_receipts),(select count(*) from crm_private.google_contacts_send_intents),(select count(*) from crm_private.muse_m08_authority),(select count(*) from crm_private.muse_m08_receipt),(select count(*) from crm_private.muse_m08_fact))") == 0:0:0:0:0:0 ]]
printf 'VISHAR_FOUR_PR_DB_PASS: %s\n' "$expected_tree"
