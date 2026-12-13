#!/usr/bin/env python3
"""Deterministic, review-only package from an exact public Git commit. No network."""
import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import zipfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("commit", help="Exact full source commit SHA")
parser.add_argument("output", type=pathlib.Path, help="New ZIP file; never overwrites")
args = parser.parse_args()
if not re.fullmatch(r"[0-9a-f]{40}", args.commit):
    parser.error("full lowercase commit SHA required")
if args.output.exists():
    parser.error("output already exists")
root = "scripts/bridge-publisher/"
modules = [
    "authority-worker.mjs", "authority-writer.mjs", "authority-evidence.mjs",
    "publish-core.mjs", "observe-source.mjs", "github-evidence.mjs",
    "review-attestation.mjs", "authority-key.mjs",
]
def git(*a):
    return subprocess.check_output(["git", *a])
def source(name):
    return git("show", args.commit + ":" + root + name)
parts = {name: source(name) for name in modules}
# Check exact local imports. Refuse a graph that gains OS or CLI dependencies.
for name, content in parts.items():
    text = content.decode("utf-8")
    for dep in re.findall(r"\bfrom\s*['\"]([^'\"]+)['\"]", text):
        if dep.startswith("./") and dep[2:] not in modules:
            raise SystemExit(f"missing local dependency: {name}: {dep}")
        if dep.startswith("node:") and dep not in ("node:crypto", "node:buffer", "node:util"):
            raise SystemExit(f"unexpected runtime dependency: {name}: {dep}")
metadata = {
    "main_module": "authority-worker.mjs",
    "compatibility_date": "2026-12-01",
    "compatibility_flags": ["nodejs_compat"],
    "bindings": [
        {"type":"durable_object_namespace","name":"ARM_AUTHORITY","class_name":"ArmAuthority"},
        {"type":"r2_bucket","name":"ARM_ARCHIVE","bucket_name":"vishar-release-artifacts"},
        {"type":"plain_text","name":"ARM_ROUTE_ACTIVE","text":"false"},
        {"type":"plain_text","name":"ARM_KEY_BOOTSTRAP","text":"false"},
    ],
    "migrations":{"new_tag":"v1","new_sqlite_classes":["ArmAuthority"]},
    "logpush": False,
}
parts["metadata.json"] = (json.dumps(metadata, indent=2) + "\n").encode()
parts["owner-deployment-plan.json"] = source("authority-deployment-plan.json")
parts["OWNER-README.txt"] = ("""ARM Authority - disabled first-install review package
Source: """ + args.commit + """
NOT APPROVED FOR UPLOAD OR ACTIVATION.
Owner-controlled Cloudflare Authority account only. No broad agent access.
Before upload: independent exact package review and specific owner admission;
confirm Free plan, exact account, existing private R2 bucket, no existing
target Worker/DO or external service binding. Never overwrite an existing
Worker or retry an uncertain upload: reconcile provider state first.
Upload the eight ESM parts and metadata through the owner-controlled provider
path only. Both activation flags must be false; no evidence service, issuer
secret or caller is included. Immediately disable and read back workers.dev
and preview URLs (enabled:false, previews_enabled:false on the script
subdomain endpoint), no custom domains/routes/triggers, exact SQLite migration
and binding. Metadata alone does not set public URL reachability. No activation
or bootstrap until these controls are verified. Do not delete/recreate the DO
to recover a failed deployment; the journal and issuer identity would be lost.
Before key bootstrap, establish restricted owner-only internal invocation,
owner-side encrypted backup of the wrapping secret, and recovery/rotation
procedure. Key rotation is not implemented. A missing secret must stop the
route; restore the original via the owner-controlled recovery procedure,
not by deleting or reinitializing the DO. No agent sees the secret.
Independent signer/observer, protected producer, permit issuer, and explicit
Bridge first-registration/route admission remain separate missing gates.
No credentials or remote deployment script are in this package.
""").encode()
manifest = {
    "sourceCommit": args.commit,
    "sourceTree": git("rev-parse", args.commit+"^{tree}").decode().strip(),
    "status": "review_only_not_admitted",
    "files": {n: {"sha256":hashlib.sha256(b).hexdigest(),"bytes":len(b)}
              for n,b in sorted(parts.items())},
}
parts["MANIFEST.json"] = (json.dumps(manifest, indent=2)+"\n").encode()
with zipfile.ZipFile(args.output, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for name, data in sorted(parts.items()):
        item = zipfile.ZipInfo(name, (2026,12,13,0,0,0))
        item.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(item, data)
with zipfile.ZipFile(args.output) as z:
    assert z.testzip() is None and set(z.namelist()) == set(parts)
    for name, data in parts.items():
        assert z.read(name) == data
print(json.dumps({"package":str(args.output),"sha256":hashlib.sha256(args.output.read_bytes()).hexdigest(),
                  "bytes":args.output.stat().st_size,"files":len(parts),"source":args.commit},indent=2))
