#!/usr/bin/env python3
"""Generate a migration via the pinned Supabase CLI, in disposable CI only."""
import hashlib
import os
from pathlib import Path
import re
import subprocess

if os.environ.get("MUSE_MIGRATION_LOCAL_CI") != "true":
    raise SystemExit("Local CI only")
root = Path(__file__).resolve().parents[2]
source = Path(__file__).resolve().parent
migrations = root / "supabase" / "migrations"
before = set(migrations.glob("*.sql"))
if not before:
    raise SystemExit("Canonical migration history required")
subprocess.run(["supabase", "migration", "new", "--help"], cwd=root, check=True, stdout=subprocess.DEVNULL)
subprocess.run(["supabase", "migration", "new", "muse_inbound_queue"], cwd=root, check=True)
created = set(migrations.glob("*.sql")) - before
if len(created) != 1:
    raise SystemExit("Expected exactly one CLI-generated migration")
target = created.pop()
if not re.fullmatch(r"\d{14}_muse_inbound_queue\.sql", target.name):
    raise SystemExit("Unexpected generated filename")
if int(target.name.split("_", 1)[0]) <= max(int(p.name.split("_", 1)[0]) for p in before):
    raise SystemExit("Migration version must be newer than entire canonical history")

# Reuse the exact tested queue, discovery, lease and RPC implementations.
# This migration creates empty tables only. No accounts are enrolled and
# no Worker flag is changed. Never write credentials or customer content.
parts = ("queue-candidate.sql", "meta-capture.sql", "gmail-lease-candidate.sql", "gmail-rpc-candidate.sql")
body = "-- Inbound triage storage and scoped backend RPCs.\n-- Empty, inactive until explicit enrollment and approved rollout.\n"
for name in parts:
    body += "\n-- Source: specs/muse-inbound-postgres/" + name + "\n"
    body += (source / name).read_text(encoding="utf-8").replace("muse_inbound_candidate", "muse_inbound").rstrip() + "\n"
target.write_text(body, encoding="utf-8")
print("MUSE_GENERATED_MIGRATION=" + target.name)
print("MUSE_GENERATED_SHA256=" + hashlib.sha256(body.encode("utf-8")).hexdigest())

# Run the same RPC authorization regression against the installed migration,
# rather than silently recreating the candidate schema in the test.
test = (source / "gmail-rpc-candidate-test.sql").read_text(encoding="utf-8")
test = "\n".join(line for line in test.splitlines() if not line.startswith("\\ir ")) + "\n"
test = test.replace("muse_inbound_candidate", "muse_inbound")
out = Path(os.environ["RUNNER_TEMP"]) / "muse-installed-rpc-test.sql"
out.write_text(test, encoding="utf-8")
