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

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROJECT = "vfjexhfdbrjmuxfdvbdx"
IMAGE = "supabase/postgres@sha256:9c09909e66c4da304b3fa280216670408ed76c7587d6c3887e3ed016cd5993da"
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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--run-directory", required=True, type=pathlib.Path)
    parser.add_argument("--age-binary", required=True, type=pathlib.Path)
    parser.add_argument("--age-identity", required=True, type=pathlib.Path)
    parser.add_argument("--signing-key", required=True, type=pathlib.Path)
    args = parser.parse_args()
    need(sys.platform == "darwin" and re.fullmatch(r"[a-f0-9]{40}", args.source_sha), "Owner Mac and exact SHA required")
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
    for path in (receipt_file, signature, ciphertext):
        need(path.is_file() and not path.is_symlink(), "Missing exact backup file")
    need(not proof_file.exists(), "Restore proof already exists; no repeated restore")
    receipt_bytes = receipt_file.read_bytes()
    receipt = json.loads(receipt_bytes)
    need(canonical(receipt) == receipt_bytes and receipt["version"] == 1 and receipt["project_ref"] == PROJECT
         and receipt["source_sha"] == args.source_sha and receipt["local_run_id"] == directory.name
         and re.fullmatch(r"[a-f0-9]{32}", directory.name)
         and receipt["backup_kind"] == "supabase-postgresql-logical-local-v1"
         and receipt["ledger_count"] == 468 and receipt["ledger_head"] == "20261221083000"
         and receipt["ledger_sha256"] == "bdc2c6e2e2f0ba15bf570ffae9eff9326d2494845ca82deb03ca1843919a6ed8",
         "Unexpected backup receipt")
    created = datetime.datetime.fromisoformat(receipt["created_at"].replace("Z", "+00:00"))
    now = datetime.datetime.now(datetime.timezone.utc)
    need(datetime.timedelta(0) <= now-created <= datetime.timedelta(hours=36), "Expired backup")
    need(all(receipt[k] == hash_file(ROOT / path) for k, path in SCRIPTS.items()), "Backup source differs")
    need(ciphertext.stat().st_size == receipt["encrypted_bytes"] and hash_file(ciphertext) == receipt["encrypted_sha256"], "Ciphertext mismatch")
    recipient = subprocess.check_output([str(args.age_binary.with_name("age-keygen")), "-y", str(args.age_identity)], text=True).strip()
    need(sha(recipient.encode()) == receipt["recipient_sha256"], "Wrong owner age identity")
    os.umask(0o077)
    signer_file = directory / "restore-allowed-signers"
    public = subprocess.check_output(["/usr/bin/ssh-keygen", "-y", "-f", str(args.signing_key)], text=True).strip().split()
    need(len(public) >= 2 and public[0] == "ssh-ed25519", "Expected owner signing key")
    signer_file.write_text("vishar-crm-owner " + " ".join(public[:2]) + "\n")
    try:
        run(["/usr/bin/ssh-keygen", "-Y", "verify", "-f", str(signer_file), "-I", "vishar-crm-owner",
             "-n", NAMESPACE, "-s", str(signature)], input=receipt_bytes, stdout=subprocess.DEVNULL)
    finally:
        signer_file.unlink(missing_ok=True)

    # Do not start Docker Desktop automatically; the owner/operator prepares its
    # local runtime and pinned image. Only a single disposable DB container.
    verify_local_docker()
    run(["docker", "image", "inspect", IMAGE], stdout=subprocess.DEVNULL)
    run(["docker", "run", "--rm", "--pull=never", "--network", "none", "--log-driver", "none",
         "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=64m",
         "--entrypoint", "/bin/sh", IMAGE, "-c",
         "test -x /usr/lib/postgresql/17/bin/initdb && test -x /usr/lib/postgresql/17/bin/pg_restore && id postgres"],
        stdout=subprocess.DEVNULL)
    tag = "vishar-crm-restore-" + receipt["local_run_id"]
    image_file = directory / (tag + ".sparsebundle")
    mount = directory / "restore-volume"
    need(not image_file.exists() and not mount.exists(), "Existing restore residue; do not repeat")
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
        zip_path = mount / "data.zip"
        with zip_path.open("xb") as decrypted:
            run([str(args.age_binary), "-d", "-i", str(args.age_identity), str(ciphertext)],
                stdout=decrypted)
        with zipfile.ZipFile(zip_path) as z:
            need(len(z.namelist()) == len(ENTRIES) and set(z.namelist()) == ENTRIES, "Unexpected encrypted archive members")
            for name in sorted(ENTRIES):
                with z.open(name) as src, (mount / name).open("xb") as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
        zip_path.unlink()
        for file, key in (("function-manifest.tsv","schema_manifest_sha256"),
                          ("integrity.tsv","aggregate_sha256"),("platform.tsv","platform_sha256")):
            need(hash_file(mount / file) == receipt[key], "Archive metadata mismatch")
        platform = (mount / "platform.tsv").read_text()
        # Actual production metadata was reviewed before this run. No cron or
        # pg_net extension is installed; refuse any new extension unexpectedly.
        extensions = {line.split("\t")[1] for line in platform.splitlines() if line.startswith("extension\t")}
        need(extensions == {"citext","pg_stat_statements","pgcrypto","plpgsql","supabase_vault","uuid-ossp"},
             "Unexpected extension inventory; no restore")
        need(any(line.startswith("role\tsupabase_admin\t") for line in platform.splitlines()), "Unexpected bootstrap role")
        # Bootstrap the exact existing supabase_admin role, then restore every
        # other source role and all attributes/memberships; no ignored errors.
        roles_path = mount / "roles.sql"
        roles = roles_path.read_text()
        roles, removed = re.subn(r'^CREATE ROLE (?:"supabase_admin"|supabase_admin);\s*$', "", roles, flags=re.MULTILINE)
        need(removed == 1, "Unexpected bootstrap-role statement")
        roles_path.write_text(roles)
        data = mount / "pgdata"
        data.mkdir(mode=0o777)
        data.chmod(0o777)  # container postgres user initializes this disposable directory
        run(["docker", "run", "--rm", "-d", "--pull=never", "--name", tag, "--network", "none",
             "--log-driver", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true",
             "--tmpfs", "/tmp:rw,nosuid,nodev,size=64m", "--tmpfs", "/run:rw,nosuid,nodev,size=16m",
             "--memory", "2g", "--cpus", "2", "--label", "io.vishar.crm.restore-only=" + receipt["local_run_id"],
             "--user", "postgres", "-v", str(data)+":/var/lib/postgresql/data",
             "--entrypoint", "/bin/sh", IMAGE, "-ec",
             "export PATH=/usr/lib/postgresql/17/bin:$PATH; "
             "initdb --pgdata=/var/lib/postgresql/data --username=supabase_admin --auth=trust --no-locale --encoding=UTF8 >/dev/null; "
             "exec postgres -D /var/lib/postgresql/data -c listen_addresses='' -c unix_socket_directories=/tmp "
             "-c shared_preload_libraries=pg_stat_statements,supabase_vault -c logging_collector=off"],
            stdout=subprocess.DEVNULL)
        container = True
        info = json.loads(run(["docker", "inspect", tag], stdout=subprocess.PIPE).stdout)[0]
        need(info["HostConfig"]["NetworkMode"] == "none" and not info["HostConfig"]["PortBindings"]
             and info["Config"]["Image"] == IMAGE
             and info["Config"]["Labels"]["io.vishar.crm.restore-only"] == receipt["local_run_id"]
             and info["HostConfig"]["LogConfig"]["Type"] == "none"
             and info["HostConfig"]["ReadonlyRootfs"] is True
             and set(info["HostConfig"]["Tmpfs"]) == {"/tmp","/run"}
             and info["HostConfig"]["Tmpfs"]["/tmp"] == "rw,nosuid,nodev,size=64m"
             and info["HostConfig"]["Tmpfs"]["/run"] == "rw,nosuid,nodev,size=16m"
             and [(m["Source"],m["Destination"]) for m in info["Mounts"] if m["Type"] == "bind"] == [(str(data),"/var/lib/postgresql/data")]
             and all(m["Type"] == "bind" or (m["Type"] == "tmpfs" and m["Destination"] in ("/tmp","/run")) for m in info["Mounts"]),
             "Restore runtime isolation not proven")
        pgbin = "/usr/lib/postgresql/17/bin/"
        psql = ["docker","exec","-i",tag,pgbin+"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-h","/tmp","-U","supabase_admin","-d","postgres"]
        for attempt in range(30):
            if docker_status(["exec",tag,pgbin+"pg_isready","-h","/tmp","-U","supabase_admin","-d","postgres"]) == 0:
                break
            time.sleep(2)
        else:
            raise RuntimeError("Isolated PG17 did not start")
        with roles_path.open("rb") as role_input:
            run(psql + ["--single-transaction"], stdin=role_input, stdout=subprocess.DEVNULL)
        restore = ["docker","exec","-i",tag,pgbin+"pg_restore"]
        version = run(restore+["--version"], stdout=subprocess.PIPE).stdout.decode().strip()
        need(re.fullmatch(r"pg_restore \(PostgreSQL\) 17\.[0-9]+[A-Za-z0-9. +:~()_-]{0,100}", version), "Expected PG17 restore")
        with (mount / "database.dump").open("rb") as original:
            run(restore+["--exit-on-error","--single-transaction","-h","/tmp","-U","supabase_admin","-d","postgres"],
                stdin=original, stdout=subprocess.DEVNULL)
        def query(sql):
            return run(psql, input=sql, stdout=subprocess.PIPE).stdout
        ledger = query(b"""SELECT count(*) || '|' || max(version) || '|' ||
          encode(sha256(convert_to(string_agg(version, ',' ORDER BY version),'UTF8')),'hex')
          FROM supabase_migrations.schema_migrations;""").decode().strip()
        need(ledger == f"{receipt['ledger_count']}|{receipt['ledger_head']}|{receipt['ledger_sha256']}", "Restored ledger mismatch")
        for path,key in (("scripts/function-manifest.sql","schema_manifest_sha256"),
                         ("scripts/private-crm-backup-integrity.sql","aggregate_sha256"),
                         ("scripts/private-crm-backup-platform.sql","platform_sha256")):
            need(sha(query((ROOT / path).read_bytes())) == receipt[key], "Restored metadata mismatch")

        # Recheck actual complete artifact bytes after restore.
        need(hash_file(ciphertext) == receipt["encrypted_sha256"], "Ciphertext changed")
        proof = {"version":1,"backup_receipt_sha256":sha(receipt_bytes),
                 **{k:receipt[k] for k in ("project_ref","source_sha","local_run_id","encrypted_sha256",
                  "ledger_count","ledger_head","ledger_sha256","schema_manifest_sha256","aggregate_sha256",
                  "platform_sha256","backup_script_sha256","restore_script_sha256")},
                 "completed_at":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00","Z"),
                 "restore_exit_code":0,"isolated":True,"pg_restore_version":version,"restore_image":IMAGE}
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
    proof_file.write_bytes(canonical(proof))
    run(["/usr/bin/ssh-keygen","-Y","sign","-f",str(args.signing_key),"-n",NAMESPACE,str(proof_file)],
        stdout=subprocess.DEVNULL)
    print("Encrypted local restore verified and signed. Run: " + receipt["local_run_id"])

if __name__ == "__main__":
    try:
        main()
    except BaseException:
        print("Local restore not verified; no accepted proof", file=sys.stderr)
        sys.exit(1)
