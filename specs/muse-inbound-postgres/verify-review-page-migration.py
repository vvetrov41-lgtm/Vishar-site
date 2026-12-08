#!/usr/bin/env python3
"""Verify installed paging SQL, ACL/owner hashes and legacy manifest after local reset."""
import hashlib
import os
from pathlib import Path
import subprocess
if os.environ.get("MUSE_MIGRATION_LOCAL_CI") != "true" or os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("Disposable GitHub CI only")
source = Path(__file__).resolve().parent
root = source.parents[1]
target = root / "supabase" / "migrations" / "20261208002935_muse_inbound_review_page.sql"
body = "-- Additive, artist-scoped review paging; no activation or provider data.\n-- Source: specs/muse-inbound-postgres/review-page.sql\n" + (source / "review-page.sql").read_text(encoding="utf-8").rstrip() + "\n"
if target.read_bytes() != body.encode("utf-8") or hashlib.sha256(target.read_bytes()).hexdigest() != "80001575176ffdcd43ef93c8d076aa06bf3132c2d5720cc2fcb377852c05eb6b":
    raise SystemExit("Committed paging migration differs from validated CI bytes")
# The historical paging migration is immutable; the later decision migration
# replaces only the private three-argument definition, not the public wrapper.
decision_target = root / "supabase" / "migrations" / "20261208145448_muse_inbound_review_decision_page.sql"
decision_body = "-- Project durable shadow suggestions; no activation or provider data.\n-- Source: specs/muse-inbound-postgres/review-decision-page.sql\n" + (source / "review-decision-page.sql").read_text(encoding="utf-8").rstrip() + "\n"
if decision_target.read_bytes() != decision_body.encode("utf-8") or hashlib.sha256(decision_target.read_bytes()).hexdigest() != "2af90581facd02038d282b1f975e2d327b2c46a248e5411f5f9cc56fb5924230":
    raise SystemExit("Committed decision migration differs from validated CI bytes")
manifest = (root / "supabase" / "function-manifest.tsv").read_text(encoding="utf-8").splitlines()
result = subprocess.run(
    ["psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", "54322", "-U", "postgres", "-d", "postgres", "-f", str(root / "scripts" / "function-manifest.sql")],
    env={"PATH": os.environ["PATH"], "PGPASSWORD": "postgres"}, text=True, capture_output=True, check=True, timeout=60,
)
prefixes = ("public.get_muse_inbound_review_snapshot(", "crm_private.muse_inbound_review_snapshot(")
expected = sorted(row for row in manifest if row.startswith(prefixes))
actual = sorted(row for row in result.stdout.splitlines() if row.startswith(prefixes))
if len(expected) != 4 or expected != actual:
    raise SystemExit("Installed legacy or paging function manifest drift")
print("Verified both CLI-generated paging migrations and all four installed function hashes")
