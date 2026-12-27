#!/usr/bin/env python3
"""One protected owner-only session-pooler probe; never print driver text or data."""
import hashlib
import os
import pathlib
import re
import subprocess
import sys

PROJECT = 'vfjexhfdbrjmuxfdvbdx'
HOST = 'aws-0-eu-west-2.pooler.supabase.com'
REF = 'refs/heads/release/private-crm-rc1636-backend-auth-image-backup'
REPO = 'vvetrov41-lgtm/Vishar-site'
BIN = pathlib.Path('/usr/lib/postgresql/17/bin/psql')
CA_HASH = '700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7'
# Exact same read-only startup options and snapshot/identity/SSL checks as transfer.
# Query values are reduced to fixed categorical tokens on the server, not emitted.
SQL = r"""SELECT 'connected';
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT CASE WHEN pg_export_snapshot() ~ '^[0-9a-fA-F]+-[0-9a-fA-F]+-[0-9]+$' THEN 'snapshot_pass' ELSE 'snapshot_fail' END;
SELECT CASE WHEN current_user = 'postgres' AND current_database() = 'postgres' AND current_setting('server_version_num') ~ '^17[0-9]{4}$' THEN 'identity_pass' ELSE 'identity_fail' END;
SELECT CASE WHEN COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),false) THEN 'backend_ssl_pass' ELSE 'backend_ssl_fail' END;
ROLLBACK;
SELECT 'rollback_pass';
"""
TOKENS = ('connected', 'snapshot_pass', 'identity_pass', 'backend_ssl_pass', 'rollback_pass')
STAGES = ('authentication_or_connection', 'snapshot', 'identity', 'backend_ssl', 'rollback', 'complete')


def classify(stderr):
    msg = stderr.lower()
    if any(x in msg for x in (b'password authentication failed', b'authentication credentials are invalid', b'authentication failed', b'password authentication error')):
        return 'authentication_rejected'
    if b'no password supplied' in msg:
        return 'password_required'
    if any(x in msg for x in (b'certificate', b'ssl error', b'certificate verify failed')):
        return 'tls_certificate_failed'
    if any(x in msg for x in (b'unsupported startup parameter', b'unsupported startup option', b'unsupported options')):
        return 'startup_options_rejected'
    if any(x in msg for x in (b'timed out', b'timeout', b'could not connect', b'could not translate host', b'network is unreachable', b'connection refused')):
        return 'connection_unavailable'
    if b'permission denied' in msg:
        return 'permission_denied'
    return 'unknown_failure'


def outcome(returncode, stdout, stderr):
    lines = stdout.decode('ascii', errors='replace').splitlines()
    for i, expected in enumerate(TOKENS):
        if i >= len(lines):
            return STAGES[i], classify(stderr)
        if lines[i] != expected:
            if expected.endswith('_pass') and lines[i] == expected.replace('_pass', '_fail'):
                return STAGES[i], 'check_failed'
            return STAGES[i], 'unexpected_output'
    if returncode != 0 or len(lines) != len(TOKENS):
        return 'complete', 'unexpected_output'
    return 'complete', 'pass'


def main():
    source = os.environ.get('GITHUB_SHA', '')
    if not (sys.platform == 'linux' and os.environ.get('GITHUB_ACTIONS') == 'true'
            and os.environ.get('GITHUB_REPOSITORY') == REPO and os.environ.get('GITHUB_REF') == REF
            and os.environ.get('GITHUB_EVENT_NAME') == 'workflow_dispatch'
            and os.environ.get('GITHUB_ACTOR') == os.environ.get('GITHUB_TRIGGERING_ACTOR') == 'vvetrov41-lgtm'
            and os.environ.get('GITHUB_RUN_ATTEMPT') == '1' and re.fullmatch(r'[a-f0-9]{40}', source)
            and os.environ.get('BACKUP_APPROVED_SHA') == source and os.environ.get('PROJECT_REF') == PROJECT
            and os.environ.get('PROBE_ONLY') == 'true' and os.environ.get('BACKUP_ONLY') == 'false'):
        return 'preflight', 'refused'
    temp = pathlib.Path(os.environ['RUNNER_TEMP'])
    ca = temp/'crm-backup-tools/prod-ca-2021.crt'
    if not ca.is_file() or ca.is_symlink() or hashlib.sha256(ca.read_bytes()).hexdigest() != CA_HASH:
        return 'preflight', 'refused'
    password = os.environ.pop('SUPABASE_DB_PASSWORD', '')
    if not password:
        return 'preflight', 'password_required'
    env = {'PATH':'/usr/bin:/bin','HOME':str(temp),'LANG':'C','PGHOST':HOST,'PGPORT':'5432',
           'PGUSER':'postgres.'+PROJECT,'PGDATABASE':'postgres','PGPASSWORD':password,'PGPASSFILE':'/dev/null',
           'PGSSLMODE':'verify-full','PGSSLROOTCERT':str(ca),'PGCONNECT_TIMEOUT':'10',
           'PGOPTIONS':'-c default_transaction_read_only=on -c statement_timeout=300000 -c lock_timeout=2000'}
    del password
    try:
        result = subprocess.run([str(BIN),'-X','-qAt','-v','ON_ERROR_STOP=1','--no-password'],
                                input=SQL.encode(), env=env, capture_output=True, timeout=30)
        return outcome(result.returncode, result.stdout, result.stderr)
    except subprocess.TimeoutExpired as exc:
        stage, _ = outcome(1, exc.stdout or b'', b'')
        return stage, 'connection_unavailable'
    finally:
        env.pop('PGPASSWORD', None)


if __name__ == '__main__':
    try:
        stage, reason = main()
    except BaseException:
        stage, reason = 'preflight', 'unknown_failure'
    print(f'Probe phase={stage} result={reason}')
    sys.exit(0 if (stage, reason) == ('complete', 'pass') else 1)
