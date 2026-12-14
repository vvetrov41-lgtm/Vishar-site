#!/usr/bin/env python3
"""Create inactive private delivery/enrollment migration in local CI."""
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
if not any(p.name.endswith("_muse_inbound_recovery_projection.sql") for p in before):
    raise SystemExit("Canonical prerequisites missing")
subprocess.run(["supabase","migration","new","--help"],cwd=root,check=True,stdout=subprocess.DEVNULL)
subprocess.run(["supabase","migration","new","muse_inbound_delivery_enrollment"],cwd=root,check=True)
created = set(migrations.glob("*.sql")) - before
if len(created) != 1:
    raise SystemExit("Expected exactly one generated migration")
target = created.pop()
if not re.fullmatch(r"\d{14}_muse_inbound_delivery_enrollment\.sql",target.name) or int(target.name.split("_")[0]) <= max(int(p.name.split("_")[0]) for p in before):
    raise SystemExit("Migration order invalid")
body = "-- Private delivery ledger and initial gap-fenced Gmail enrollment.\n-- No grants, account enrollment, classification dispatch or activation.\n"
for part in ("classification-delivery.sql","gmail-enrollment.sql"):
    body += "\n-- Source: specs/muse-inbound-postgres/" + part + "\n"
    body += (source / part).read_text(encoding="utf-8").rstrip() + "\n"
target.write_text(body,encoding="utf-8")
print("MUSE_DELIVERY_MIGRATION="+target.name)
print("MUSE_DELIVERY_SHA256="+hashlib.sha256(body.encode("utf-8")).hexdigest())
