#!/usr/bin/env python3
"""Owner-only logical backup: PG17 snapshot -> ZIP stream -> age ciphertext.
No production DDL, no plaintext files, no raw subprocess output in logs.
"""
import argparse
import getpass
import secrets
import stat
import datetime
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import zipfile
import warnings

PROJECT = "vfjexhfdbrjmuxfdvbdx"
LEDGER_COUNT = 468
LEDGER_HEAD = "20261221083000"
LEDGER_SHA = "bdc2c6e2e2f0ba15bf570ffae9eff9326d2494845ca82deb03ca1843919a6ed8"
ROOT = pathlib.Path(__file__).resolve().parent.parent
HOST = f"db.{PROJECT}.supabase.co"
BIN = pathlib.Path("/opt/homebrew/opt/libpq@17/bin")
OWNER_DIR = pathlib.Path.home() / "Library/Application Support/VisharCRM/EncryptedBackup"
AGE_HASH = "07af3c9eb6db71ff3a59ab89a08fa7af08bd80bbf4d8295b1c5fe0a61de2dc81"
KEYGEN_HASH = "950cb06b5860ead929d6723d71e9aa126ff6a70f49ed3c7084a1e416dd78f152"

def need(ok, why):
    if not ok:
        raise RuntimeError(why)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--directory", required=True, type=pathlib.Path)
    parser.add_argument("--age-binary", required=True, type=pathlib.Path)
    parser.add_argument("--age-identity", required=True, type=pathlib.Path)
    parser.add_argument("--signing-key", required=True, type=pathlib.Path)
    parser.add_argument("--recipient-sha256", required=True)
    args = parser.parse_args()
    need(sys.platform == "darwin" and sys.stdin.isatty(), "Owner Mac interactive terminal required")
    need(re.fullmatch(r"[a-f0-9]{40}", args.source_sha), "Exact source SHA required")
    need(subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip() == args.source_sha, "Source mismatch")
    need(not subprocess.check_output(["git", "-C", str(ROOT), "status", "--porcelain"], text=True).strip(), "Dirty source")
    need(OWNER_DIR.is_dir() and OWNER_DIR.resolve() == OWNER_DIR and not OWNER_DIR.is_symlink()
         and stat.S_IMODE(OWNER_DIR.stat().st_mode) == 0o700 and OWNER_DIR.stat().st_uid == os.getuid(), "Unsafe owner directory")
    need(args.directory == OWNER_DIR / "backups" and args.age_binary == OWNER_DIR / "age/age"
         and args.age_identity == OWNER_DIR / "backup-age-classic-identity.txt"
         and args.signing_key == OWNER_DIR / "restore-signing-key", "Expected fixed owner-local paths")
    for binary, digest in ((args.age_binary, AGE_HASH), (args.age_binary.with_name("age-keygen"), KEYGEN_HASH)):
        need(binary.is_file() and not binary.is_symlink() and binary.resolve() == binary
             and sha(binary.read_bytes()) == digest, "Unreviewed age binary")
    args.directory.mkdir(mode=0o700, exist_ok=True)
    need(args.directory.is_dir() and args.directory.resolve() == args.directory and not args.directory.is_symlink()
         and stat.S_IMODE(args.directory.stat().st_mode) == 0o700 and args.directory.stat().st_uid == os.getuid(), "Unsafe local backup directory")
    for key in (args.age_identity, args.signing_key):
        need(key.is_file() and not key.is_symlink() and key.resolve() == key and stat.S_IMODE(key.stat().st_mode) == 0o600 and key.stat().st_uid == os.getuid(), "Unsafe local key path")
    recipient = subprocess.check_output([str(args.age_binary.with_name("age-keygen")), "-y", str(args.age_identity)], text=True).strip()
    need(re.fullmatch(r"age1[023456789acdefghjklmnpqrstuvwxyz]{58}", recipient), "Expected native age recipient")
    need(sha(recipient.encode()) == args.recipient_sha256, "Recipient pin mismatch")
    age_version = subprocess.check_output([str(args.age_binary), "--version"], text=True).strip().removeprefix("v")
    need(age_version == "1.4.0", "Unexpected age version")
    pg_dump_version = subprocess.check_output([str(BIN / "pg_dump"), "--version"], text=True).strip()
    need(re.fullmatch(r"pg_dump \\(PostgreSQL\\) 17\\.[0-9]+[A-Za-z0-9. +:~()_-]{0,100}", pg_dump_version), "Expected native PG17 client")
    # The owner enters the existing database password privately here. No
    # shell interpolation, command argument, history, file or terminal echo.
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        password = getpass.getpass("Existing Supabase production database password (hidden): ")
    need(bool(password), "Password not entered")
    env = {"PATH": str(BIN) + ":/usr/bin:/bin", "HOME": os.environ["HOME"],
           "LANG": "C", "PGHOST": HOST, "PGPORT": "5432", "PGUSER": "postgres",
           "PGDATABASE": "postgres", "PGPASSWORD": password, "PGSSLMODE": "verify-full",
           "PGSSLROOTCERT": "system",
           "PGOPTIONS": "-c default_transaction_read_only=on -c statement_timeout=300000 -c lock_timeout=2000"}
    del password
    def child(argv, **kwargs):
        return subprocess.Popen([str(BIN / argv[0]), *argv[1:]], env=env, stderr=subprocess.DEVNULL, **kwargs)
    def ask(sql):
        marker = "VISHAR_METADATA_END"
        session.stdin.write((sql + "\n\\echo " + marker + "\n").encode())
        session.stdin.flush()
        out = []
        while True:
            row = session.stdout.readline()
            need(row != b"", "Snapshot metadata query failed")
            if row.rstrip(b"\r\n") == marker.encode():
                return b"".join(out)
            out.append(row)

    run_id = secrets.token_hex(16)
    out = args.directory / run_id
    os.umask(0o077)
    out.mkdir(mode=0o700, exist_ok=False)
    ciphertext = out / "database.zip.age"
    receipt_file = out / "backup-receipt.json"
    session = child(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "--no-password"],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    enc = None
    try:
        # Same transaction for ledger, schema, aggregate and database dump.
        snapshot = ask("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();").decode().strip()
        need(re.fullmatch(r"[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9]+", snapshot), "Invalid snapshot")
        current = ask("SELECT current_user || '|' || current_database() || '|' || current_setting('server_version_num');").decode().strip()
        need(re.fullmatch(r"postgres\|postgres\|17[0-9]{4}", current), "Expected production postgres / PG17")
        need(ask("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid();").strip() == b"t", "TLS not active")
        ledger = ask("""SELECT count(*) || '|' || max(version) || '|' ||
          encode(sha256(convert_to(string_agg(version, ',' ORDER BY version),'UTF8')),'hex')
          FROM supabase_migrations.schema_migrations;""").decode().strip()
        need(ledger == f"{LEDGER_COUNT}|{LEDGER_HEAD}|{LEDGER_SHA}", "Unexpected production ledger")
        manifest = ask((ROOT / "scripts/function-manifest.sql").read_text())
        need(manifest.count(b"\n") > 100, "Incomplete function manifest")
        aggregate = ask((ROOT / "scripts/private-crm-backup-integrity.sql").read_text())
        need(aggregate.count(b"\n") > 10, "Incomplete aggregate metadata")
        roles_ext = ask((ROOT / "scripts/private-crm-backup-platform.sql").read_text())
        need(roles_ext.count(b"\n") > 5, "Incomplete platform metadata")
        created = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        # zipfile supports non-seekable streaming output; the DB archive is
        # never a local plaintext file. Captured dump errors are never printed.
        with ciphertext.open("xb") as cipher:
            os.chmod(ciphertext, 0o600)
            enc = subprocess.Popen([str(args.age_binary), "-r", recipient],
                                   stdin=subprocess.PIPE, stdout=cipher, stderr=subprocess.DEVNULL)
            with zipfile.ZipFile(enc.stdin, mode="w", compression=zipfile.ZIP_STORED,
                                 allowZip64=True) as archive:
                for name, args in (
                    ("database.dump", ["pg_dump", "--format=custom",
                      "--lock-wait-timeout=2s", "--no-password", "--snapshot=" + snapshot]),
                    ("roles.sql", ["pg_dumpall", "--roles-only", "--no-role-passwords", "--no-password"]),
                ):
                    dump = child(args, stdout=subprocess.PIPE)
                    try:
                        with archive.open(name, mode="w", force_zip64=True) as entry:
                            while chunk := dump.stdout.read(1024 * 1024):
                                entry.write(chunk)
                        need(dump.wait() == 0, name + " failed; no backup accepted")
                    finally:
                        if dump.poll() is None:
                            dump.kill()
                            dump.wait()
                # These metadata-only files travel inside the encrypted archive.
                archive.writestr("function-manifest.tsv", manifest)
                archive.writestr("integrity.tsv", aggregate)
                archive.writestr("platform.tsv", roles_ext)
            enc.stdin.close()
            need(enc.wait() == 0, "Encryption failed")
        ask("ROLLBACK;")
        # Do not let a failed dump/encryption/metadata query become an artifact.
        digest = hashlib.sha256()
        with ciphertext.open("rb") as stream:
            need(stream.readline() == b"age-encryption.org/v1\n", "Not age ciphertext")
            stream.seek(0)
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        receipt = {
            "version": 1, "project_ref": PROJECT,
            "source_sha": args.source_sha, "local_run_id": run_id,
            "ledger_count": LEDGER_COUNT, "ledger_head": LEDGER_HEAD, "ledger_sha256": LEDGER_SHA,
            "created_at": created, "encrypted_sha256": digest.hexdigest(),
            "encrypted_bytes": ciphertext.stat().st_size,
            "recipient_sha256": sha(recipient.encode()), "backup_kind": "supabase-postgresql-logical-local-v1",
            "schema_manifest_sha256": sha(manifest), "aggregate_sha256": sha(aggregate),
            "platform_sha256": sha(roles_ext), "pg_dump_version": pg_dump_version, "age_version": age_version,
            "backup_script_sha256": sha(pathlib.Path(__file__).read_bytes()),
            "restore_script_sha256": sha((ROOT / "scripts/private-crm-local-restore.py").read_bytes()),
            "integrity_script_sha256": sha((ROOT / "scripts/private-crm-backup-integrity.sql").read_bytes()),
            "platform_script_sha256": sha((ROOT / "scripts/private-crm-backup-platform.sql").read_bytes()),
            "manifest_script_sha256": sha((ROOT / "scripts/function-manifest.sql").read_bytes()),
        }
        need(receipt["encrypted_bytes"] > 1024, "Ciphertext too small")
        receipt_file.write_bytes(canonical(receipt))
        subprocess.run(["/usr/bin/ssh-keygen", "-Y", "sign", "-f", str(args.signing_key),
                        "-n", "vishar-crm-backup-v1", str(receipt_file)],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print("Encrypted local backup completed and signed. Run: " + run_id)
    except BaseException:
        if enc is not None and enc.poll() is None:
            enc.kill()
            enc.wait()
        ciphertext.unlink(missing_ok=True)
        receipt_file.unlink(missing_ok=True)
        receipt_file.with_suffix(".json.sig").unlink(missing_ok=True)
        raise
    finally:
        env.pop('PGPASSWORD', None)
        session.stdin.close()
        if session.poll() is None:
            session.terminate()
            try:
                session.wait(timeout=10)
            except subprocess.TimeoutExpired:
                session.kill()
                session.wait()

if __name__ == "__main__":
    try:
        main()
    except BaseException as exc:
        # No raw error or driver/subprocess text: it can contain credentials or data.
        print("Encrypted backup failed; no accepted archive", file=sys.stderr)
        sys.exit(1)
