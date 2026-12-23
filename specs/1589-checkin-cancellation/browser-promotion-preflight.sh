#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${GITHUB_HEAD_REF:-}" = agent/crm-1589-checkin-cancellation-spec
grep -q '^project_id = "vishar-1589-local-ci"$' supabase/config.toml
test ! -f supabase/.temp/project-ref
test -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}"
docker context inspect --format '{{.Endpoints.docker.Host}}' | grep -q '^unix://'
db=supabase_db_vishar-1589-local-ci
test "$(docker inspect --format '{{.Name}}' "$db")" = "/$db"
tmp="$(mktemp -d "${RUNNER_TEMP:?}/checkin-promotion.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
dir=specs/1589-checkin-cancellation
python3 "$dir/browser-promotion.py" > "$tmp/migration.sql"
cmp "$tmp/migration.sql" "$dir/browser-promotion.sql"
{
 printf 'begin;\ncreate extension if not exists pgtap with schema extensions;\nset local search_path=public,extensions;\nselect no_plan();\n'
 cat "$tmp/migration.sql"
 cat scripts/function-manifest.sql
 python3 - <<'PY'
from pathlib import Path
s=Path('supabase/tests/1589_lifecycle_manual_cancel_candidate.sql').read_text()
print(s[s.index('insert into public.workspaces'):s.index('create function pg_temp.as_cancel_profile')])
PY
 cat "$dir/browser-promotion-probe.sql"
 printf '\nrollback;\n'
} | docker exec -i "$db" psql -X -qAt -U postgres -d postgres -v ON_ERROR_STOP=1 > "$tmp/probe.log"
grep -E '^(ok [0-9]+|not ok [0-9]+|1\.\.)' "$tmp/probe.log"
if grep -q '^not ok' "$tmp/probe.log"; then exit 1; fi
grep -q '^1\.\.' "$tmp/probe.log"
python3 - "$tmp/probe.log" <<'PY'
import re,sys
from pathlib import Path
def lines(path):
    return dict(l.rsplit('\t',1) for l in Path(path).read_text().splitlines()
                if re.fullmatch(r'(?:public|crm_private)\..+\t[0-9a-f]{64}',l))
base=lines('supabase/function-manifest.tsv'); actual=lines(sys.argv[1])
assert base and all(actual.get(k)==v for k,v in base.items()), 'existing manifest drift'
new={k:v for k,v in actual.items() if k not in base}
assert new and all('checkin_v1' in k or k.startswith(('public.manage_scheduled_checkin_cancellation(', 'crm_private.guard_checkin_browser_activation(')) for k in new),new
for k,v in sorted(new.items()):
    print('CHECKIN_MANIFEST '+k+'\t'+v)
print('CHECKIN_MANIFEST_COUNT',len(new))
PY
echo "BROWSER_PROMOTION_ROLLED_BACK"
