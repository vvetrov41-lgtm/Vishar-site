#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
# Existing local image only, no network, no ports, no persistent volumes.
IMAGE=public.ecr.aws/supabase/postgres:17.6.1.143
docker image inspect "$IMAGE" >/dev/null
{
  cat specs/readable-booking-confirmation/fixture.sql
  python3 - <<'PY'
from pathlib import Path
import re
for path,name in [
 ("supabase/migrations/20260926220000_booking_card_pricing_and_deposit_allocation.sql","booking_card_money"),
 ("supabase/migrations/20261015140000_grouped_booking_card_foundation.sql","booking_group_card_valid")
]:
 s=Path(path).read_text()
 m=re.search(r"create or replace function crm_private\."+name+r"\(.*?\$\$;",s,re.I|re.S)
 assert m,name
 print(m.group())
PY
  cat specs/readable-booking-confirmation/parameter-candidate.sql
  cat specs/readable-booking-confirmation/test-parameter-candidate.sql
  if [[ "${1:-}" == "--integration" ]]; then
    cat specs/readable-booking-confirmation/integration-fixture.sql
    cat specs/readable-booking-confirmation/approval-candidate.sql
    python3 specs/readable-booking-confirmation/build-integration-candidate.py
    cat specs/readable-booking-confirmation/test-integration-candidate.sql
  fi
} | docker run --rm -i --network none --user postgres --entrypoint sh "$IMAGE" -c '
  set -eu
  d=$(mktemp -d /tmp/readable-booking.XXXXXX)
  initdb -D "$d" -A trust --no-locale -E UTF8 >/dev/null
  pg_ctl -D "$d" -o "-c listen_addresses= -k $d" -w start >/dev/null
  trap "pg_ctl -D $d -m immediate stop >/dev/null" EXIT
  psql -h "$d" -d postgres -qAt -v ON_ERROR_STOP=1
'
