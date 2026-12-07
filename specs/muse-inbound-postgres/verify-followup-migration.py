#!/usr/bin/env python3
"""Verify the CLI-generated migration from successful run 47729136255."""
import hashlib
import os
from pathlib import Path
import re
import subprocess

if os.environ.get("MUSE_MIGRATION_LOCAL_CI") != "true":
    raise SystemExit("Local CI only")
source = Path(__file__).resolve().parent
root = source.parents[1]
migrations = root / "supabase" / "migrations"
target = migrations / "20261207013003_muse_inbound_recovery_projection.sql"
parts = ("recovery-inventory.sql","meta-route.sql","pinned-review-projection.sql")
body = "-- Inbound recovery, explicit Meta capture policy, and provisional operator read.\n-- No enrollment, historical capture, cursor reset, classification or activation.\n"
for part in parts:
    body += "\n-- Source: specs/muse-inbound-postgres/" + part + "\n"
    body += (source / part).read_text(encoding="utf-8").rstrip() + "\n"
if target.read_bytes() != body.encode("utf-8") or hashlib.sha256(target.read_bytes()).hexdigest() != "67872926d8bd57de77b47db41e9e2ac8ffaa6ee656ee1371bff9bfb70d1cea64":
    raise SystemExit("Committed migration differs from validated CI bytes")
print("MUSE_FOLLOWUP_MIGRATION=" + target.name)
print("MUSE_FOLLOWUP_SHA256=" + hashlib.sha256(body.encode("utf-8")).hexdigest())
for part in ("recovery-inventory-test.sql","meta-route-test.sql","pinned-review-projection-test.sql"):
    test = (source / part).read_text(encoding="utf-8")
    test = "\n".join(line for line in test.splitlines() if not line.startswith("\\ir ")) + "\n"
    (Path(os.environ["RUNNER_TEMP"])/("installed-"+part)).write_text(test,encoding="utf-8")
