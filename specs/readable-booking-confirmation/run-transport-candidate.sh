#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
s=specs/readable-booking-confirmation
d=$(mktemp -d "${TMPDIR:-/tmp}/vishar-1608-transport.XXXXXX")
trap 'rm -rf "$d"' EXIT
git archive HEAD workers/lib scripts/test-whatsapp-drain.mjs package.json | tar -xf - -C "$d"
touch "$d/.vishar-isolated-transport"
cp "$s/transport-contract.mjs" "$d/workers/lib/readable-booking-contract.mjs"
python3 "$s/apply-transport-candidate.py" "$d"
python3 - "$d/scripts/test-whatsapp-drain.mjs" "$s/transport-tests.inc" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); s=p.read_text(); marker='if (failures > 0) {'
assert s.count(marker)==1
p.write_text(s.replace(marker,Path(sys.argv[2]).read_text()+'\n'+marker))
PY
VISHAR_READABLE_PREVIEWS="$1" node "$d/scripts/test-whatsapp-drain.mjs"
