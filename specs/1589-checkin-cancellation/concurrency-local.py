#!/usr/bin/env python3
"""Local-only PostgreSQL cancellation concurrency harness.

Originally executed on exact 4b260be21a7f93d89e4be8c50788759841390c1c,
Supabase CLI 2.110.0, an isolated freshly migrated stack with no seed.
The test commits synthetic fixtures across connections; destroy the
dedicated local stack after the run. Do not execute in staging or production.
The portable entry-point guards below replace the one-off local path.
"""
import argparse, hashlib, os, pathlib, re, select, subprocess, time

if not __debug__:
    raise SystemExit("Do not disable assertions")
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--checkout", type=pathlib.Path, required=True)
parser.add_argument("--expected-head", required=True)
parser.add_argument("--disposable-local-stack", action="store_true", required=True)
args = parser.parse_args()
ROOT = args.checkout.resolve()
HEAD = args.expected_head
if not re.fullmatch(r"[0-9a-f]{40}", HEAD):
    raise SystemExit("Exact immutable commit SHA required")
assert subprocess.check_output(['git','-C',str(ROOT),'rev-parse','HEAD'],text=True).strip()==HEAD
def committed_fixture(path):
    payload = subprocess.check_output(['git','-C',str(ROOT),'show',HEAD+':'+path])
    print('FIXTURE SHA256 '+hashlib.sha256(payload).hexdigest()+' '+path,flush=True)
    return payload.decode('utf-8')
manual = committed_fixture('supabase/tests/1589_lifecycle_manual_cancel_candidate.sql')
baseline = committed_fixture('supabase/tests/1589_lifecycle_cancellation_baseline.sql')
config = (ROOT/'supabase/config.toml').read_text()
matches = re.findall(r'^project_id\s*=\s*"(vishar-1589-local-[a-z0-9]+)"\s*$',config,re.M)
if len(matches)!=1 or (ROOT/'supabase/.temp/project-ref').exists():
    raise SystemExit("Fresh task-specific, unlinked local stack required")
DB = 'supabase_db_' + matches[0]
# Refuse remote TCP/SSH Docker contexts and unverified container names.
if os.environ.get('DOCKER_HOST') or os.environ.get('DOCKER_CONTEXT'):
    raise SystemExit("Unexpected Docker context override")
endpoint = subprocess.check_output(['docker','context','inspect','--format','{{.Endpoints.docker.Host}}'],text=True).strip()
if not endpoint.startswith('unix://'):
    raise SystemExit("Local Unix-socket Docker context required")
container_name = subprocess.check_output(['docker','inspect','--format','{{.Name}}',DB],text=True).strip()
if container_name != '/' + DB:
    raise SystemExit("Wrong container")
def cmd(name):
    return ['docker','exec','-i','-e','PGAPPNAME='+name,DB,'psql','-X','-qAt','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose']
def sql(q,name='cancel-1589-control'):
    p=subprocess.run(cmd(name),input=q+';\n',capture_output=True,text=True,timeout=25)
    if p.returncode: raise AssertionError(p.stderr[-3000:])
    return p.stdout.strip()
def launch(q,name):
    return subprocess.Popen(cmd(name)+['-c',"set statement_timeout='12s'; "+q],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
class Session:
    def __init__(self,name):
        self.p=subprocess.Popen(cmd(name),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0)
        self.buf=b''
    def run(self,q):
        self.p.stdin.write((q+';\n\\echo fixture_ready\n').encode());self.p.stdin.flush()
        end=time.monotonic()+15;lines=[]
        while time.monotonic()<end:
            while b'\n' in self.buf:
                line,self.buf=self.buf.split(b'\n',1)
                if line==b'fixture_ready':return '\n'.join(lines)
                lines.append(line.decode())
            ready,_,_=select.select([self.p.stdout],[],[],max(0,end-time.monotonic()))
            if not ready:break
            data=os.read(self.p.stdout.fileno(),4096)
            if not data:raise AssertionError(self.p.stderr.read().decode()[-3000:])
            self.buf+=data
        raise AssertionError('holder did not finish')
    def close(self):
        if self.p.poll() is None:self.p.terminate()
        self.p.communicate(timeout=5)
def wait_blocked(p,name):
    end=time.monotonic()+7
    while time.monotonic()<end:
        if p.poll() is not None:raise AssertionError('contender exited early '+str(p.communicate()))
        if sql("select count(*) from pg_stat_activity where application_name='"+name+"' and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0")=='1':return
        time.sleep(.08)
    raise AssertionError('no actual lock wait')
def finish(p,expected):
    out,err=p.communicate(timeout=18)
    assert p.returncode==0,(out,err)
    assert out.strip().splitlines()[-1]==expected,(out,err,expected)
def id(n,prefix='c1589000'):
    return prefix+'-0000-4000-8000-'+str(n).zfill(12)
def cancel(n,prefix='c1589000'):
    return "select public.cancel_pending_lifecycle_job_candidate('"+id(2,prefix)+"','"+id(n,prefix)+"','operator_requested')->>'outcome'"
def auth(prefix='c1589000'):
    return "select set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\""+id(21,prefix)+"\"}',true); set local role authenticated;"
service="select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true);"
def execute(n,prefix='c1589000'):
    return "select crm_private.execute_client_lifecycle_job('"+id(n,prefix)+"')"
def count_artifacts(n,prefix='c1589000'):
    job=id(n,prefix)
    return sql("select (select count(*) from public.email_messages where automation_job_id='"+job+"')||','||(select count(*) from crm_private.lifecycle_whatsapp_payloads where automation_job_id='"+job+"')||','||(select count(*) from crm_private.lifecycle_instagram_payloads where automation_job_id='"+job+"')")
def assert_ledger(expected, applied):
    if expected != applied:
        raise SystemExit(f"Exact migration ledger mismatch: "
                         f"{len(set(expected) - set(applied))} missing, "
                         f"{len(set(applied) - set(expected))} unexpected")

def verify_schema():
    # Bind actual migrated schema to the same immutable tree as fixtures.
    if subprocess.check_output(
        ['git', '-C', str(ROOT), 'status', '--porcelain=v1', '-z',
         '--untracked-files=all', '--ignored=matching', '--', 'supabase/migrations/'],
        text=True,
    ):
        raise SystemExit("Migration checkout has noncommitted migration files")
    paths = subprocess.check_output(
        ['git', '-C', str(ROOT), 'ls-tree', '-rz', '--name-only', HEAD,
         '--', 'supabase/migrations/'], text=True,
    ).split("\0")
    filenames = [p for p in paths if p]
    names = [re.fullmatch(r"supabase/migrations/(\d{4}|\d{14})_[^/]+\.sql", p) for p in filenames]
    if not names or any(m is None for m in names):
        raise SystemExit("Unexpected committed migration files")
    versions = sorted(m.group(1) for m in names)
    if len(set(versions)) != len(versions):
        raise SystemExit("Duplicate migration versions in committed ledger")
    applied = sql("select version from supabase_migrations.schema_migrations "
                  'order by version collate "C"').splitlines()
    assert_ledger(versions, applied)
    # Negative control does not mutate the database.
    try:
        assert_ledger(versions, applied[:-1])
    except SystemExit as exc:
        assert "Exact migration ledger mismatch" in str(exc)
        print("PASS ledger negative control: missing version rejected", flush=True)
    else:
        raise AssertionError("Ledger mismatch accepted")
    digest = hashlib.sha256(("\n".join(applied) + "\n").encode()).hexdigest()
    print(f"SCHEMA LEDGER: {HEAD} {len(applied)} SHA256 {digest}", flush=True)
    for signature in (
        'crm_private.execute_client_lifecycle_job(uuid)',
        'public.service_run_automation_tick(integer)',
        'public.service_set_gmail_integration(uuid,text,text,text[])',
    ):
        digest = sql("select md5(pg_get_functiondef(to_regprocedure('" + signature + "')))")
        if not re.fullmatch(r"[0-9a-f]{32}", digest):
            raise SystemExit("Missing required database function: " + signature)
        print(f"SCHEMA DEFINITION: {signature} MD5 {digest}", flush=True)

assert sql("select current_database()||'|'||(select count(*) from public.clients)||'|'||(select count(*) from public.sessions)")=='postgres|0|0'
assert sql("select to_regclass('crm_private.lifecycle_manual_cancel_candidate') is null")=='t'
verify_schema()
definition=manual[manual.index('-- A session/purpose'):manual.index('insert into public.workspaces')]
fixtures=manual[manual.index('insert into public.workspaces'):manual.index('create function pg_temp.as_cancel_profile')]
positive=baseline[baseline.index('-- Positive control'):baseline.index('-- Assert the guard')]
second=fixtures.replace('c1589000','c1589100').replace('cancel-baseline','cancel-race').replace('cancel-manager','cancel-race-manager').replace('cancel-reader','cancel-race-reader')
# Exercise the migration-shaped privilege boundary independently before the
# legacy test-only primitives are installed. All SQL rolls back; the original
# 17 scenarios then use the existing exact fixture without grant changes.
import importlib.util
promotion_path='specs/1589-checkin-cancellation/promotion-candidate.py'
promotion_source=committed_fixture(promotion_path)
promotion_spec=importlib.util.spec_from_loader('promotion_candidate',loader=None)
promotion_module=importlib.util.module_from_spec(promotion_spec)
exec(compile(promotion_source,promotion_path,'exec'),promotion_module.__dict__)
# The installed browser API has its own canonical pgTAP test. Preserve the
# historical rollback probe in a distinct temporary public function name.
if sql("select to_regprocedure('public.manage_scheduled_checkin_cancellation("+promotion_module.SIGNATURE+")') is not null")=='t':
    promotion_module.ENDPOINT='manage_scheduled_checkin_cancellation_candidate_test'
promoted=promotion_module.render(definition)
endpoint='public.'+promotion_module.ENDPOINT
signature=promotion_module.SIGNATURE
for name,signature_old in promotion_module.LEGACY.items():
    assert f'public.{name}(' not in promoted
acl_checks=[]
for name,signature_old in promotion_module.LEGACY.items():
    acl_checks.append(f"to_regprocedure('public.{name}({signature_old})') is null")
    for role in ('anon','authenticated','service_role'):
        acl_checks.append(f"not has_function_privilege('{role}','crm_private.{name}({signature_old})','execute')")
for role in ('anon','service_role'):
    acl_checks.append(f"not has_function_privilege('{role}','{endpoint}({signature})','execute')")
acl_checks.append(f"has_function_privilege('authenticated','{endpoint}({signature})','execute')")
for role in ('anon','authenticated','service_role'):
    acl_checks.append(f"not has_function_privilege('{role}','crm_private.lifecycle_cancel_admitted_core_candidate(uuid,uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)','execute')")

for table in ('lifecycle_manual_cancel_candidate','lifecycle_cancel_operation_candidate','lifecycle_cancel_attempt_binding_candidate','lifecycle_cancel_admission_candidate','lifecycle_schedule_generation_candidate','lifecycle_checkin_plugin_grant_candidate'):
    for role in ('anon','authenticated','service_role'):
        for privilege in ('select','insert','update','delete'):
            acl_checks.append(f"not has_table_privilege('{role}','crm_private.{table}','{privilege}')")
# Same synthetic source/artist as existing fixture. No provider or actual
# customer is contacted. The public operation must work with legacy denied.
promotion_checks=f"""
select case when {' and '.join(acl_checks)} then 'ACL_OK' else 'ACL_FAILED' end;
{auth()}
select set_config('test.promoted_rev',{endpoint}('{id(2)}','{id(6)}','{id(11)}','observe')->>'currentRevision',true);
select {endpoint}('{id(2)}','{id(6)}','{id(11)}','recover',0,'{id(81)}',current_setting('test.promoted_rev'))->>'outcome';
select {endpoint}('{id(2)}','{id(6)}','{id(11)}','prepare',1,'{id(81)}',current_setting('test.promoted_rev'),'{id(91)}')->>'outcome';
select {endpoint}('{id(2)}','{id(6)}','{id(11)}','cancel',1,'{id(81)}',current_setting('test.promoted_rev'),'{id(91)}')->>'outcome';
select {endpoint}('{id(2)}','{id(6)}','{id(11)}','cancel',1,'{id(81)}',current_setting('test.promoted_rev'),'{id(91)}')->>'outcome';
reset role;
select count(*) from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='{id(11)}';
"""
promotion_result=sql("begin; "+promoted+fixtures+promotion_checks+"rollback").splitlines()
assert 'ACL_OK' in promotion_result,promotion_result
assert promotion_result[-5:]==['admitted','prepared','cancelled','cancelled','1'],promotion_result[-8:]
assert sql("select to_regprocedure('"+endpoint+"("+signature+")') is null")=='t'
assert sql("select count(*) from public.clients")=='0'
print('PASS promotion boundary: only fenced public endpoint callable, legacy helpers private, 72 storage ACL checks, one exact cancellation audit; rollback',flush=True)

sql("begin; "+definition+fixtures+positive+second+"commit")
sql("begin; "+service+"set local role service_role; select public.service_set_gmail_integration('"+id(2)+"','google_gmail_cancel_control','cancel-control-sender@example.test',array['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send']::text[]); commit")
print('FIXTURES: exact candidate functions, isolated migrated database, synthetic clients only',flush=True)
holder=Session('cancel-1589-holder')
contender=None
try:
    result=holder.run("begin; set local statement_timeout='12s'; "+auth()+cancel(10))
    assert result.splitlines()[-1]=='cancelled',result
    contender=launch("begin; "+service+execute(10)+"; commit",'cancel-1589-executor-wait')
    wait_blocked(contender,'cancel-1589-executor-wait')
    holder.run('commit')
    finish(contender,'skipped')
    assert count_artifacts(10)=='0,0,0'
    print('PASS 1 cancel first: real executor waited on job row, then skipped; artifacts 0/0/0',flush=True)

    result=holder.run("begin; set local statement_timeout='12s'; "+service+execute(36))
    assert result.splitlines()[-1]=='queued',result
    contender=launch("begin; "+auth()+cancel(36)+"; commit",'cancel-1589-operator-wait')
    wait_blocked(contender,'cancel-1589-operator-wait')
    holder.run('commit')
    finish(contender,'too_late_or_uncertain')
    assert count_artifacts(36)=='1,0,0'
    assert sql("select count(*) from public.integration_outbox o join public.email_messages m on o.email_message_id=m.id where m.automation_job_id='"+id(36)+"' and o.kind='approved_email' and o.status='pending'")=='1'
    print('PASS 2 executor first: cancel waited and refused; exactly one queued email, no provider call',flush=True)

    prefix='c1589100'
    sql("insert into public.automation_rules (id,artist_id,name,trigger_event_type,action_type,action_title,action_priority,schedule_anchor,anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,is_enabled) values ('"+id(51,prefix)+"','"+id(2,prefix)+"','Replacement race rule','appointment.scheduled','send_client_message','Replacement race rule','normal','session_end',1440,'tattoo_session','post_session_checkin','email','en',true)")
    result=holder.run("begin; set local statement_timeout='12s'; "+auth(prefix)+cancel(10,prefix))
    assert result.splitlines()[-1]=='cancelled',result
    contender=launch("begin; "+service+"set local role service_role; select * from public.service_run_automation_tick(500); commit",'cancel-1589-tick-contention')
    out,err=contender.communicate(timeout=18)
    assert contender.returncode!=0 and '40001' in err and 'lifecycle occurrence decision busy' in err,(out,err)
    holder.run('commit')
    sql("begin; "+service+"set local role service_role; select * from public.service_run_automation_tick(500); select * from public.service_run_automation_tick(500); commit")
    assert sql("select count(*) from public.automation_jobs where session_id='"+id(5,prefix)+"' and message_purpose='post_session_checkin' and status<>'cancelled'")=='0'
    assert sql("select count(*) from public.automation_jobs where rule_id='"+id(51,prefix)+"' and session_id='"+id(5,prefix)+"' and status='cancelled'")=='1'
    assert sql("select count(*) from public.automation_jobs where rule_id='"+id(51,prefix)+"' and session_id='"+id(6,prefix)+"' and status='pending'")=='1'
    assert sql("select count(*) from public.email_messages m join public.automation_jobs j on j.id=m.automation_job_id where j.session_id='"+id(5,prefix)+"'")=='0'
    print('PASS 3 materialization contention: 40001 before commit, retry fences replacement rule, other session pending',flush=True)

    # Committed reserve -> expiry -> new operator. Use a future session so
    # the existing due-message executor controls remain independent.
    def receipt(action, revision=None, operation=None, actor_number=21):
        params = ["'"+id(2)+"'", "'"+id(6)+"'", "'"+id(11)+"'", "'"+action+"'",
                  "null" if revision is None else "'"+revision+"'",
                  "null" if operation is None else "'"+operation+"'"]
        return ("select public.lifecycle_cancel_operation_candidate("+",".join(params)+")::text")
    def as_actor(number):
        return ("select set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\""+
                id(number)+"\"}',true); set local role authenticated;")
    def receipt_call(action, revision=None, operation=None, actor_number=21):
        import json
        output=sql("begin; "+as_actor(actor_number)+receipt(action,revision,operation)+"; commit")
        return json.loads(output.splitlines()[-1])
    import json
    observed=receipt_call('observe')
    assert observed['outcome']=='observed' and observed['can_cancel'] is True,observed
    revision=observed['revision']
    first=receipt_call('prepare',revision)
    assert first['outcome']=='prepared',first
    original=first['operation_id']
    other=receipt_call('observe',actor_number=23)
    assert other['outcome']=='unsettled' and other.get('operation_id') is None,other
    sql("update crm_private.lifecycle_cancel_operation_candidate set created_at=clock_timestamp()-interval '16 minutes' where operation_id='"+original+"'")
    sql("update public.artist_memberships set is_active=false where artist_id='"+id(2)+"' and profile_id='"+id(21)+"'")
    expired=receipt_call('observe',actor_number=23)
    assert expired['can_cancel'] is True and expired.get('operation_id') is None,expired
    assert sql("select outcome is null from crm_private.lifecycle_cancel_operation_candidate where operation_id='"+original+"'")=='t'
    # Restore the old operator only to prove that the old request is fenced
    # even with valid access. No stale identity bypass can account for this.
    sql("update public.artist_memberships set is_active=true where artist_id='"+id(2)+"' and profile_id='"+id(21)+"'")
    prepared=holder.run("begin; set local statement_timeout='12s'; "+as_actor(23)+receipt('prepare',expired['revision']))
    replacement=json.loads(prepared.splitlines()[-1])
    assert replacement['outcome']=='prepared' and replacement['operation_id']!=original,replacement
    contender=launch("begin; "+as_actor(21)+receipt('cancel',revision,original)+"; commit",'cancel-1589-expired-contender')
    out,err=contender.communicate(timeout=18)
    assert contender.returncode==0,(out,err)
    assert json.loads(out.strip().splitlines()[-1])['outcome']=='too_late_or_uncertain',(out,err)
    holder.run('commit')
    late=receipt_call('cancel',revision,original)
    assert late['outcome']=='abandoned',late
    assert sql("select status::text from public.automation_jobs where id='"+id(11)+"'")=='pending'
    fresh=receipt_call('cancel',replacement['revision'],replacement['operation_id'],actor_number=23)
    assert fresh['outcome']=='cancelled',fresh
    assert receipt_call('cancel',replacement['revision'],replacement['operation_id'],actor_number=23)==fresh
    assert sql("select count(*) from public.activity_log where artist_id='"+id(2)+"' and event_type='automation.job_cancelled' and metadata->>'job_id'='"+id(11)+"'")=='1'
    assert count_artifacts(11)=='0,0,0'
    print('PASS 4 expired reservation: second manager commits fresh operation; old concurrent request refuses then replays abandoned; one audit, no artifacts',flush=True)

    # Fresh committed prepare with deliberately discarded response. Use a
    # separate synthetic artist/session from the already-cancelled controls.
    # Use a third independent fixture copy without altering earlier cases.
    third='c1589200'
    third_fixtures=fixtures.replace('c1589000',third).replace('cancel-baseline','cancel-lost-reply').replace('cancel-manager','cancel-lost-manager').replace('cancel-reader','cancel-lost-reader')
    sql("begin; "+third_fixtures+"commit")
    def bound_actor(number):
        return ("select set_config('request.jwt.claims','{\"role\":\"authenticated\",\"sub\":\""+
                id(number,third)+"\"}',true); set local role authenticated;")
    def bound(action, attempt, original, current=None, refresh=None):
        values=[id(2,third),id(6,third),id(11,third),action,attempt,original,current,refresh]
        return "select public.lifecycle_cancel_bound_attempt_candidate("+",".join("null" if v is None else "'"+v+"'" for v in values)+")::text"
    def bound_call(action,attempt,original,current=None,refresh=None,actor_number=21):
        response=sql("begin; "+bound_actor(actor_number)+bound(action,attempt,original,current,refresh)+"; commit")
        return json.loads(response.splitlines()[-1])
    def bound_observation(actor_number=21):
        response=sql("begin; "+bound_actor(actor_number)+"select public.lifecycle_cancel_bound_observation_candidate('"+id(2,third)+"','"+id(6,third)+"','"+id(11,third)+"')::text; commit")
        return json.loads(response.splitlines()[-1])
    initial=bound_observation()
    assert initial['recovery']=='clear' and initial['can_cancel'] is True,initial
    original=initial['revision']
    attempt=id(61,third); challenge=id(62,third)
    # Hold the prepare transaction open while a different connection tries
    # reconciliation; the uncommitted mapping must not authorize anything.
    prepared=holder.run("begin; set local statement_timeout='12s'; "+bound_actor(21)+bound('prepare',attempt,original))
    assert json.loads(prepared.splitlines()[-1])['outcome']=='prepared'
    assert bound_call('reconcile',attempt,original,original,challenge)['outcome']=='still_uncertain'
    during=bound_observation()
    assert during=={'recovery':'unavailable','can_cancel':False},during
    holder.run('commit')
    # Deliberately do not consume the server reservation identifier.
    del prepared
    remounted=bound_observation()
    assert remounted=={'recovery':'pending','can_cancel':False,'revision':original,'client_attempt_id':attempt,'original_revision':original,'artist_id':id(2,third),'session_id':id(6,third),'job_id':id(11,third)},remounted
    other=bound_observation(23)
    assert other=={'recovery':'unavailable','can_cancel':False,'revision':original},other
    assert bound_call('prepare',attempt,original)['outcome']=='still_uncertain'
    assert bound_call('reconcile',attempt,original,original,challenge,actor_number=23)['outcome']=='still_uncertain'
    assert bound_call('reconcile',attempt,'wrong-revision',original,challenge)['outcome']=='still_uncertain'
    recovered=bound_call('reconcile',attempt,original,original,challenge)
    assert recovered=={'outcome':'safe_to_confirm_again','artist_id':id(2,third),'session_id':id(6,third),'job_id':id(11,third),'client_attempt_id':attempt,'revision':original,'current_revision':original,'refresh_id':challenge},recovered
    assert bound_call('cancel',attempt,original)['outcome']=='abandoned'
    settled=bound_observation()
    assert settled['recovery']=='clear' and settled['can_cancel'] is True and 'client_attempt_id' not in settled,settled
    assert sql("select count(*) from crm_private.lifecycle_cancel_operation_candidate where job_id='"+id(11,third)+"'")=='1'
    assert sql("select count(*) from crm_private.lifecycle_cancel_attempt_binding_candidate where job_id='"+id(11,third)+"'")=='1'
    assert sql("select status::text from public.automation_jobs where id='"+id(11,third)+"'")=='pending'
    assert sql("select count(*) from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='"+id(11,third)+"'")=='0'
    assert count_artifacts(11,third)=='0,0,0'
    print('PASS 5 lost prepare reply/remount: uncommitted mapping stays uncertain, committed attempt restored to own actor only, recovers once, late cancel fenced, no artifacts',flush=True)

    # Actual bound-adapter takeover, after the independent lost-reply case.
    old_attempt=id(64,third); replacement_attempt=id(65,third)
    assert bound_call('prepare',old_attempt,original)['outcome']=='prepared'
    sql("update crm_private.lifecycle_cancel_operation_candidate o set created_at=clock_timestamp()-interval '16 minutes' from crm_private.lifecycle_cancel_attempt_binding_candidate b where b.operation_id=o.operation_id and b.actor_id='"+id(21,third)+"' and b.client_attempt_id='"+old_attempt+"'")
    assert bound_observation()['client_attempt_id']==old_attempt
    expired=bound_observation(23)
    assert expired['recovery']=='clear' and expired['can_cancel'] is True and 'client_attempt_id' not in expired,expired
    # Commit replacement in a separate transaction; a delayed old request
    # arriving during that transaction cannot cross the same job lock.
    replacement=holder.run("begin; set local statement_timeout='12s'; "+bound_actor(23)+bound('prepare',replacement_attempt,original))
    assert json.loads(replacement.splitlines()[-1])['outcome']=='prepared'
    assert bound_call('cancel',old_attempt,original)['outcome']=='still_uncertain'
    holder.run('commit')
    assert bound_call('cancel',old_attempt,original)['outcome']=='abandoned'
    assert bound_call('reconcile',old_attempt,original,original,id(66,third))['outcome']=='still_uncertain'
    assert bound_call('prepare',old_attempt,original)['outcome']=='still_uncertain'
    assert bound_observation(23)['client_attempt_id']==replacement_attempt
    assert sql("select count(*) from crm_private.lifecycle_cancel_operation_candidate where job_id='"+id(11,third)+"' and outcome is null")=='1'
    assert sql("select status::text from public.automation_jobs where id='"+id(11,third)+"'")=='pending'
    assert bound_call('reconcile',replacement_attempt,original,original,id(67,third),actor_number=23)['outcome']=='safe_to_confirm_again'
    assert sql("select count(*) from crm_private.lifecycle_cancel_operation_candidate where job_id='"+id(11,third)+"' and outcome is null")=='0'
    assert sql("select count(*) from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='"+id(11,third)+"'")=='0'
    assert count_artifacts(11,third)=='0,0,0'
    print('PASS 6 bound takeover: expired original fenced before and after replacement commit; exact new binding, zero artifacts',flush=True)

    # Real row/advisory contention against an independently committed
    # predecessor in the same planned block. No provider or live records.
    prior=id(71,third); later=id(72,third)
    def insert_day(new_id, days):
        return ("insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status) "
                "select '"+new_id+"',artist_id,client_id,project_id,appointment_type,start_at+interval '"+str(days)+" days',end_at+interval '"+str(days)+" days','confirmed' "
                "from public.sessions where id='"+id(6,third)+"'")
    sql(insert_day(prior,-1))
    before=bound_observation()
    assert before['can_cancel'] is True and before['revision']!=original,before
    block_attempt=id(70,third)
    assert bound_call('prepare',block_attempt,before['revision'])['outcome']=='prepared'
    # Existing booking/reschedule path owns the artist schedule lock.
    holder.run("begin; set local statement_timeout='12s'; select pg_advisory_xact_lock(hashtextextended('crm:artist-schedule:'||'"+id(2,third)+"',0))")
    assert bound_observation()=={'recovery':'unavailable','can_cancel':False}
    assert bound_call('cancel',block_attempt,before['revision'])['outcome']=='still_uncertain'
    holder.run('commit')
    # A member can be locked by a status/completion edit independently.
    holder.run("begin; set local statement_timeout='12s'; select id from public.sessions where id='"+prior+"' for update")
    assert bound_call('cancel',block_attempt,before['revision'])['outcome']=='still_uncertain'
    holder.run('commit')
    assert bound_observation()['client_attempt_id']==block_attempt
    sql(insert_day(later,1))
    after=bound_observation()
    assert after['revision']!=before['revision'] and after['can_cancel'] is False,after
    assert bound_call('cancel',block_attempt,before['revision'])['outcome']=='stale_revision'
    refused=bound_observation()
    assert refused['recovery']=='clear' and refused['can_cancel'] is False,refused
    assert bound_call('prepare',id(74,third),refused['revision'])['outcome']=='still_uncertain'
    assert sql("select status::text from public.automation_jobs where id='"+id(11,third)+"'")=='pending'
    assert sql("select count(*) from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='"+id(11,third)+"'")=='0'
    assert count_artifacts(11,third)=='0,0,0'
    print('PASS 7 block-aware cancellation: artist schedule and member row contention refuse, appended final day fences stale attempt, zero artifacts',flush=True)

    # A truly unseen A-B-A across committed transactions. The visible
    # canonical block snapshot returns byte-identically to A, but the
    # generation must invalidate the already prepared bound attempt.
    def move_later(days):
        return ("update public.sessions set start_at=start_at+interval '"+str(days)+" days',"
                "end_at=end_at+interval '"+str(days)+" days' where id='"+later+"'")
    def schedule_generation():
        return int(sql("select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='"+id(2,third)+"'"))
    def block_members():
        return sql("select crm_private.lifecycle_email_members('"+id(6,third)+"','post_session_checkin')::text")
    sql(move_later(8))
    aba_before=bound_observation()
    assert aba_before['can_cancel'] is True,aba_before
    aba_members=block_members(); aba_generation=schedule_generation()
    aba_attempt=id(75,third)
    assert bound_call('prepare',aba_attempt,aba_before['revision'])['outcome']=='prepared'
    # Independent writer holding generation row must not be waited on by
    # the cancel/read path while it already owns a job/session lock.
    holder.run("begin; set local statement_timeout='12s'; select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='"+id(2,third)+"' for update")
    assert bound_observation()=={'recovery':'unavailable','can_cancel':False}
    assert bound_call('cancel',aba_attempt,aba_before['revision'])['outcome']=='still_uncertain'
    holder.run('commit')
    assert schedule_generation()==aba_generation
    assert bound_observation()['revision']==aba_before['revision']
    sql(move_later(-8))
    sql(move_later(8))
    assert block_members()==aba_members
    assert schedule_generation()==aba_generation+2
    assert bound_observation()['revision']!=aba_before['revision']
    assert bound_call('cancel',aba_attempt,aba_before['revision'])['outcome']=='stale_revision'
    assert bound_observation()['can_cancel'] is True
    assert sql("select status::text from public.automation_jobs where id='"+id(11,third)+"'")=='pending'
    assert sql("select count(*) from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='"+id(11,third)+"'")=='0'
    assert count_artifacts(11,third)=='0,0,0'
    print('PASS 8 schedule generation: lock contention refuses, committed exact ABA cannot revive old confirmation, zero artifacts',flush=True)
    # Writers already holding different session rows must not block on
    # the coarse generation and create a new lock-order cycle. Failure
    # is explicit 40001, not a deadlock or a statement timeout. Retry is
    # a new transaction; the failed edit and counter must roll back.
    def shift_session(session_id, steps):
        # Real booking validation only accepts five-minute increments.
        minutes = steps * 5
        return ("update public.sessions set start_at=start_at+interval '"+str(minutes)+" minutes',"
                "end_at=end_at+interval '"+str(minutes)+" minutes' where id='"+session_id+"'")
    def session_start(session_id):
        return sql("select start_at::text from public.sessions where id='"+session_id+"'")
    def generation_for(artist_id):
        return int(sql("select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='"+artist_id+"'"))
    def refused_writer(process):
        out,err=process.communicate(timeout=18)
        assert process.returncode!=0 and '40001' in err and 'lifecycle schedule generation busy' in err,(out,err)
        assert '40P01' not in err and '57014' not in err,(out,err)
    before_gen=schedule_generation()
    before_later=session_start(later)
    holder.run("begin; set local statement_timeout='12s'; "+shift_session(prior,1))
    contender=launch("begin; "+shift_session(later,2)+"; commit",'cancel-1589-writer-conflict')
    refused_writer(contender)
    assert session_start(later)==before_later
    holder.run(shift_session(later,1))
    holder.run('commit')
    assert schedule_generation()==before_gen+2
    sql(shift_session(later,2))
    assert schedule_generation()==before_gen+3
    print('PASS 9 writer/writer: explicit 40001, failed write rolled back, holder and retry committed',flush=True)

    # A timezone writer and a session writer can take different base
    # locks. A reader holding the counter also must not block a writer.
    artist=id(2,third)
    tz_before=sql("select timezone from public.artists where id='"+artist+"'")
    assert tz_before!='UTC'
    before_gen=schedule_generation()
    holder.run("begin; set local statement_timeout='12s'; update public.artists set timezone='UTC' where id='"+artist+"'")
    contender=launch("begin; "+shift_session(prior,1)+"; commit",'cancel-1589-timezone-conflict')
    refused_writer(contender)
    holder.run(shift_session(prior,1))
    holder.run('commit')
    sql("update public.artists set timezone='Europe/London' where id='"+artist+"'")
    assert schedule_generation()==before_gen+3
    holder.run("begin; set local statement_timeout='12s'; select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='"+artist+"' for share")
    contender=launch("begin; "+shift_session(later,1)+"; commit",'cancel-1589-reader-writer-conflict')
    refused_writer(contender)
    holder.run('commit')
    assert schedule_generation()==before_gen+3
    sql(shift_session(later,1))
    assert schedule_generation()==before_gen+4
    print('PASS 10 timezone and reader contention: writer refused without blocking, retry commits',flush=True)

    # Opposite artist order across statements must roll back the whole
    # losing transaction, including its first artist's generation.
    other_artist=id(2,'c1589100'); other_session=id(6,'c1589100')
    a_before=schedule_generation(); b_before=generation_for(other_artist)
    other_start=session_start(other_session)
    prior_start=session_start(prior)
    # Use distinct session rows for artist A: otherwise the contender
    # waits on the holder's base tuple before the generation trigger runs.
    assert prior != later
    holder.run("begin; set local statement_timeout='12s'; "+shift_session(later,1))
    contender=launch("begin; "+shift_session(other_session,1)+"; "+shift_session(prior,1)+"; commit",'cancel-1589-multi-artist-conflict')
    refused_writer(contender)
    assert session_start(other_session)==other_start
    assert session_start(prior)==prior_start
    assert generation_for(other_artist)==b_before
    holder.run(shift_session(other_session,1))
    holder.run('commit')
    assert schedule_generation()==a_before+1
    assert generation_for(other_artist)==b_before+1
    print('PASS 11 opposite artist order: losing transaction rolled back both edits, no new deadlock',flush=True)
    # Product reschedule RPC with an authorized synthetic manager. A
    # separate reader holds the generation row, not the appointment row.
    # The rejected call must not alter time, version, audit or outbox.
    writer=id(90,third)
    artist_id=id(2,third)
    sql(f"""begin;
      insert into auth.users(id,email) values ('{writer}','cancel-schedule-writer@example.test');
      insert into public.profiles(id,email,display_name,role,is_active) values
      ('{writer}','cancel-schedule-writer@example.test','Synthetic Schedule Writer','booking_manager',true);
      insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active,grant_source) values
      ('{writer}','{artist_id}','manager',false,false,true,false,true,'explicit');
      commit""")
    def writer_state():
        return sql(f"""select jsonb_build_object('start',s.start_at,'end',s.end_at,'version',s.calendar_version,
          'audit',(select count(*) from public.activity_log where session_id=s.id and event_type='appointment.rescheduled'),
          'outbox',(select count(*) from public.integration_outbox where session_id=s.id))::text
          from public.sessions s where s.id='{later}'""")
    original_state=json.loads(writer_state())
    writer_revision=schedule_generation()
    target_start=sql(f"select (start_at+interval '40 days')::text from public.sessions where id='{later}'")
    target_end=sql(f"select (end_at+interval '40 days')::text from public.sessions where id='{later}'")
    claims=json.dumps({'role':'authenticated','sub':writer})
    write_rpc=f"select set_config('request.jwt.claims','{claims}',true); set local role authenticated; select public.reschedule_appointment('{later}','{target_start}','{target_end}')->>'changed'"
    holder.run(f"begin; set local statement_timeout='12s'; select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='{artist_id}' for share")
    contender=launch('begin; '+write_rpc+'; commit','cancel-1589-product-reschedule')
    refused_writer(contender)
    assert json.loads(writer_state())==original_state
    holder.run('commit')
    assert schedule_generation()==writer_revision
    assert sql('begin; '+write_rpc+'; commit').splitlines()[-1]=='true'
    updated_state=json.loads(writer_state())
    assert updated_state['version']==original_state['version']+1
    assert updated_state['audit']==original_state['audit']+1
    assert updated_state['outbox']==original_state['outbox']+1
    assert schedule_generation()==writer_revision+1
    assert sql('begin; '+write_rpc+'; commit').splitlines()[-1]=='false'
    assert json.loads(writer_state())==updated_state
    assert schedule_generation()==writer_revision+1
    print('PASS 12 protected reschedule: conflict rolls back, fresh retry commits exactly once, identical replay no-op',flush=True)
    # The real automation tick auto-completes ended tattoos before
    # materializing jobs. A disabled aftercare rule satisfies the existing
    # completion predicate without enabling an outbound message rule.
    # All records and provider artifacts remain in the disposable DB.
    tick_session=id(91,third); tick_rule=id(92,third)
    sql(f"""begin;
      insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
      values ('{tick_session}','{artist_id}','{id(3,third)}','{id(4,third)}','tattoo_session',
        date_trunc('hour',now())-interval '6 hours',date_trunc('hour',now())-interval '2 hours','confirmed');
      insert into public.automation_rules(id,artist_id,name,trigger_event_type,action_type,action_title,action_priority,
        schedule_anchor,anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,is_enabled)
      values ('{tick_rule}','{artist_id}','Synthetic disabled aftercare','appointment.scheduled','send_client_message',
        'Synthetic disabled aftercare','normal','session_end',0,'tattoo_session','post_session_aftercare','email','en',false);
      commit""")
    def tick_state():
        return json.loads(sql(f"""select jsonb_build_object('status',s.status,'version',s.calendar_version,
          'audit',(select count(*) from public.activity_log where session_id=s.id and event_type='appointment.status_changed' and metadata->>'completion_source'='scheduled_end'),
          'calendar',(select count(*) from public.integration_outbox where session_id=s.id and kind in ('calendar_create','calendar_update')))::text
          from public.sessions s where s.id='{tick_session}'"""))
    before_tick=tick_state(); tick_generation=schedule_generation()
    assert before_tick['status']=='confirmed' and before_tick['audit']==0
    # Use the actual cancellation observation, not a mocked generation lock.
    observed=holder.run("begin; set local statement_timeout='12s'; "+bound_actor(21)+
        f"select public.lifecycle_cancel_bound_observation_candidate('{artist_id}','{id(6,third)}','{id(11,third)}')::text")
    assert json.loads(observed.splitlines()[-1])['can_cancel'] is True,observed
    tick_rpc='begin; '+service+'set local role service_role; select * from public.service_run_automation_tick(100); commit'
    contender=launch(tick_rpc,'cancel-1589-tick-generation-conflict')
    refused_writer(contender)
    assert tick_state()==before_tick
    holder.run('commit')
    assert schedule_generation()==tick_generation
    sql(tick_rpc)
    after_tick=tick_state()
    assert after_tick['status']=='completed'
    assert after_tick['version']==before_tick['version']+1
    assert after_tick['audit']==before_tick['audit']+1
    # The canonical calendar eligibility helper permits only confirmed
    # sessions (0004); auto-completion must not create a new Calendar job.
    assert sql("select public.session_is_calendar_eligible('completed'::public.session_status)")=="f"
    assert after_tick['calendar']==before_tick['calendar'],(before_tick,after_tick)
    assert schedule_generation()==tick_generation+1
    sql(tick_rpc)
    assert tick_state()==after_tick and schedule_generation()==tick_generation+1
    print('PASS 13 automation tick: cancellation read fences completion; failed tick rolls back, next tick completes once',flush=True)
    # Admission recovery/prepare uses the same real occurrence lock. Fresh
    # synthetic artist and session avoid interfering with prior race cases.
    fourth='c1589400'
    fourth_fixtures=fixtures.replace('c1589000',fourth).replace('cancel-baseline','cancel-admission').replace('cancel-manager','cancel-admission-manager').replace('cancel-reader','cancel-admission-reader')
    sql("begin; "+fourth_fixtures+"commit")
    def admitted(action,gen=None,challenge=None,revision=None,attempt=None,current_gen=None,current_challenge=None,current_rev=None,refresh=None,actor_num=21):
        def lit(v):
            if v is None:return 'null'
            if isinstance(v,int):return str(v)
            # Only internally generated fixture UUIDs and observed revision.
            return "'"+str(v).replace("'","''")+"'"
        claims=json.dumps({'role':'authenticated','sub':id(actor_num,fourth)})
        args=[id(2,fourth),id(6,fourth),id(11,fourth),action,gen,challenge,revision,attempt,current_gen,current_challenge,current_rev,refresh]
        return f"select set_config('request.jwt.claims','{claims}',true); set local role authenticated; select public.lifecycle_cancel_admitted_candidate({','.join(map(lit,args))})::text"
    def arun(*args,**kw):
        return json.loads(sql('begin; '+admitted(*args,**kw)+'; commit').splitlines()[-1])
    def ahold(*args,**kw):
        return json.loads(holder.run("begin; set local statement_timeout='12s'; "+admitted(*args,**kw)).splitlines()[-1])
    rev=arun('observe')['currentRevision']
    ch1=id(81,fourth);ch2=id(82,fourth);op1=id(91,fourth);op2=id(92,fourth)
    assert arun('recover',0,ch1,rev)['generation']==1
    r=ahold('recover',1,ch2,rev)
    assert r['generation']==2
    # Competing connection tries the retired request before recovery commits.
    # NOWAIT refuses instead of waiting or creating a competing reservation.
    assert arun('prepare',1,ch1,rev,op1)['outcome']=='unavailable'
    holder.run('commit')
    assert arun('prepare',1,ch1,rev,op1)['outcome']=='unavailable'
    retired=arun('reconcile',1,ch1,rev,op1,2,ch2,rev,id(95,fourth))
    assert retired['outcome']=='retired_admission' and retired['currentAdmission']['generation']==2
    assert retired['retiredAttempt']['operationId']==op1
    assert count_artifacts(11,fourth)=='0,0,0'
    print('PASS 14 recovery first: real concurrent and delayed old prepare refuse, exact retired receipt',flush=True)
    p=ahold('prepare',2,ch2,rev,op2)
    assert p['outcome']=='prepared'
    assert arun('recover',2,id(83,fourth),rev)['outcome']=='unavailable'
    holder.run('commit')
    restored=arun('recover',2,id(83,fourth),rev)
    assert restored['outcome']=='pending' and restored['originalAttempt']['operationId']==op2
    assert arun('observe')['originalAttempt']==restored['originalAttempt']
    assert 'originalAttempt' not in arun('observe',actor_num=23)
    assert 'settlement' not in arun('observe',2,ch2,rev,op2)
    assert arun('recover',0,id(84,fourth),rev,actor_num=23)=={'outcome':'unavailable'}
    assert arun('cancel',2,ch2,rev,op2,actor_num=23)=={'outcome':'unavailable'}
    assert arun('cancel',2,ch2,rev,op2)['outcome']=='cancelled'
    assert arun('cancel',2,ch2,rev,op2)['outcome']=='cancelled'
    terminal=arun('observe',2,ch2,rev,op2)
    assert terminal['settlement']['outcome']=='cancelled' and terminal['settlement']['operationId']==op2
    assert 'settlement' not in arun('observe',2,ch2,rev,op2,actor_num=23)
    assert 'settlement' not in arun('observe')
    assert count_artifacts(11,fourth)=='0,0,0'
    assert sql(f"select count(*) from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='{id(11,fourth)}'")=='1'
    print('PASS 15 prepare first: concurrent recovery refuses, own binding restores, foreign denies, exact cancel replay has one audit',flush=True)
    # Preserve existing FK/authorization boundaries. A pending lifecycle job
    # prevents hard deletion of its anchor; a job-free adjacent member can be
    # removed by a privileged maintenance writer (not a new product API).
    fifth='c1589500'
    sql("begin; "+fixtures.replace('c1589000',fifth).replace('cancel-baseline','cancel-delete').replace('cancel-manager','cancel-delete-manager').replace('cancel-reader','cancel-delete-reader')+"commit")
    da,ds,dj=id(2,fifth),id(6,fifth),id(11,fifth)
    before_delete=generation_for(da)
    blocked=launch(f"begin; delete from public.sessions where id='{ds}'; commit",'cancel-1589-anchor-delete')
    out,err=blocked.communicate(timeout=18)
    assert blocked.returncode!=0 and '23503' in err,(out,err)
    assert generation_for(da)==before_delete
    assert sql(f"select count(*) from public.sessions where id='{ds}'")=='1'
    adjacent=id(97,fifth)
    sql(f"""insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
      select '{adjacent}',artist_id,client_id,project_id,appointment_type,start_at-interval '1 day',end_at-interval '1 day','confirmed'
      from public.sessions where id='{ds}'""")
    assert sql(f"select count(*) from public.automation_jobs where session_id='{adjacent}'")=='0'
    def deletion_observe():
        claims=json.dumps({'role':'authenticated','sub':id(21,fifth)})
        return f"select set_config('request.jwt.claims','{claims}',true); set local role authenticated; select public.lifecycle_cancel_admitted_candidate('{da}','{ds}','{dj}','observe')::text"
    snapshot=json.loads(sql('begin; '+deletion_observe()+'; commit').splitlines()[-1])
    assert snapshot['canRecover'] is True,snapshot
    before_delete=generation_for(da)
    # Lock just the generation: a full block read also locks the adjacent
    # tuple, where the DELETE would wait before the AFTER trigger runs.
    holder.run(f"begin; set local statement_timeout='12s'; select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='{da}' for share")
    contender=launch(f"begin; delete from public.sessions where id='{adjacent}'; commit",'cancel-1589-member-delete')
    refused_writer(contender)
    assert sql(f"select count(*) from public.sessions where id='{adjacent}'")=='1'
    holder.run('commit')
    assert generation_for(da)==before_delete
    sql(f"delete from public.sessions where id='{adjacent}'")
    assert generation_for(da)==before_delete+1
    assert sql(f"select count(*) from public.sessions where id='{adjacent}'")=='0'
    after=json.loads(sql('begin; '+deletion_observe()+'; commit').splitlines()[-1])
    assert after['currentRevision']!=snapshot['currentRevision'] and after['canRecover'] is True
    assert count_artifacts(11,fifth)=='0,0,0'
    print('PASS 16 deletion: anchor FK refuses; actual adjacent deletion conflict rolls back, retry invalidates old revision',flush=True)

    # Real owner-only project transfer, same studio, no routed/financial
    # state. A distinct proposed session exercises the permitted product path.
    # No synthetic bypass of the ownership guard.
    owner=id(98,fifth); ta=id(99,fifth); tp=id(100,fifth); ts=id(101,fifth); tc=id(102,fifth)
    sql(f"""begin;
      insert into auth.users(id,email) values ('{owner}','cancel-transfer-owner@example.test');
      insert into public.profiles(id,email,display_name,role,is_active) values
      ('{owner}','cancel-transfer-owner@example.test','Synthetic Transfer Owner','owner',true);
      insert into public.artists(id,workspace_id,slug,display_name,timezone,default_currency,is_active)
      values ('{ta}','{id(1,fifth)}','cancel-transfer-destination','Synthetic Transfer Destination','Europe/London','GBP',true);
      insert into public.clients(id,full_name,email) values ('{tc}','Synthetic Transfer Client','cancel-transfer-client@example.test');
      insert into public.projects(id,client_id,artist_id,title,status) values
      ('{tp}','{tc}','{da}','Synthetic Transfer Project','active');
      insert into public.sessions(id,client_id,project_id,artist_id,appointment_type,status,start_at,end_at)
      values ('{ts}','{tc}','{tp}','{da}','tattoo_session','proposed',date_trunc('hour',now())+interval '80 days',date_trunc('hour',now())+interval '80 days 4 hours');
      commit""")
    def transfer_state():
        return json.loads(sql(f"""select jsonb_build_object('project',p.artist_id,'session',s.artist_id,
          'version',s.calendar_version,'audit',(select count(*) from public.activity_log where project_id=p.id and event_type='artist.work_transferred'),
          'outbox',(select count(*) from public.integration_outbox where project_id=p.id or session_id=s.id))::text
          from public.projects p join public.sessions s on s.project_id=p.id where p.id='{tp}' and s.id='{ts}'"""))
    def transfer_rpc(actor):
        claims=json.dumps({'role':'authenticated','sub':actor})
        return f"select set_config('request.jwt.claims','{claims}',true); set local role authenticated; select public.transfer_work_to_artist(null,'{tp}','{ta}','workload_balance')->>'changed'"
    original=transfer_state()
    assert original['outbox']==0 and original['audit']==0,original
    denied=launch('begin; '+transfer_rpc(id(21,fifth))+'; commit','cancel-1589-transfer-denied')
    out,err=denied.communicate(timeout=18)
    assert denied.returncode!=0 and '42501' in err,(out,err)
    assert transfer_state()==original
    old_g=generation_for(da); dest_g=int(sql(f"select coalesce((select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='{ta}'),0)"))
    # Same actual cancellation observation locks source generation but
    # not the proposed session being transferred.
    snapshot=json.loads(holder.run("begin; set local statement_timeout='12s'; "+deletion_observe()).splitlines()[-1])
    assert snapshot['canRecover'] is True
    contender=launch('begin; '+transfer_rpc(owner)+'; commit','cancel-1589-transfer-conflict')
    refused_writer(contender)
    assert transfer_state()==original
    holder.run('commit')
    assert generation_for(da)==old_g and int(sql(f"select coalesce((select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='{ta}'),0)"))==dest_g
    assert sql('begin; '+transfer_rpc(owner)+'; commit').splitlines()[-1]=='true'
    transferred=transfer_state()
    assert transferred['project']==ta and transferred['session']==ta
    assert transferred['audit']==1 and transferred['outbox']==0,transferred
    assert generation_for(da)==old_g+1 and generation_for(ta)==dest_g+1
    assert sql('begin; '+transfer_rpc(owner)+'; commit').splitlines()[-1]=='false'
    assert transfer_state()==transferred
    assert generation_for(da)==old_g+1 and generation_for(ta)==dest_g+1
    after=json.loads(sql('begin; '+deletion_observe()+'; commit').splitlines()[-1])
    assert after['currentRevision']!=snapshot['currentRevision']
    print('PASS 17 protected owner transfer: manager denied, conflict rollback, fresh retry moves once and invalidates source observation',flush=True)

finally:
    if contender is not None and contender.poll() is None:
        contender.terminate();contender.communicate(timeout=5)
    holder.close()
