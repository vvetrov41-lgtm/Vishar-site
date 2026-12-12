#!/usr/bin/env python3
"""Verify committed migration generated in successful run 47795732718."""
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
target = migrations / "20261207100306_muse_inbound_delivery_enrollment.sql"
body = "-- Private delivery ledger and initial gap-fenced Gmail enrollment.\n-- No grants, account enrollment, classification dispatch or activation.\n"
for part in ("classification-delivery.sql","gmail-enrollment.sql"):
    body += "\n-- Source: specs/muse-inbound-postgres/" + part + "\n"
    body += (source / part).read_text(encoding="utf-8").rstrip() + "\n"
if target.read_bytes() != body.encode("utf-8") or hashlib.sha256(target.read_bytes()).hexdigest() != "d602755154d7fb57c162912aac4f90768b2dadf9d9fda025fb32646d4df8b311":
    raise SystemExit("Committed migration differs from validated CI bytes")
print("MUSE_DELIVERY_MIGRATION="+target.name)
print("MUSE_DELIVERY_SHA256="+hashlib.sha256(body.encode("utf-8")).hexdigest())
