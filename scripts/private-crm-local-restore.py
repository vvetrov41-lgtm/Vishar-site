#!/usr/bin/env python3
"""One owner Mac encrypted-volume restore of the actual logical backup.
No external service, exposed ports, production password, or raw restore logs.
"""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import re
import secrets
import shutil
import stat
import subprocess
import sys
import time
import zipfile
import base64
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROJECT = "vfjexhfdbrjmuxfdvbdx"
IMAGE = "supabase/postgres@sha256:9c09909e66c4da304b3fa280216670408ed76c7587d6c3887e3ed016cd5993da"
# This pinned Supabase image is Nix-based, not Debian's PGDG package layout.
PGBIN = "/nix/var/nix/profiles/default/bin/"
PG_TOOLS = ("initdb", "pg_restore", "psql", "pg_isready", "postgres")
# Exact pinned image's postgres UID/GID and bounded memory-only runtime.
# No Docker disk/host bind receives restored plaintext; cgroup swap is disabled.
RESTORE_MEMORY = 2 * 1024**3
RESTORE_TMPFS = {
    "/tmp": "rw,nosuid,nodev,size=64m",
    "/run": "rw,nosuid,nodev,size=16m",
    "/var/lib/postgresql/data": "rw,nosuid,nodev,noexec,size=1g,mode=0700,uid=100,gid=101",
    "/etc/postgresql-custom": "rw,nosuid,nodev,noexec,size=1m,mode=0700,uid=100,gid=101",
}
RESTORE_PHASE = "preflight"
SCRIPTS = {
    "backup_script_sha256": "scripts/private-crm-encrypted-backup.py",
    "restore_script_sha256": "scripts/private-crm-local-restore.py",
    "integrity_script_sha256": "scripts/private-crm-backup-integrity.sql",
    "platform_script_sha256": "scripts/private-crm-backup-platform.sql",
    "manifest_script_sha256": "scripts/function-manifest.sql",
}
ENTRIES = {"database.dump", "roles.sql", "function-manifest.tsv", "integrity.tsv", "platform.tsv"}
NAMESPACE = "vishar-crm-backup-v1"
OWNER_DIR = pathlib.Path.home() / "Library/Application Support/VisharCRM/EncryptedBackup"
AGE_HASH = "07af3c9eb6db71ff3a59ab89a08fa7af08bd80bbf4d8295b1c5fe0a61de2dc81"
KEYGEN_HASH = "950cb06b5860ead929d6723d71e9aa126ff6a70f49ed3c7084a1e416dd78f152"
DOCKER = pathlib.Path("/Applications/Docker.app/Contents/Resources/bin/docker")
DOCKER_HASH = "c64e792d83a9c36be40ca8fc03a6f9507359fb17ca366e327558ccc001ae9870"
SOCKET = pathlib.Path.home() / ".docker/run/docker.sock"
DOCKER_ENV = {"HOME": str(pathlib.Path.home()), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C"}

def need(ok, why):
    if not ok:
        raise RuntimeError(why)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def hash_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()

VPS_REF = "refs/heads/release/private-crm-rc1636-backend-auth-image-backup"
VPS_WORKFLOW = ".github/workflows/deploy-private-production-database.yml"
VPS_SCRIPTS = {"runner_script_sha256":"scripts/private-crm-ci-encrypted-backup.py",
               "receiver_script_sha256":"scripts/private-crm-vps-backup-receiver.py"}
VPS_SIDE_KEYS = {"version","transfer_nonce","encrypted_sha256","encrypted_bytes","received_at",
                 "receiver_script_sha256","upload_key_fingerprint_sha256","vps_host_key_sha256"}
VPS_PROOF_KEYS = ("transfer_nonce","backup_workflow_run_id","receiver_receipt_sha256","runner_receipt_sha256",
                  "receiver_script_sha256","runner_script_sha256")

# The prior ledger each stage may restore. A stage is named by the operator and
# by the signed receipt; both must agree, so no earlier proof is reused.
STAGES = {
    "clef_context": (488, "20261228230000", "b9bca673d032781670f7a0e6685d6c12a46b7eb5e1c92dbb170bdaeedd83bcfa"),
    "photo_scope_custody": (489, "20261228240000", "a1530ce4da6a91320d71290583ad819d1cec9fc0f32d248c2c4436e4bc85b0ec"),
    "reel_manual_observation": (506, "20270101234238", "008fc0fe0fbf5ca1a8a5e1f577a639b5d5a849b202206de2bf3c0acd35accc63"),
}
HISTORIC = (487, "20261228220000", "73e47c5c20c96cdb3465606806de80ac7b4bbd93c65d7b4d4bd3a86905d6aa0b")
CLEF_CONTEXT_SQL = "5e4ed6fafdb5ace3744e0fdc5a7a6340f02752c6a8c809cda22cf5094e53266d"
CLEF_CONTEXT_PRIOR_MANIFEST = "b35c7e69a1f13cfe6e4ddf0b3ece45d83cbbd9fff692fa46a3039e7ce3a443f2"
CLEF_CONTEXT_MANIFEST = "dffe25968f07206b78fbbca08b9dc0c924a55d96db0e281784ba237dc36d1ece"
# The integrity query writes a literal backslash-t between table and count.
CLEF_CONTEXT_NEW_TABLES = {r"crm_private.communication_account_evidence\t0", r"crm_private.communication_send_accounts\t0"}

def receipt_matches_stage(receipt, stage):
    if receipt.get("stage") != stage or (stage is None and "stage" in receipt):
        return False
    return (receipt["ledger_count"], receipt["ledger_head"], receipt["ledger_sha256"]) == (STAGES[stage] if stage else HISTORIC)

def rehearse_clef_context(migration, query, apply_as_owner, state_sql, manifest_sql, integrity_sql):
    """Apply the one migration to the disposable copy: additive, OFF, no data change."""
    need(sha(migration) == CLEF_CONTEXT_SQL, "Unexpected Clef context migration bytes")
    need(sha(query(manifest_sql)) == CLEF_CONTEXT_PRIOR_MANIFEST, "Unexpected prior function manifest")
    before_rows = query(integrity_sql).decode().splitlines()
    before = json.loads(query(state_sql))
    apply_as_owner(migration)
    after = json.loads(query(state_sql))
    after_rows = query(integrity_sql).decode().splitlines()
    need(set(after_rows) - set(before_rows) == CLEF_CONTEXT_NEW_TABLES and set(before_rows) <= set(after_rows),
         "Prior data counts changed or unexpected new table")
    expected = {"tables": 2, "rls": 2, "table_owners": 2, "table_grants": 0, "table_policies": 0,
                "private_functions": 5, "private_grants": 0, "wrappers": 3, "service_only_wrappers": 3,
                "triggers": 2, "owner_members": 0, "pilot_off": True}
    need(all(after[k] == v for k, v in expected.items()) and before["tables"] == before["wrappers"] == 0,
         "New private objects, ACL or OFF state differ")
    need(all(after[k] == before[k] for k in ("reservations", "controls_sha256")), "An admission or switch changed")
    need(sha(query(manifest_sql)) == CLEF_CONTEXT_MANIFEST, "Post-migration function manifest differs")

PHOTO_SCOPE_CUSTODY_SQL = "05fc42710f8c281f2cc6029c473d7bb8efaea6c43119546b86c433ab7740db9b"
PHOTO_SCOPE_CUSTODY_PRIOR_MANIFEST = "dffe25968f07206b78fbbca08b9dc0c924a55d96db0e281784ba237dc36d1ece"
PHOTO_SCOPE_CUSTODY_MANIFEST = "74f3032393da9f317dd2b56d16055f6aef092feb124f195b48b89fbc567d9efc"
PHOTO_SCOPE_CUSTODY_NEW_TABLES = {r"crm_private.mcp_image_preview_switch_receipt\t0"}

def rehearse_photo_scope_custody(migration, query, apply_as_owner, state_sql, manifest_sql, integrity_sql):
    """Apply exact custody-only migration to disposable copy; no active photo gate or client mutation."""
    need(sha(migration) == PHOTO_SCOPE_CUSTODY_SQL, "Unexpected photo scope custody migration bytes")
    need(sha(query(manifest_sql)) == PHOTO_SCOPE_CUSTODY_PRIOR_MANIFEST, "Unexpected prior function manifest")
    before_rows = query(integrity_sql).decode().splitlines()
    before = json.loads(query(state_sql))
    old = {"tables": 0, "rls": 0, "table_owners": 0, "table_grants": 0, "table_policies": 0,
           "private_functions": 0, "private_grants": 0, "wrappers": 0, "service_only_wrappers": 0,
           "triggers": 0, "all_triggers": 0, "owner_members": 0, "pilot_off": True,
           "reservations": 6, "photo_closed": True, "photo_permits": 0, "photo_events": 0}
    need(all(before[k] == v for k,v in old.items()), "Photo scope custody prior schema or CLOSED state differs")
    apply_as_owner(migration)
    after = json.loads(query(state_sql)); after_rows = query(integrity_sql).decode().splitlines()
    need(set(after_rows) - set(before_rows) == PHOTO_SCOPE_CUSTODY_NEW_TABLES and set(before_rows) <= set(after_rows),
         "Prior data counts changed or unexpected receipt table")
    expected = {**old, "tables": 1, "rls": 1, "table_owners": 1, "private_functions": 5,
                "wrappers": 4, "service_only_wrappers": 4, "triggers": 2, "all_triggers": 2}
    need(all(after[k] == v for k,v in expected.items()), "Private receipt schema, ACL or CLOSED state differs")
    need(after["controls_sha256"] == before["controls_sha256"], "An admission or switch changed")
    need(query(b"select count(*) from crm_private.mcp_image_preview_switch_receipt").strip() == b"0",
         "Receipt table is not empty")
    need(sha(query(manifest_sql)) == PHOTO_SCOPE_CUSTODY_MANIFEST, "Post-migration function manifest differs")

REEL_MANUAL_SQL = "c9ef008f3cfbd29c76f75e535e3e92802c7ffc7dfc2ae62a30c893141e6e5a2e"
REEL_MANUAL_PRIOR_MANIFEST = "158f9f937e96f9a0da54a1347e6fb80a53aca4b2bf4bd51f005a46d41e4ab247"
REEL_MANUAL_MANIFEST = "d255bd000c046f988e1cc9930be597f99127ece954c2259f41c360a02c9e2fe0"
REEL_MANUAL_STATE = b"""SELECT (SELECT count(*) FROM crm_private.reel_insight_posts) || '|' ||
  (SELECT count(*) FROM crm_private.reel_insight_readings) || '|' ||
  (SELECT count(*) FROM pg_attribute WHERE attrelid='crm_private.reel_insight_posts'::regclass
   AND attname='source_kind' AND NOT attisdropped);"""

def rehearse_reel_manual_observation(migration, query, apply_as_owner, manifest_sql, integrity_sql):
    """Only the isolated owner restore: exact dormant 507, no enrolled Reel or reading."""
    need(sha(migration) == REEL_MANUAL_SQL, "Unexpected Reel manual observation migration bytes")
    need(sha(query(manifest_sql)) == REEL_MANUAL_PRIOR_MANIFEST, "Unexpected prior function manifest")
    need(query(REEL_MANUAL_STATE).strip() == b"0|0|0", "Prior Reel registry/readings or schema changed")
    before_rows = query(integrity_sql)
    apply_as_owner(migration)
    need(query(REEL_MANUAL_STATE).strip() == b"0|0|1", "Dormant Reel schema or empty registry differs")
    need(query(integrity_sql) == before_rows, "Prior data counts changed")
    # Full function manifest includes bodies, owner and ACL; no new grant drift.
    need(sha(query(manifest_sql)) == REEL_MANUAL_MANIFEST, "Post-migration function manifest differs")

def read_canonical(path):
    need(path.is_file() and not path.is_symlink() and path.stat().st_uid==os.getuid()
         and stat.S_IMODE(path.stat().st_mode)==0o600 and path.stat().st_size<=65536,"Unsafe receipt metadata")
    raw=path.read_bytes(); value=json.loads(raw); need(canonical(value)==raw,"Noncanonical receipt metadata")
    return value

def combine_vps_receipts(inside,side):
    need(set(side)==VPS_SIDE_KEYS and side["version"]==1,"Unexpected receiver receipt")
    for k in ("transfer_nonce","receiver_script_sha256","upload_key_fingerprint_sha256","vps_host_key_sha256"):
        need(inside[k]==side[k],"Transfer receipt mismatch")
    return {**inside,**{k:side[k] for k in ("encrypted_sha256","encrypted_bytes","received_at")},
            "receiver_receipt_sha256":sha(canonical(side)),"runner_receipt_sha256":sha(canonical(inside))}

def verify_vps_workflow(run_id,source):
    need(re.fullmatch(r"[1-9][0-9]{1,19}",run_id),"Invalid workflow run")
    base="https://api.github.com/repos/vvetrov41-lgtm/Vishar-site/actions/runs/"+run_id
    def get(suffix):
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self,*args,**kwargs): return None
        request=urllib.request.Request(base+suffix,headers={"Accept":"application/vnd.github+json","User-Agent":"Vishar-CRM-backup-verifier"})
        with urllib.request.build_opener(NoRedirect()).open(request,timeout=15) as response:
            need(response.status==200,"Workflow readback failed"); raw=response.read(1024*1024+1); need(len(raw)<=1024*1024,"Workflow metadata too large")
        return json.loads(raw)
    run=get(""); need(str(run["id"])==run_id and run["head_sha"]==source and run["head_branch"]==VPS_REF.removeprefix("refs/heads/")
        and run["path"]==VPS_WORKFLOW and run["event"]=="workflow_dispatch" and run["run_attempt"]==1
        and run["status"]=="completed" and run["conclusion"]=="success"
        and run["actor"]["login"]=="vvetrov41-lgtm" and run["triggering_actor"]["login"]=="vvetrov41-lgtm","Unverified protected backup run")
    jobs=get("/attempts/1/jobs?per_page=100"); need(jobs["total_count"]==len(jobs["jobs"])==2,"Unexpected backup job count")
    backup=[j for j in jobs["jobs"] if j["name"]=="Private CRM encrypted backup transfer"]
    mutation=[j for j in jobs["jobs"] if j["name"]=="Private CRM production database gate"]
    need(len(backup)==len(mutation)==1 and backup[0]["conclusion"]=="success" and mutation[0]["conclusion"]=="skipped","Backup/mutation separation not proven")
    steps=[x for x in backup[0]["steps"] if x["name"]=="Create and transfer encrypted backup"]
    need(len(steps)==1 and steps[0]["conclusion"]=="success","Transfer step not proven")
    need(get("/artifacts")["total_count"]==0,"Public backup artifact forbidden")

def verify_vps_expected(expected,side,directory,source):
    keys={"version","transfer_nonce","source_sha","backup_workflow_run_id","upload_key_fingerprint_sha256","vps_host_key_sha256","vps_deleted"}
    need(set(expected)==keys and expected["version"]==1 and expected["vps_deleted"] is True,"Private destination cleanup not confirmed")
    need(expected["source_sha"]==source and expected["transfer_nonce"]==directory.name==side["transfer_nonce"],"Wrong transfer selection")
    for k in ("upload_key_fingerprint_sha256","vps_host_key_sha256"):
        need(re.fullmatch(r"[a-f0-9]{64}",expected[k]) and expected[k]==side[k],"Wrong transport key selection")
    # Existing strict owner VPS host pin, no network or credential read here.
    known=pathlib.Path.home()/".ssh/vishar-commander-hermes-ro/known_hosts"
    pins=[]
    for line in known.read_text().splitlines():
        fields=line.split()
        if len(fields)>=3 and fields[1]=="ssh-ed25519": pins.append(sha(base64.b64decode(fields[2],validate=True)))
    need(expected["vps_host_key_sha256"] in pins,"Owner VPS host pin not confirmed")
    verify_vps_workflow(expected["backup_workflow_run_id"],source)

def docker_cmd(command):
    return [str(DOCKER), "--host", "unix://" + str(SOCKET), *command]

def run(command, **kwargs):
    if command[0] == "docker":
        return subprocess.run(docker_cmd(command[1:]), env=DOCKER_ENV, check=True, stderr=subprocess.DEVNULL, **kwargs)
    return subprocess.run(command, check=True, stderr=subprocess.DEVNULL, **kwargs)

def docker_status(command):
    return subprocess.run(docker_cmd(command), env=DOCKER_ENV, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL).returncode

def verify_local_docker():
    need(DOCKER.is_file() and DOCKER.resolve() == DOCKER and hash_file(DOCKER) == DOCKER_HASH,
         "Unexpected Docker executable")
    need(SOCKET.exists() and not SOCKET.is_symlink() and stat.S_ISSOCK(SOCKET.stat().st_mode)
         and SOCKET.stat().st_uid == os.getuid(), "Local Docker Unix socket not confirmed")
    context = subprocess.check_output([str(DOCKER), "context", "inspect", "desktop-linux", "--format",
                "{{.Endpoints.docker.Host}}"], env=DOCKER_ENV, stderr=subprocess.DEVNULL, text=True).strip()
    need(context == "unix://" + str(SOCKET), "Desktop context endpoint mismatch")
    server = run(["docker","info","--format","{{.Name}}|{{.OperatingSystem}}"], stdout=subprocess.PIPE).stdout.decode().strip()
    need(server == "docker-desktop|Docker Desktop", "Expected local Docker Desktop")


def pg17_version(tool, value):
    return bool(tool in PG_TOOLS and re.fullmatch(re.escape(tool) + r" \(PostgreSQL\) 17\.[0-9]+[A-Za-z0-9. +:~()_-]{0,100}", value))


def verify_image_toolchain():
    # Single no-data, network-isolated actual pinned-image check before any
    # encrypted volume is created or archive is opened. No unpinned fallback.
    output = run(["docker", "run", "--rm", "--pull=never", "--network", "none", "--log-driver", "none",
         "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=64m",
         "--entrypoint", "/bin/sh", IMAGE, "-ec",
         'test "$(id -u postgres)" = 100; test "$(id -g postgres)" = 101; for tool in initdb pg_restore psql pg_isready postgres; do '
         'test -x "$1$tool"; "$1$tool" --version; done', "toolchain", PGBIN],
        stdout=subprocess.PIPE).stdout.decode().splitlines()
    need(len(output) == len(PG_TOOLS) and all(pg17_version(tool, value) for tool, value in zip(PG_TOOLS, output)),
         "Expected exact pinned PG17 toolchain")


def memory_only_config(info):
    host = info["HostConfig"]
    return (host["Memory"] == host["MemorySwap"] == RESTORE_MEMORY
            and host["Tmpfs"] == RESTORE_TMPFS and not host.get("Binds")
            and not host.get("Mounts")
            and all(m["Type"] == "tmpfs" and m["Destination"] in RESTORE_TMPFS for m in info["Mounts"]))


def verify_memory_runtime(tag):
    # Validate the running Linux kernel, not only requested Docker flags,
    # before streaming any real SQL or archive bytes into the container.
    command = ('cat /sys/fs/cgroup/memory.swap.max; '
               + '; '.join("awk '$2==\"" + path + "\" {print $3}' /proc/mounts" for path in RESTORE_TMPFS)
               + '; test -s /etc/postgresql-custom/pgsodium_root.key')
    actual = run(["docker", "exec", tag, "/bin/sh", "-ec", command], stdout=subprocess.PIPE).stdout.decode().splitlines()
    need(actual == ["0"] + ["tmpfs"] * len(RESTORE_TMPFS), "Memory-only restore runtime not confirmed")



def restore_database_owner(tag, platform, query):
    # The signed encrypted platform metadata proves production DB ownership,
    # which is not part of a normal pg_restore into an existing DB. Do not
    # compensate by granting postgres CREATE or altering any public schema ACL.
    def exact_row(name):
        prefix = name + "\t"
        rows = [line[len(prefix):] for line in platform.splitlines() if line.startswith(prefix)]
        need(len(rows) == 1, "Missing or duplicated owner metadata")
        try:
            return json.loads(rows[0])
        except (ValueError, TypeError):
            raise RuntimeError("Invalid owner metadata")
    need(exact_row("database_owner") == ["postgres", "postgres"], "Unexpected production database owner")
    public = exact_row("public_schema_owner_acl")
    need(isinstance(public,list) and len(public)==4 and public[:2]==["public","pg_database_owner"]
         and type(public[2]) is bool and isinstance(public[3],list) and len(public[3])>0
         and all(isinstance(entry,list) and len(entry)==4 and all(isinstance(x,str) for x in entry[:3])
                 and type(entry[3]) is bool for entry in public[3]), "Unexpected production public schema owner or ACL metadata")
    # This function is called only on the checked network-none disposable
    # restore. Recheck actual RAM-only isolation before the local owner repair.
    verify_memory_runtime(tag)
    owner_sql = b"""SELECT current_database() || '|' || pg_get_userbyid(d.datdba) || '|' ||
      pg_get_userbyid(n.nspowner) FROM pg_database d CROSS JOIN pg_namespace n
      WHERE d.datname=current_database() AND n.nspname='public';"""
    need(query(owner_sql).strip() == b"postgres|supabase_admin|pg_database_owner",
         "Unexpected isolated bootstrap database or public schema owner")
    query(b"ALTER DATABASE postgres OWNER TO postgres;")
    verification = b"""SELECT current_database() || '|' || pg_get_userbyid(d.datdba) || '|' ||
      pg_get_userbyid(n.nspowner) || '|' || has_schema_privilege('postgres','public','CREATE')::text
      FROM pg_database d CROSS JOIN pg_namespace n
      WHERE d.datname=current_database() AND n.nspname='public';"""
    need(query(verification).strip() == b"postgres|postgres|pg_database_owner|true",
         "Isolated database owner or inherited public CREATE not restored")
    # Exact full platform metadata (including owner and ACL) is subsequently
    # hashed against the encrypted production snapshot before any rehearsal.

def main():
    global RESTORE_PHASE
    parser = argparse.ArgumentParser()
    parser.add_argument("--vps-transfer", action="store_true")
    parser.add_argument("--stage", choices=sorted(STAGES))
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--run-directory", required=True, type=pathlib.Path)
    parser.add_argument("--age-binary", required=True, type=pathlib.Path)
    parser.add_argument("--age-identity", required=True, type=pathlib.Path)
    parser.add_argument("--signing-key", required=True, type=pathlib.Path)
    args = parser.parse_args()
    need(sys.platform == "darwin" and re.fullmatch(r"[a-f0-9]{40}", args.source_sha), "Owner Mac and exact SHA required")
    need(args.stage is None or args.vps_transfer, "A named stage needs the protected VPS backup")
    need(subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip() == args.source_sha, "Source mismatch")
    need(not subprocess.check_output(["git", "-C", str(ROOT), "status", "--porcelain"], text=True).strip(), "Dirty source")
    need(OWNER_DIR.is_dir() and OWNER_DIR.resolve() == OWNER_DIR and stat.S_IMODE(OWNER_DIR.stat().st_mode) == 0o700
         and OWNER_DIR.stat().st_uid == os.getuid(), "Unsafe owner directory")
    need(args.age_binary == OWNER_DIR / "age/age"
         and args.age_identity == OWNER_DIR / "backup-age-classic-identity.txt"
         and args.signing_key == OWNER_DIR / "restore-signing-key", "Expected fixed owner-local paths")
    for binary, digest in ((args.age_binary, AGE_HASH), (args.age_binary.with_name("age-keygen"), KEYGEN_HASH)):
        need(binary.is_file() and not binary.is_symlink() and binary.resolve() == binary and hash_file(binary) == digest,
             "Unreviewed age binary")
    for key in (args.age_identity, args.signing_key):
        need(key.is_file() and not key.is_symlink() and key.resolve() == key and stat.S_IMODE(key.stat().st_mode) == 0o600 and key.stat().st_uid == os.getuid(), "Unsafe key")
    directory = args.run_directory.resolve(strict=True)
    need(args.run_directory == directory and directory.parent == OWNER_DIR / "backups"
         and directory.parent.resolve() == directory.parent and not args.run_directory.is_symlink()
         and stat.S_IMODE(directory.parent.stat().st_mode) == 0o700 and directory.parent.stat().st_uid == os.getuid()
         and stat.S_IMODE(directory.stat().st_mode) == 0o700
         and directory.stat().st_uid == os.getuid(), "Unsafe run directory")
    receipt_file = directory / "backup-receipt.json"
    signature = directory / "backup-receipt.json.sig"
    ciphertext = directory / "database.zip.age"
    proof_file = directory / "restore-proof.json"
    need(ciphertext.is_file() and not ciphertext.is_symlink() and ciphertext.stat().st_uid==os.getuid()
         and stat.S_IMODE(ciphertext.stat().st_mode)==0o600,"Missing exact ciphertext")
    need(re.fullmatch(r"[a-f0-9]{32}",directory.name) and not proof_file.exists(),"Invalid or completed restore")
    os.umask(0o077)
    recipient = subprocess.check_output([str(args.age_binary.with_name("age-keygen")), "-y", str(args.age_identity)], text=True).strip()
    def verify_receipt(receipt):
        need(receipt["version"]==1 and receipt["project_ref"]==PROJECT and receipt["source_sha"]==args.source_sha
             and receipt["local_run_id"]==directory.name and receipt_matches_stage(receipt,args.stage),"Unexpected backup identity")
        created=datetime.datetime.fromisoformat(receipt["created_at"].replace("Z","+00:00")); now=datetime.datetime.now(datetime.timezone.utc)
        need(datetime.timedelta(0)<=now-created<=datetime.timedelta(hours=36),"Expired backup")
        paths={**SCRIPTS,**VPS_SCRIPTS} if args.vps_transfer else SCRIPTS
        need(all(receipt[k]==hash_file(ROOT/path) for k,path in paths.items()),"Backup source differs")
        need(ciphertext.stat().st_size==receipt["encrypted_bytes"] and hash_file(ciphertext)==receipt["encrypted_sha256"],"Ciphertext mismatch")
        need(sha(recipient.encode())==receipt["recipient_sha256"],"Wrong owner age identity")
    if args.vps_transfer:
        need(not receipt_file.exists() and not signature.exists(),"VPS receipt already signed")
        side=read_canonical(directory/"receiver-receipt.json"); expected=read_canonical(directory/"transport-expected.json")
        need(set(side)==VPS_SIDE_KEYS and side["version"]==1 and 1024<side["encrypted_bytes"]<=2*1024**3,"Unexpected receiver receipt")
        need(side["encrypted_bytes"]==ciphertext.stat().st_size and side["encrypted_sha256"]==hash_file(ciphertext),"Receiver ciphertext mismatch")
        verify_vps_expected(expected,side,directory,args.source_sha)
    else:
        for path in (receipt_file,signature): need(path.is_file() and not path.is_symlink(),"Missing exact backup file")
        receipt_bytes=receipt_file.read_bytes(); receipt=json.loads(receipt_bytes)
        need(canonical(receipt)==receipt_bytes and receipt["backup_kind"]=="supabase-postgresql-logical-local-v1","Unexpected local backup receipt")
        verify_receipt(receipt)
        signer_file=directory/"restore-allowed-signers"
        public=subprocess.check_output(["/usr/bin/ssh-keygen","-y","-f",str(args.signing_key)],text=True).strip().split()
        need(len(public)>=2 and public[0]=="ssh-ed25519","Expected owner signing key")
        signer_file.write_text("vishar-crm-owner "+" ".join(public[:2])+"\n")
        try:
            run(["/usr/bin/ssh-keygen","-Y","verify","-f",str(signer_file),"-I","vishar-crm-owner","-n",NAMESPACE,"-s",str(signature)],input=receipt_bytes,stdout=subprocess.DEVNULL)
        finally: signer_file.unlink(missing_ok=True)

    # Do not start Docker Desktop automatically; the owner/operator prepares its
    # local runtime and pinned image. Only a single disposable DB container.
    verify_local_docker()
    run(["docker", "image", "inspect", IMAGE], stdout=subprocess.DEVNULL)
    RESTORE_PHASE = "image_toolchain"
    verify_image_toolchain()
    tag = "vishar-crm-restore-" + directory.name
    image_file = directory / (tag + ".sparsebundle")
    mount = directory / "restore-volume"
    need(not image_file.exists() and not mount.exists(), "Existing restore residue; do not repeat")
    RESTORE_PHASE = "encrypted_volume"
    mount.mkdir(mode=0o700)
    passphrase = (secrets.token_urlsafe(48) + "\n").encode()
    mounted = False
    container = False
    try:
        run(["hdiutil", "create", "-size", "8g", "-type", "SPARSEBUNDLE", "-fs", "APFS",
             "-volname", tag, "-encryption", "AES-256", "-stdinpass", str(image_file)],
            input=passphrase, stdout=subprocess.DEVNULL)
        encrypted = run(["hdiutil", "isencrypted", str(image_file)], stdout=subprocess.PIPE).stdout
        need(b"YES" in encrypted.upper() or b"TRUE" in encrypted.upper(), "Encrypted volume not confirmed")
        run(["hdiutil", "attach", "-stdinpass", "-nobrowse", "-mountpoint", str(mount), str(image_file)],
            input=passphrase, stdout=subprocess.DEVNULL)
        mounted = True
        del passphrase
        need(os.path.ismount(mount), "Encrypted volume mount not verified")
        # All transient plaintext exists only inside this encrypted APFS image.
        RESTORE_PHASE = "archive"
        zip_path = mount / "data.zip"
        with zip_path.open("xb") as decrypted:
            run([str(args.age_binary), "-d", "-i", str(args.age_identity), str(ciphertext)],
                stdout=decrypted)
        with zipfile.ZipFile(zip_path) as z:
            entries=ENTRIES|{"runner-receipt.json"} if args.vps_transfer else ENTRIES
            need(len(z.namelist())==len(entries) and set(z.namelist())==entries,"Unexpected encrypted archive members")
            for name in sorted(entries):
                with z.open(name) as src, (mount / name).open("xb") as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
        zip_path.unlink()
        RESTORE_PHASE = "receipt"
        if args.vps_transfer:
            inside=read_canonical(mount/"runner-receipt.json")
            need(inside["backup_kind"]=="supabase-postgresql-logical-vps-v1" and inside["backup_workflow_run_id"]==expected["backup_workflow_run_id"]
                 and inside["backup_workflow_run_attempt"]==1 and inside["backup_workflow_ref"]==VPS_REF and inside["backup_workflow_path"]==VPS_WORKFLOW
                 and inside["backup_workflow_head_sha"]==args.source_sha,"Unexpected runner identity")
            receipt=combine_vps_receipts(inside,side); receipt_bytes=canonical(receipt); verify_receipt(receipt)
        for file, key in (("function-manifest.tsv","schema_manifest_sha256"),
                          ("integrity.tsv","aggregate_sha256"),("platform.tsv","platform_sha256")):
            need(hash_file(mount / file) == receipt[key], "Archive metadata mismatch")
        RESTORE_PHASE = "platform"
        platform = (mount / "platform.tsv").read_text()
        # Actual production metadata was reviewed before this run. No cron or
        # pg_net extension is installed; refuse any new extension unexpectedly.
        extensions = {line.split("\t")[1] for line in platform.splitlines() if line.startswith("extension\t")}
        need(extensions == {"citext","pg_stat_statements","pgcrypto","plpgsql","supabase_vault","uuid-ossp"},
             "Unexpected extension inventory; no restore")
        need(any(line.startswith("role\tsupabase_admin\t") for line in platform.splitlines()), "Unexpected bootstrap role")
        # Bootstrap the exact existing supabase_admin role, then restore every
        # other source role and all attributes/memberships; no ignored errors.
        RESTORE_PHASE = "bootstrap_roles"
        roles_path = mount / "roles.sql"
        roles = roles_path.read_text()
        roles, removed = re.subn(r'^CREATE ROLE (?:"supabase_admin"|supabase_admin);\s*$', "", roles, flags=re.MULTILINE)
        need(removed == 1, "Unexpected bootstrap-role statement")
        roles_path.write_text(roles)
        # The host encrypted APFS mount remains the private archive workspace.
        # Docker Desktop cannot share nested APFS mounts reliably; PGDATA and
        # the Vault bootstrap key are instead exclusively bounded RAM tmpfs.
        RESTORE_PHASE = "container_start"
        memory_mounts = [part for path, options in RESTORE_TMPFS.items() for part in ("--tmpfs", path + ":" + options)]
        run(["docker", "run", "--rm", "-d", "--pull=never", "--name", tag, "--network", "none",
             "--log-driver", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true",
             *memory_mounts, "--memory", "2g", "--memory-swap", "2g", "--cpus", "2",
             "--label", "io.vishar.crm.restore-only=" + receipt["local_run_id"],
             "--user", "postgres",
             "--entrypoint", "/bin/sh", IMAGE, "-ec",
             f"export PATH={PGBIN}:$PATH; "
             f"{PGBIN}initdb --pgdata=/var/lib/postgresql/data --username=supabase_admin --auth=trust --no-locale --encoding=UTF8 >/dev/null; "
             f"exec {PGBIN}postgres -D /var/lib/postgresql/data -c listen_addresses='' -c unix_socket_directories=/tmp "
             "-c shared_preload_libraries=pg_stat_statements,supabase_vault -c logging_collector=off"],
            stdout=subprocess.DEVNULL)
        container = True
        RESTORE_PHASE = "container_isolation"
        info = json.loads(run(["docker", "inspect", tag], stdout=subprocess.PIPE).stdout)[0]
        need(info["HostConfig"]["NetworkMode"] == "none" and not info["HostConfig"]["PortBindings"]
             and info["Config"]["Image"] == IMAGE
             and info["Config"]["Labels"]["io.vishar.crm.restore-only"] == receipt["local_run_id"]
             and info["HostConfig"]["LogConfig"]["Type"] == "none"
             and info["HostConfig"]["ReadonlyRootfs"] is True
             and memory_only_config(info),
             "Restore runtime isolation not proven")
        RESTORE_PHASE = "database_readiness"
        pgbin = PGBIN
        psql = ["docker","exec","-i",tag,pgbin+"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-h","/tmp","-U","supabase_admin","-d","postgres"]
        for attempt in range(30):
            if docker_status(["exec",tag,pgbin+"pg_isready","-h","/tmp","-U","supabase_admin","-d","postgres"]) == 0:
                break
            time.sleep(2)
        else:
            raise RuntimeError("Isolated PG17 did not start")
        RESTORE_PHASE = "memory_isolation"
        verify_memory_runtime(tag)
        RESTORE_PHASE = "roles_restore"
        with roles_path.open("rb") as role_input:
            run(psql + ["--single-transaction"], stdin=role_input, stdout=subprocess.DEVNULL)
        restore = ["docker","exec","-i",tag,pgbin+"pg_restore"]
        version = run(restore+["--version"], stdout=subprocess.PIPE).stdout.decode().strip()
        need(pg17_version("pg_restore", version), "Expected PG17 restore")
        RESTORE_PHASE = "database_restore"
        with (mount / "database.dump").open("rb") as original:
            run(restore+["--exit-on-error","--single-transaction","-h","/tmp","-U","supabase_admin","-d","postgres"],
                stdin=original, stdout=subprocess.DEVNULL)
        def query(sql):
            return run(psql, input=sql, stdout=subprocess.PIPE).stdout
        RESTORE_PHASE = "database_owner_readback"
        restore_database_owner(tag, platform, query)
        RESTORE_PHASE = "ledger_readback"
        ledger = query(b"""SELECT count(*) || '|' || max(version) || '|' ||
          encode(sha256(convert_to(string_agg(version, ',' ORDER BY version),'UTF8')),'hex')
          FROM supabase_migrations.schema_migrations;""").decode().strip()
        need(ledger == f"{receipt['ledger_count']}|{receipt['ledger_head']}|{receipt['ledger_sha256']}", "Restored ledger mismatch")
        RESTORE_PHASE = "metadata_readback"
        for path,key in (("scripts/function-manifest.sql","schema_manifest_sha256"),
                         ("scripts/private-crm-backup-integrity.sql","aggregate_sha256"),
                         ("scripts/private-crm-backup-platform.sql","platform_sha256")):
            need(sha(query((ROOT / path).read_bytes())) == receipt[key], "Restored metadata mismatch")

        # Only this disposable restored DB, already checked for network=none,
        # no ports, RAM-only PGDATA and exact pre-migration metadata, may ever
        # rehearse STOP. The normal signed restore proof is emitted only if
        # this unconditional rehearsal passes and cleanup is confirmed; its
        # signed source/script hashes bind this step. Production stays CLOSED.
        if args.stage == "clef_context":
            RESTORE_PHASE = "clef_context_rehearsal"
            verify_memory_runtime(tag)
            def source_bytes(path):
                return run(["git", "-C", str(ROOT), "show", args.source_sha + ":" + path], stdout=subprocess.PIPE).stdout
            def apply_as_owner(sql):
                run(psql + ["--single-transaction"], input=b"SET ROLE postgres;\n" + sql, stdout=subprocess.DEVNULL)
            rehearse_clef_context(source_bytes("supabase/migrations/20261228240000_clef_reply_context.sql"), query,
                apply_as_owner, source_bytes("scripts/private-clef-context-state.sql"),
                source_bytes("scripts/function-manifest.sql"), source_bytes("scripts/private-crm-backup-integrity.sql"))
        elif args.stage == "photo_scope_custody":
            RESTORE_PHASE = "photo_scope_custody_rehearsal"
            verify_memory_runtime(tag)
            def source_bytes(path):
                return run(["git","-C",str(ROOT),"show",args.source_sha + ":" + path],stdout=subprocess.PIPE).stdout
            def apply_as_owner(sql):
                run(psql + ["--single-transaction"],input=b"SET ROLE postgres;\n" + sql,stdout=subprocess.DEVNULL)
            rehearse_photo_scope_custody(source_bytes("supabase/migrations/20261229090000_mcp_image_preview_switch_receipt.sql"), query,
                apply_as_owner, source_bytes("scripts/private-photo-scope-custody-state.sql"),
                source_bytes("scripts/function-manifest.sql"), source_bytes("scripts/private-crm-backup-integrity.sql"))
        elif args.stage == "reel_manual_observation":
            RESTORE_PHASE = "reel_manual_observation_rehearsal"
            verify_memory_runtime(tag)
            def source_bytes(path):
                return run(["git", "-C", str(ROOT), "show", args.source_sha + ":" + path], stdout=subprocess.PIPE).stdout
            def apply_as_owner(sql):
                run(psql + ["--single-transaction"], input=b"SET ROLE postgres;\n" + sql, stdout=subprocess.DEVNULL)
            rehearse_reel_manual_observation(source_bytes("supabase/migrations/20270102030000_reel_manual_observations.sql"),
                query, apply_as_owner, source_bytes("scripts/function-manifest.sql"),
                source_bytes("scripts/private-crm-backup-integrity.sql"))
        else:
            RESTORE_PHASE = "photo_canary_rehearsal"
            verify_memory_runtime(tag)
            migration = run(["git", "-C", str(ROOT), "show",
                args.source_sha + ":supabase/migrations/20261228230000_mcp_image_preview_canary.sql"],
                stdout=subprocess.PIPE).stdout
            need(sha(migration) == "3fb2239f91221d205948f8795d972b83543bc8f9d6192b55b08a95c5170619d5",
                 "Unexpected photo canary migration bytes")
            run(psql + ["--single-transaction"], input=b"SET ROLE postgres;\n" + migration,
                stdout=subprocess.DEVNULL)
            state_query = b"""SET ROLE service_role;
            SELECT (s->>'state') || '|' || coalesce(s->>'active_slot','none') || '|' ||
              jsonb_array_length(s->'events') || '|' ||
              (SELECT count(*) FROM jsonb_array_elements(s->'events') e WHERE e->>'kind'='stopped')
              FROM (SELECT public.service_read_image_preview_canary() s) q;"""
            need(query(state_query).strip() == b"CLOSED|none|0|0", "Isolated photo gate not CLOSED")
            stop_query = b"SET ROLE service_role; SELECT public.service_stop_image_preview_canary();"
            need(query(stop_query).strip() == b"STOPPED", "Isolated photo STOP refused")
            need(query(stop_query).strip() == b"STOPPED", "Isolated photo STOP not idempotent")
            need(query(state_query).strip() == b"STOPPED|none|1|1", "Isolated photo STOP readback drift")
            # A committed STOPPED gate refuses a new admission before testing the
            # actor or object; all IDs here are synthetic invalid placeholders.
            probe = b"""SET ROLE service_role;
            DO $probe$ BEGIN
              BEGIN
                PERFORM public.service_admit_image_preview_canary(1,
                  '00000000-0000-4000-8000-000000000001','synthetic-client','enquiry',
                  '00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003',
                  now()+interval '1 minute','isolated-stop-proof');
                RAISE EXCEPTION 'Unexpected admission after STOPPED';
              EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
              END;
            END $probe$;
            """
            run(psql, input=probe, stdout=subprocess.DEVNULL)
            need(query(state_query).strip() == b"STOPPED|none|1|1", "Isolated post-STOP state changed")

        # Recheck actual complete artifact bytes after restore.
        need(hash_file(ciphertext) == receipt["encrypted_sha256"], "Ciphertext changed")
        proof = {"version":1,"backup_receipt_sha256":sha(receipt_bytes),
                 **{k:receipt[k] for k in ("project_ref","source_sha","local_run_id","encrypted_sha256",
                  "ledger_count","ledger_head","ledger_sha256","schema_manifest_sha256","aggregate_sha256",
                  "platform_sha256","backup_script_sha256","restore_script_sha256")},
                 "completed_at":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00","Z"),
                 "restore_exit_code":0,"isolated":True,"pg_restore_version":version,"restore_image":IMAGE}
        if args.vps_transfer: proof.update({k:receipt[k] for k in VPS_PROOF_KEYS})
        if args.stage: proof["stage"]=args.stage
        # Proof is not emitted until isolated DB and encrypted image cleanup.
    finally:
        # A failed container may already have been auto-removed. Confirm the
        # local daemon is still available and the exact container is absent
        # before detaching; a real cleanup failure never yields proof.
        if container:
            verify_local_docker()
            if docker_status(["inspect",tag]) == 0:
                docker_status(["stop","-t","10",tag])
            need(docker_status(["inspect",tag]) != 0 and docker_status(["info"]) == 0,
                 "Restore container not confirmed absent; encrypted volume retained")
        if mounted:
            run(["hdiutil","detach",str(mount)], stdout=subprocess.DEVNULL)
        need(not os.path.ismount(mount), "Restore volume still mounted; no proof")
        if image_file.exists():
            shutil.rmtree(image_file)
        mount.rmdir()
    RESTORE_PHASE = "signing"
    if args.vps_transfer:
        receipt_file.write_bytes(receipt_bytes)
        try: run(["/usr/bin/ssh-keygen","-Y","sign","-f",str(args.signing_key),"-n",NAMESPACE,str(receipt_file)],stdout=subprocess.DEVNULL)
        except BaseException:
            receipt_file.unlink(missing_ok=True); signature.unlink(missing_ok=True); raise
    proof_file.write_bytes(canonical(proof))
    run(["/usr/bin/ssh-keygen","-Y","sign","-f",str(args.signing_key),"-n",NAMESPACE,str(proof_file)],
        stdout=subprocess.DEVNULL)
    rehearsal = "Reel manual observation migration" if args.stage == "reel_manual_observation" else "Photo scope custody migration" if args.stage == "photo_scope_custody" else "Clef context migration" if args.stage == "clef_context" else "photo canary STOP"
    print("Encrypted local restore verified and signed; isolated " + rehearsal + " rehearsal passed. Run: " + receipt["local_run_id"])

if __name__ == "__main__":
    try:
        main()
    except BaseException:
        print("Local restore not verified; no accepted proof; phase=" + RESTORE_PHASE, file=sys.stderr)
        sys.exit(1)
