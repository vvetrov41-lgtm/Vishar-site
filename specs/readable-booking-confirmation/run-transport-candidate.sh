#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
# The previously isolated sender is now integrated into the Worker.
# All Graph and Supabase requests in the test are mocked.
VISHAR_READABLE_PREVIEWS="${1:?provide offline SQL preview JSONL}" node scripts/test-whatsapp-drain.mjs
