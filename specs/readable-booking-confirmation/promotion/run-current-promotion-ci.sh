#!/usr/bin/env bash
# Offline-only composition validation. No hosted database credentials or provider calls.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_EVENT_NAME:-} == pull_request ]]
[[ ${GITHUB_REF:-} == refs/pull/1608/merge ]]
[[ ${EXPECTED_HEAD:-} == "$(git rev-parse HEAD)" ]]
root=$(git rev-parse --show-toplevel)
cd "$root"
p=specs/readable-booking-confirmation/promotion
expected_base=$(node -p "require('./$p/evidence.json').canonical_base")
[[ ${EXPECTED_BASE:-} == "$expected_base" ]]
git merge-base --is-ancestor "$expected_base" HEAD
[[ -z $(git status --porcelain) && ! -e supabase/.temp/project-ref ]]
[[ $(supabase --version) == 2.110.0 ]]
python3 - <<'PY'
import hashlib,json
from pathlib import Path
p=Path('specs/readable-booking-confirmation/promotion')
e=json.loads((p/'evidence.json').read_text())
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
assert sha(p/'integrated-promotion.patch')==e['patch_sha256']
assert sha(p/'composed-function-manifest.tsv')==e['manifest_sha256']
assert sha(Path('supabase/function-manifest.tsv'))==e['base_manifest_sha256']
PY
git apply --check "$p/integrated-promotion.patch"
git apply "$p/integrated-promotion.patch"
cp "$p/composed-function-manifest.tsv" supabase/function-manifest.tsv
node scripts/check-migration-order.mjs "$expected_base"
# The committed guard checks HEAD. Also validate the exact applied package's
# two on-disk filenames, since its integration SQL is not committed yet.
python3 - "$expected_base" <<'ORDER'
from pathlib import Path
import subprocess,json,sys
p=Path('specs/readable-booking-confirmation/promotion')
e=json.loads((p/'evidence.json').read_text())
base=set(subprocess.check_output(['git','ls-tree','--name-only',sys.argv[1]+':supabase/migrations'],text=True).splitlines())
actual={x.name for x in Path('supabase/migrations').glob('*.sql')}
assert base <= actual
assert actual-base==set(e['own_migrations'])
assert len({x.split('_',1)[0] for x in actual})==len(actual)
assert min(actual-base)>max(base)
ORDER
unset DATABASE_URL SUPABASE_URL SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD PGHOST PGSERVICE PGOPTIONS PGSSLMODE
export PGPASSWORD=postgres
cleanup() { supabase stop --no-backup </dev/null >/dev/null 2>&1 || true; }
trap cleanup EXIT
# Canonical test fixture never seeds real/demo users.
if ! grep -q '^\[db.seed\]' supabase/config.toml; then
 printf '\n[db.seed]\nenabled = false\n' >> supabase/config.toml
fi
started=0
for registry in docker.io public.ecr.aws ghcr.io; do
 export SUPABASE_INTERNAL_IMAGE_REGISTRY="$registry"
 if supabase start -x studio,edge-runtime,imgproxy,logflare,vector,mailpit,supavisor </dev/null; then started=1; break; fi
 cleanup
done
[[ $started == 1 ]]
supabase db reset --local --no-seed </dev/null
psql_local=(psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -X -qAt -v ON_ERROR_STOP=1)
"${psql_local[@]}" -f scripts/function-manifest.sql > "$RUNNER_TEMP/v5-installed.tsv"
cmp "$RUNNER_TEMP/v5-installed.tsv" "$p/composed-function-manifest.tsv"
node scripts/check-function-manifest.mjs --compare "$RUNNER_TEMP/v5-installed.tsv"
expected_migrations=$(node -p "require('./$p/evidence.json').installed_migrations")
[[ $("${psql_local[@]}" -c 'select count(*) from supabase_migrations.schema_migrations') == "$expected_migrations" ]]
expected='sha256:715739e7fdd07a8631c36ea2f1c88fc0144f99a8f5eaa6c3a9799be377f94f2c'
source="docker.io/supabase/pg_prove@${expected}"
if docker pull "$source"; then
 docker tag "$source" "$SUPABASE_INTERNAL_IMAGE_REGISTRY/supabase/pg_prove:3.36"
fi
supabase test db --local </dev/null
supabase db lint --local --schema public,crm_private,muse_inbound --level error --fail-on error </dev/null
"${psql_local[@]}" -f scripts/function-manifest.sql > "$RUNNER_TEMP/v5-after.tsv"
cmp "$RUNNER_TEMP/v5-installed.tsv" "$RUNNER_TEMP/v5-after.tsv"
[[ $("${psql_local[@]}" -c 'select count(*) from public.clients') == 0 ]]
node scripts/test-worker-modules.mjs
node scripts/test-whatsapp-drain.mjs
node scripts/test-whatsapp-reviewed-proposals.mjs
node scripts/test-whatsapp-drain-worker.mjs
node scripts/test-whatsapp-webhook.mjs
node scripts/test-whatsapp-receipt-crypto.mjs
echo "VISHAR_READABLE_BOOKING_COMPOSITION_PASS head=$EXPECTED_HEAD base=$expected_base"
