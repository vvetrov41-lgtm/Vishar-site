#!/usr/bin/env python3
"""Exact protected GitHub hosted backup: PG snapshot -> age -> forced VPS receiver.
Never write plaintext or upload a public artifact; only fixed status on stdout.
"""
import base64, datetime, hashlib, importlib.util, ipaddress, json, os, pathlib, re, subprocess, sys, tempfile, zipfile
ROOT=pathlib.Path(__file__).resolve().parent.parent
LOCAL=ROOT/'scripts/private-crm-encrypted-backup.py'
spec=importlib.util.spec_from_file_location('local_backup',LOCAL); common=importlib.util.module_from_spec(spec); spec.loader.exec_module(common)
PROJECT=common.PROJECT; REF='refs/heads/release/private-crm-rc1636-backend-auth-image-backup'
WORKFLOW='.github/workflows/deploy-private-production-database.yml'; REPO='vvetrov41-lgtm/Vishar-site'
BIN=pathlib.Path('/usr/lib/postgresql/17/bin'); AGE_LINUX_HASH='6626cb0c408c915ed7a0142e07a372407b7026acc851ae9850bdfed17f5707af'; RECEIVER=ROOT/'scripts/private-crm-vps-backup-receiver.py'
PHASE='preflight'
def need(ok):
    if not ok: raise RuntimeError('Backup refused')
def sha(data): return hashlib.sha256(data).hexdigest()
def canonical(value): return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
def fixed_env(name,pattern):
    v=os.environ.get(name,''); need(re.fullmatch(pattern,v)); return v
def key_hash(public):
    parts=public.strip().split(); need(len(parts)>=2 and parts[0]=='ssh-ed25519')
    return sha(base64.b64decode(parts[1],validate=True))
def run(command,env=None):
    isolated=env or {'PATH':'/usr/bin:/bin','HOME':os.environ['RUNNER_TEMP'],'LANG':'C'}
    return subprocess.run(command,env=isolated,check=True,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL).stdout

def main():
    global PHASE
    source=fixed_env('GITHUB_SHA',r'[a-f0-9]{40}'); run_id=fixed_env('GITHUB_RUN_ID',r'[1-9][0-9]{1,19}')
    need(sys.platform=='linux' and os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('GITHUB_REPOSITORY')==REPO
         and os.environ.get('GITHUB_REF')==REF and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch'
         and os.environ.get('GITHUB_ACTOR')=='vvetrov41-lgtm' and os.environ.get('GITHUB_TRIGGERING_ACTOR')=='vvetrov41-lgtm'
         and os.environ.get('GITHUB_RUN_ATTEMPT')=='1' and os.environ.get('BACKUP_APPROVED_SHA')==source)
    need(run(['git','-C',str(ROOT),'rev-parse','HEAD']).decode().strip()==source and not run(['git','-C',str(ROOT),'status','--porcelain']).strip())
    nonce=fixed_env('BACKUP_NONCE',r'[a-f0-9]{32}'); recipient=fixed_env('BACKUP_RECIPIENT',r'age1[023456789acdefghjklmnpqrstuvwxyz]{58}')
    need(sha(recipient.encode())==fixed_env('BACKUP_RECIPIENT_SHA256',r'[a-f0-9]{64}'))
    upload_hash=fixed_env('BACKUP_UPLOAD_KEY_SHA256',r'[a-f0-9]{64}'); host_hash=fixed_env('BACKUP_HOST_KEY_SHA256',r'[a-f0-9]{64}')
    host=fixed_env('BACKUP_SSH_HOST',r'[0-9.]{7,15}'); need(str(ipaddress.IPv4Address(host))==host)
    ssh_user=fixed_env('BACKUP_SSH_USER',r'crmback[0-9a-f]{12}'); need(ssh_user=='crmback'+nonce[:12])
    db_host=fixed_env('BACKUP_DB_HOST',r'[a-z0-9][a-z0-9-]{1,100}\.pooler\.supabase\.com')
    stage=os.environ.get('BACKUP_STAGE') or None; need(stage in common.STAGES); pin=common.STAGES[stage]
    need(os.environ.get('PROJECT_REF')==PROJECT and bool(os.environ.get('SUPABASE_DB_PASSWORD')))
    tools=pathlib.Path(os.environ['RUNNER_TEMP'])/'crm-backup-tools'; age=tools/'age'; ca=tools/'prod-ca-2021.crt'
    need(sha(ca.read_bytes())==common.CA_HASH and sha(age.read_bytes())==AGE_LINUX_HASH and not ca.is_symlink() and not age.is_symlink())
    age_version=run([str(age),'--version']).decode().strip().removeprefix('v'); need(age_version=='1.4.0')
    pg_version=run([str(BIN/'pg_dump'),'--version']).decode().strip(); need(re.fullmatch(r'pg_dump \(PostgreSQL\) 17\.[0-9]+[A-Za-z0-9. +:~()_-]{0,100}',pg_version))
    # Every child gets only what it needs. SSH/age never inherit the DB secret.
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP'],prefix='crm-backup-ssh-') as td:
        temp=pathlib.Path(td); key=temp/'upload-key'; known=temp/'known_hosts'
        key.write_text(os.environ.pop('BACKUP_SSH_PRIVATE_KEY').rstrip()+'\n'); key.chmod(0o600)
        known_text=os.environ['BACKUP_SSH_KNOWN_HOSTS'].strip(); fields=known_text.split(); need(len(fields)==3 and fields[0]==host and key_hash(' '.join(fields[1:]))==host_hash)
        known.write_text(known_text+'\n'); known.chmod(0o600)
        minimal={'PATH':'/usr/bin:/bin','HOME':str(temp),'LANG':'C'}
        need(key_hash(run(['/usr/bin/ssh-keygen','-y','-f',str(key)],minimal).decode())==upload_hash)
        db_env={**minimal,'PGHOST':db_host,'PGPORT':'5432','PGUSER':'postgres.'+PROJECT,'PGDATABASE':'postgres',
                'PGPASSWORD':os.environ.pop('SUPABASE_DB_PASSWORD'),'PGPASSFILE':'/dev/null','PGSSLMODE':'verify-full',
                'PGSSLROOTCERT':str(ca),'PGCONNECT_TIMEOUT':'10',
                'PGOPTIONS':'-c default_transaction_read_only=on -c statement_timeout=300000 -c lock_timeout=2000'}
        # No transaction-pooler port, no alternate destination, no retries.
        def child(args,**kw): return subprocess.Popen([str(BIN/args[0]),*args[1:]],env=db_env,stderr=subprocess.DEVNULL,**kw)
        PHASE='snapshot'; session=child(['psql','-X','-qAt','-v','ON_ERROR_STOP=1','--no-password'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
        ssh=enc=None
        def ask(sql):
            marker=b'VISHAR_METADATA_END'; session.stdin.write(sql.encode()+b'\n\\echo VISHAR_METADATA_END\n'); session.stdin.flush(); out=[]
            while True:
                line=session.stdout.readline(); need(line!=b'')
                if line.rstrip(b'\r\n')==marker: return b''.join(out)
                out.append(line)
        try:
            snapshot=ask('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();').decode().strip()
            need(re.fullmatch(r'[0-9a-fA-F]+-[0-9a-fA-F]+-[0-9]+',snapshot))
            need(re.fullmatch(r'postgres\|postgres\|17[0-9]{4}',ask("SELECT current_user || '|' || current_database() || '|' || current_setting('server_version_num');").decode().strip()))
            need(ask('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid();').strip()==b't')
            PHASE='ledger'; ledger=ask("SELECT count(*) || '|' || max(version) || '|' || encode(sha256(convert_to(string_agg(version, ',' ORDER BY version),'UTF8')),'hex') FROM supabase_migrations.schema_migrations;").decode().strip()
            need(ledger=='|'.join(map(str,pin)))
            PHASE='metadata'; manifest=ask((ROOT/'scripts/function-manifest.sql').read_text()); aggregate=ask((ROOT/'scripts/private-crm-backup-integrity.sql').read_text()); platform=ask((ROOT/'scripts/private-crm-backup-platform.sql').read_text())
            need(manifest.count(b'\n')>100 and aggregate.count(b'\n')>10 and platform.count(b'\n')>5)
            receipt={'version':1,'project_ref':PROJECT,'source_sha':source,'local_run_id':nonce,'transfer_nonce':nonce,
              'ledger_count':pin[0],'ledger_head':pin[1],'ledger_sha256':pin[2],
              'created_at':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z'),
              'recipient_sha256':sha(recipient.encode()),'backup_kind':'supabase-postgresql-logical-vps-v1',
              'schema_manifest_sha256':sha(manifest),'aggregate_sha256':sha(aggregate),'platform_sha256':sha(platform),
              'pg_dump_version':pg_version,'age_version':age_version,'backup_script_sha256':sha(LOCAL.read_bytes()),
              'restore_script_sha256':sha((ROOT/'scripts/private-crm-local-restore.py').read_bytes()),
              'integrity_script_sha256':sha((ROOT/'scripts/private-crm-backup-integrity.sql').read_bytes()),
              'platform_script_sha256':sha((ROOT/'scripts/private-crm-backup-platform.sql').read_bytes()),
              'manifest_script_sha256':sha((ROOT/'scripts/function-manifest.sql').read_bytes()),
              'runner_script_sha256':sha(pathlib.Path(__file__).read_bytes()),'receiver_script_sha256':sha(RECEIVER.read_bytes()),
              'backup_workflow_run_id':run_id,'backup_workflow_run_attempt':1,'backup_workflow_ref':REF,
              'backup_workflow_path':WORKFLOW,'backup_workflow_head_sha':source,'upload_key_fingerprint_sha256':upload_hash,'vps_host_key_sha256':host_hash}
            if stage: receipt['stage']=stage
            PHASE='transfer'; ssh=subprocess.Popen(['/usr/bin/ssh','-F','/dev/null','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o',f'UserKnownHostsFile={known}','-o','GlobalKnownHostsFile=/dev/null','-o','HostKeyAlgorithms=ssh-ed25519','-o','IdentitiesOnly=yes','-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','ClearAllForwardings=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2','-i',str(key),f'{ssh_user}@{host}'],env=minimal,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
            enc=subprocess.Popen([str(age),'-r',recipient],env=minimal,stdin=subprocess.PIPE,stdout=ssh.stdin,stderr=subprocess.DEVNULL); ssh.stdin.close()
            with zipfile.ZipFile(enc.stdin,mode='w',compression=zipfile.ZIP_STORED,allowZip64=True) as archive:
                for name,args in (('database.dump',['pg_dump','--format=custom','--lock-wait-timeout=2s','--no-password','--snapshot='+snapshot]),('roles.sql',['pg_dumpall','--roles-only','--no-role-passwords','--no-password'])):
                    PHASE='database_dump' if name=='database.dump' else 'roles_dump'; dump=child(args,stdout=subprocess.PIPE)
                    try:
                        with archive.open(name,'w',force_zip64=True) as entry:
                            while chunk:=dump.stdout.read(1024*1024): entry.write(chunk)
                        need(dump.wait()==0)
                    finally:
                        if dump.poll() is None: dump.kill(); dump.wait()
                for name,data in (('function-manifest.tsv',manifest),('integrity.tsv',aggregate),('platform.tsv',platform),('runner-receipt.json',canonical(receipt))): archive.writestr(name,data)
            PHASE='transfer'; enc.stdin.close(); need(enc.wait()==0); need(ssh.stdout.read(64)==b'accepted\n' and ssh.wait(timeout=30)==0)
            ask('ROLLBACK;'); print('Encrypted transfer accepted')
        finally:
            db_env.pop('PGPASSWORD',None)
            for process in (enc,ssh,session):
                if process is not None and process.poll() is None: process.kill(); process.wait()
if __name__=='__main__':
    try: main()
    except BaseException:
        print('Encrypted transfer refused; phase='+PHASE,file=sys.stderr); sys.exit(1)
