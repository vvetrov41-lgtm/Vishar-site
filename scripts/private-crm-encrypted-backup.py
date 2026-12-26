#!/usr/bin/env python3
"""Owner-only logical backup: PG17 snapshot -> ZIP stream -> age ciphertext.
No production DDL, no plaintext files, no raw subprocess output in logs.
"""
import base64
import datetime
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import zipfile

PROJECT = "vfjexhfdbrjmuxfdvbdx"
IMAGE = "postgres@sha256:a6d31f853205ce20d399df4e33a0b4c715672f232f4ee7440499747e6e02c126"
LEDGER_COUNT = 468
LEDGER_HEAD = "20261221083000"
LEDGER_SHA = "bdc2c6e2e2f0ba15bf570ffae9eff9326d2494845ca82deb03ca1843919a6ed8"
WORKFLOW = ".github/workflows/deploy-private-production-database.yml"

def need(ok, why):
    if not ok:
        raise RuntimeError(why)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")

def pooler():
    token = os.environ["SUPABASE_ACCESS_TOKEN"]
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{PROJECT}/config/database/pooler",
        headers={"Authorization": "Bearer " + token},
    )
    # Strictly reject redirects: credentials may never be forwarded elsewhere.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    opener = urllib.request.build_opener(NoRedirect())
    with opener.open(req, timeout=30) as response:
        need(response.status == 200, "Pooler metadata unavailable")
        rows = json.load(response)
    primary = [r for r in rows if r.get("database_type") == "PRIMARY"]
    need(len(primary) == 1, "Expected one primary pooler")
    raw = primary[0]["connection_string"].replace("[YOUR-PASSWORD]", "x")
    url = urllib.parse.urlsplit(raw)
    need(url.scheme in ("postgres", "postgresql")
         and url.username == "postgres." + PROJECT
         and url.hostname is not None
         and re.fullmatch(r"[a-z0-9.-]+\.pooler\.supabase\.com", url.hostname)
         and url.path == "/postgres" and url.port in (5432, 6543),
         "Unexpected project pooler identity")
    return url.hostname

def main():
    need(os.environ.get("PROJECT_REF") == PROJECT, "Wrong project")
    need(os.environ.get("GITHUB_RUN_ATTEMPT") == "1", "First attempt only")
    recipient = os.environ["AGE_RECIPIENT"]
    need(re.fullmatch(r"age1[a-z0-9]{58}", recipient), "Expected one native age public recipient")
    need(sha(recipient.encode()) == os.environ["RECIPIENT_SHA256"], "Recipient pin mismatch")
    env = dict(os.environ)
    env.update(PGHOST=pooler(), PGPORT="5432", PGUSER="postgres." + PROJECT,
               PGDATABASE="postgres", PGPASSWORD=os.environ["SUPABASE_DB_PASSWORD"],
               PGSSLMODE="verify-full", PGSSLROOTCERT="system",
               PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=300000 -c lock_timeout=2000")
    # Only explicit libpq settings forwarded into the pinned container.
    envnames = ("PGHOST", "PGPORT", "PGUSER", "PGDATABASE", "PGPASSWORD",
                "PGSSLMODE", "PGSSLROOTCERT", "PGOPTIONS")
    docker = ["docker", "run", "--rm", "-i", "--pull=never", "--log-driver=none",
              *[part for name in envnames for part in ("-e", name)], IMAGE]
    def child(args, **kwargs):
        return subprocess.Popen(docker + args, env=env, stderr=subprocess.DEVNULL, **kwargs)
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

    out = pathlib.Path(os.environ["BACKUP_DIR"])
    out.mkdir(mode=0o700, exist_ok=False)
    ciphertext = out / "database.zip.age"
    receipt_file = out.parent / "backup-receipt.json"
    session = child(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "--no-password"],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    enc = None
    try:
        # Same transaction for ledger, schema, aggregate and database dump.
        snapshot = ask("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();").decode().strip()
        need(re.fullmatch(r"[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9]+", snapshot), "Invalid snapshot")
        current = ask("SELECT current_user || '|' || current_database() || '|' || current_setting('server_version_num');").decode().strip()
        need(re.fullmatch(r"postgres\|postgres\|17[0-9]{4}", current), "Expected production postgres / PG17")
        ledger = ask("""SELECT count(*) || '|' || max(version) || '|' ||
          encode(sha256(convert_to(string_agg(version, ',' ORDER BY version),'UTF8')),'hex')
          FROM supabase_migrations.schema_migrations;""").decode().strip()
        need(ledger == f"{LEDGER_COUNT}|{LEDGER_HEAD}|{LEDGER_SHA}", "Unexpected production ledger")
        manifest = ask(pathlib.Path("scripts/function-manifest.sql").read_text())
        need(manifest.count(b"\n") > 100, "Incomplete function manifest")
        aggregate = ask(pathlib.Path("scripts/private-crm-backup-integrity.sql").read_text())
        need(aggregate.count(b"\n") > 10, "Incomplete aggregate metadata")
        roles_ext = ask(pathlib.Path("scripts/private-crm-backup-platform.sql").read_text())
        need(roles_ext.count(b"\n") > 5, "Incomplete platform metadata")
        created = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        # zipfile supports non-seekable streaming output; the DB archive is
        # never a local plaintext file. Captured dump errors are never printed.
        with ciphertext.open("xb") as cipher:
            os.chmod(ciphertext, 0o600)
            enc = subprocess.Popen([os.environ["AGE_BINARY"], "-r", recipient],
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
            "source_sha": os.environ["GITHUB_SHA"], "run_id": os.environ["GITHUB_RUN_ID"],
            "run_attempt": 1, "workflow_path": WORKFLOW,
            "ledger_count": LEDGER_COUNT, "ledger_head": LEDGER_HEAD, "ledger_sha256": LEDGER_SHA,
            "created_at": created, "encrypted_sha256": digest.hexdigest(),
            "encrypted_bytes": ciphertext.stat().st_size,
            "age_recipient_sha256": sha(recipient.encode()), "backup_kind": "supabase-postgresql-logical-v1",
            "schema_manifest_sha256": sha(manifest), "aggregate_sha256": sha(aggregate),
            "platform_sha256": sha(roles_ext), "pg_dump_image": IMAGE, "age_version": "1.4.0",
        }
        need(receipt["encrypted_bytes"] > 1024, "Ciphertext too small")
        receipt_file.write_bytes(canonical(receipt))
        print("Encrypted logical backup completed; metadata receipt prepared")
    except BaseException:
        if enc is not None and enc.poll() is None:
            enc.kill()
            enc.wait()
        ciphertext.unlink(missing_ok=True)
        receipt_file.unlink(missing_ok=True)
        raise
    finally:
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
