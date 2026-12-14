#!/usr/bin/env python3
"""Generate the paging migration using pinned CLI; inspect manifest in a rollback-only local DB."""
import hashlib
import os
from pathlib import Path
import re
import subprocess

if os.environ.get("MUSE_MIGRATION_LOCAL_CI") != "true" or os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("Disposable GitHub CI only")
source = Path(__file__).resolve().parent
root = source.parents[1]
migrations = root / "supabase" / "migrations"
before = set(migrations.glob("*.sql"))
if not any(p.name.endswith("_muse_inbound_delivery_enrollment.sql") for p in before):
    raise SystemExit("Canonical prerequisites missing")
if any(p.name.endswith("_muse_inbound_review_page.sql") for p in before):
    raise SystemExit("Migration already exists; use installed verification")
subprocess.run(["supabase", "migration", "new", "--help"], cwd=root, check=True, stdout=subprocess.DEVNULL)
subprocess.run(["supabase", "migration", "new", "muse_inbound_review_page"], cwd=root, check=True)
created = set(migrations.glob("*.sql")) - before
if len(created) != 1:
    raise SystemExit("Expected exactly one generated migration")
target = created.pop()
try:
    if not re.fullmatch(r"\d{14}_muse_inbound_review_page\.sql", target.name) or int(target.name.split("_")[0]) <= max(int(p.name.split("_")[0]) for p in before):
        raise SystemExit("Migration order invalid")
    body = "-- Additive, artist-scoped review paging; no activation or provider data.\n-- Source: specs/muse-inbound-postgres/review-page.sql\n" + (source / "review-page.sql").read_text(encoding="utf-8").rstrip() + "\n"
    target.write_text(body, encoding="utf-8")
    manifest = (root / "scripts" / "function-manifest.sql").read_text(encoding="utf-8")
    result = subprocess.run(
        ["psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", "54322", "-U", "postgres", "-d", "postgres"],
        input="begin;\n" + body + "\n" + manifest + "\nrollback;\n",
        env={"PATH": os.environ["PATH"], "PGPASSWORD": "postgres"},
        text=True, capture_output=True, check=True, timeout=60,
    )
    rows = [line for line in result.stdout.splitlines() if re.fullmatch(r"(?:public\.get_|crm_private\.)muse_inbound_review_snapshot\(p_artist_id uuid, p_channel text, p_after text\)\t[0-9a-f]{64}", line)]
    if len(rows) != 2 or len(set(rows)) != 2:
        raise SystemExit("Missing exact paging manifest entries")
    print("MUSE_REVIEW_PAGE_MIGRATION=" + target.name)
    print("MUSE_REVIEW_PAGE_SHA256=" + hashlib.sha256(target.read_bytes()).hexdigest())
    for row in rows:
        print(row)
finally:
    target.unlink()
