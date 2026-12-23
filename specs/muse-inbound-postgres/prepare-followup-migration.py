#!/usr/bin/env python3
"""Compose the next migration with the pinned CLI, disposable CI only."""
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
before = set(migrations.glob("*.sql"))
if not any(p.name.endswith("_muse_inbound_queue.sql") for p in before):
    raise SystemExit("Canonical queue migration missing")
subprocess.run(["supabase","migration","new","--help"],cwd=root,check=True,stdout=subprocess.DEVNULL)
subprocess.run(["supabase","migration","new","muse_inbound_recovery_projection"],cwd=root,check=True)
created = set(migrations.glob("*.sql")) - before
if len(created) != 1:
    raise SystemExit("Expected one generated file")
target = created.pop()
if not re.fullmatch(r"\d{14}_muse_inbound_recovery_projection\.sql",target.name):
    raise SystemExit("Unexpected migration filename")
if int(target.name.split("_")[0]) <= max(int(p.name.split("_")[0]) for p in before):
    raise SystemExit("Migration version not above canonical history")
parts = ("recovery-inventory.sql","meta-route.sql","pinned-review-projection.sql")
body = "-- Inbound recovery, explicit Meta capture policy, and provisional operator read.\n-- No enrollment, historical capture, cursor reset, classification or activation.\n"
for part in parts:
    body += "\n-- Source: specs/muse-inbound-postgres/" + part + "\n"
    body += (source / part).read_text(encoding="utf-8").rstrip() + "\n"
target.write_text(body,encoding="utf-8")
print("MUSE_FOLLOWUP_MIGRATION=" + target.name)
print("MUSE_FOLLOWUP_SHA256=" + hashlib.sha256(body.encode("utf-8")).hexdigest())
for part in ("recovery-inventory-test.sql","meta-route-test.sql","pinned-review-projection-test.sql"):
    test = (source / part).read_text(encoding="utf-8")
    test = "\n".join(line for line in test.splitlines() if not line.startswith("\\ir ")) + "\n"
    (Path(os.environ["RUNNER_TEMP"])/("installed-"+part)).write_text(test,encoding="utf-8")
