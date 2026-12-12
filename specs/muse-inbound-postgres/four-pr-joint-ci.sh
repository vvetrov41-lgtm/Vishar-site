#!/usr/bin/env bash
# Immutable local-only joint acceptance. No hosted database or provider credentials.
set -euo pipefail
base=284ea5f34616459c9db4da15552ef37f54299778
inbox=5334af6bad463de29e9143c6c01e19d09d97606b
intake=8739d335bafa2ec79a7df6b42ed1b4b75ebcd340
contacts=fb2dbeaeb18671e8c6b960559aa1cedaf9b8d85e
marketing=355a38705ea515043861a268c33316b19b2898c7
expected_tree=48f9606431b9e32bc897c6deda13a4449da8dc3b
root=$(git rev-parse --show-toplevel)
mode=${1:-ci}
[[ $# -le 1 && ( "$mode" == ci || "$mode" == --compose-only ) ]]
if [[ "$mode" == ci ]]; then
  [[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_EVENT_NAME:-} == pull_request ]]
  [[ ${GITHUB_REF:-} == refs/pull/1573/merge && ${GITHUB_BASE_REF:-} == agent/platform-telegram-self-service ]]
  [[ ${EXPECTED_BASE:-} == "$base" && $(git rev-parse HEAD) == "${EXPECTED_HEAD:-}" ]]
  # The new Inbox pin already includes the rollback-only fixtures.
  # Only this composition script may differ from the reviewed payload.
  git merge-base --is-ancestor "$inbox" HEAD
  [[ $(git diff --name-only "$inbox" HEAD) == specs/muse-inbound-postgres/four-pr-joint-ci.sh ]]
  [[ $(supabase --version) == 2.110.0 ]]
fi
for ref in "$base" "$inbox" "$intake" "$contacts" "$marketing"; do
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
  # Intake predates #1611. Apply only its own delta so it cannot undo the prefix.
  git diff --binary "$base...$1" > "$tmp/delta.patch"
  git apply --index --3way "$tmp/delta.patch"
  commit_local "$2"
}
apply_clean "$intake" 'Pinned intake'
apply_clean "$contacts" 'Pinned Contacts'
resolve_union() {
  python3 - "$@" <<'PY'
from pathlib import Path
import sys
for name in sys.argv[1:]:
    p = Path(name)
    s = p.read_text()
    assert s.count('<<<<<<< ours\n') == s.count('=======\n') == s.count('>>>>>>> theirs\n') == 1, name
    a, r = s.split('<<<<<<< ours\n')
    b, r = r.split('=======\n')
    c, d = r.split('>>>>>>> theirs\n')
    p.write_text(a + b + '\n' + c + d)
PY
  git add -- "$@"
}
workflow=.github/workflows/crm-booking-validation.yml
acl=supabase/tests/050_rls_roles.sql
manifest=supabase/function-manifest.tsv
git diff --binary "$base" "$marketing" > "$tmp/delta.patch"
if git apply --index --3way "$tmp/delta.patch"; then echo 'Expected conflict absent; re-pin'; exit 1; fi
[[ $(git diff --name-only --diff-filter=U) == $(printf '%s\n' "$workflow" "$acl") ]]
resolve_union "$workflow" "$acl"
commit_local 'Pinned Marketing, preserve both validation blocks'
git diff --binary "$base" "$inbox" > "$tmp/delta.patch"
if git apply --index --3way "$tmp/delta.patch"; then echo 'Expected conflict absent; re-pin'; exit 1; fi
[[ $(git diff --name-only --diff-filter=U) == $(printf '%s\n' "$manifest" "$acl") ]]
resolve_union "$acl"
python3 - "$manifest" <<'PY'
from pathlib import Path
import subprocess, sys
p = Path(sys.argv[1])
def entries(stage):
    lines = subprocess.check_output(['git','show',f':{stage}:{p}'],text=True).splitlines()
    m = dict(l.split('\t',1) for l in lines)
    assert len(m) == len(lines) and list(m) == sorted(m)
    return m
base, ours, theirs = (entries(i) for i in (1,2,3))
out = {}
for k in base.keys() | ours.keys() | theirs.keys():
    a,b,c = base.get(k),ours.get(k),theirs.get(k)
    if b == c: v = b
    elif a == b: v = c
    elif a == c: v = b
    else: raise AssertionError('Non-disjoint manifest edit: '+k)
    if v is not None: out[k] = v
assert len(out) == 1195
p.write_text(''.join(f'{k}\t{out[k]}\n' for k in sorted(out)))
PY
git add "$manifest"
commit_local 'Pinned Inbox, preserve all expected ACL and function entries'
[[ $(git rev-parse HEAD^{tree}) == "$expected_tree" && -z $(git status --porcelain) ]]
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
