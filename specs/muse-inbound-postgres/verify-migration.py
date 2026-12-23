#!/usr/bin/env python3
"""Verify the exact CLI-generated migration already validated in run 47714284235."""
import hashlib
import os
from pathlib import Path

if os.environ.get("MUSE_MIGRATION_LOCAL_CI") != "true":
    raise SystemExit("Local CI only")
source = Path(__file__).resolve().parent
root = source.parents[1]
target = root / "supabase" / "migrations" / "20261206230935_muse_inbound_queue.sql"
expected = "109ae5716e65330398f16f9f0cf43f2e7cb936dc4288a607f637d0f8f5d6f3fa"
parts = ("queue-candidate.sql", "meta-capture.sql", "gmail-lease-candidate.sql", "gmail-rpc-candidate.sql")
body = "-- Inbound triage storage and scoped backend RPCs.\n-- Empty, inactive until explicit enrollment and approved rollout.\n"
for part in parts:
    body += "\n-- Source: specs/muse-inbound-postgres/" + part + "\n"
    body += (source / part).read_text(encoding="utf-8").replace("muse_inbound_candidate", "muse_inbound").rstrip() + "\n"
if target.read_bytes() != body.encode("utf-8") or hashlib.sha256(target.read_bytes()).hexdigest() != expected:
    raise SystemExit("Committed migration differs from validated source or CI hash")
test = (source / "gmail-rpc-candidate-test.sql").read_text(encoding="utf-8")
test = "\n".join(line for line in test.splitlines() if not line.startswith("\\ir ")) + "\n"
(Path(os.environ["RUNNER_TEMP"]) / "muse-installed-rpc-test.sql").write_text(test.replace("muse_inbound_candidate", "muse_inbound"), encoding="utf-8")
print("MUSE_COMMITTED_MIGRATION=" + target.name)
print("MUSE_COMMITTED_SHA256=" + expected)
