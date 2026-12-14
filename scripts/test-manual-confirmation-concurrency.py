#!/usr/bin/env python3
"""Run only on a newly reset isolated local CRM #1629 Docker DB. No provider sends."""
import os, select, subprocess, time
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
CONTAINER="supabase_db_vishar-crm-1629"
ACTOR="f7111111-1111-4111-8111-111111111111"
ARTIST="a1111111-1111-4111-8111-111111111111"
CMD=["docker","exec","-i",CONTAINER,"psql","-X","-qAt","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1"]
SERVICE="""select set_config('request.jwt.claims','{"role":"service_role"}',true);"""
AUTH=f"""set local role authenticated; select set_config('request.jwt.claims','{{"sub":"{ACTOR}","role":"authenticated"}}',true);"""
def sql(q):
    p=subprocess.run(CMD,input=q,text=True,capture_output=True,timeout=25)
    if p.returncode:raise RuntimeError(p.stderr)
    return p.stdout.strip()
def assertion(q,expected,msg):
    actual=sql(q)
    assert actual==expected,(msg,actual,expected)
    print("PASS",msg,flush=True)
class Session:
    def __init__(self,name):
        self.name=name
        self.p=subprocess.Popen(CMD,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0)
        self.buf=b""
        self.run(f"set application_name='{name}'; set statement_timeout='15s';")
    def send(self,q):
        self.p.stdin.write((q+"\n\\echo race_marker\n").encode()); self.p.stdin.flush()
    def read(self,limit=20):
        deadline=time.monotonic()+limit;out=[]
        while time.monotonic()<deadline:
            while b"\n" in self.buf:
                line,self.buf=self.buf.split(b"\n",1)
                if line==b"race_marker":return "\n".join(out).strip()
                out.append(line.decode())
            ready,_,_=select.select([self.p.stdout],[],[],max(0,deadline-time.monotonic()))
            if not ready:break
            chunk=os.read(self.p.stdout.fileno(),4096)
            if not chunk:raise RuntimeError(self.p.stderr.read().decode())
            self.buf+=chunk
        raise TimeoutError(self.name)
    def run(self,q):
        self.send(q);return self.read()
    def close(self):
        if self.p.poll() is None:
            try:self.p.stdin.write(b"\\q\n");self.p.stdin.flush()
            except BrokenPipeError:pass
        self.p.communicate(timeout=5)
def wait_lock(name):
    for _ in range(100):
        if sql(f"select count(*) from pg_stat_activity where application_name='{name}' and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0;")=="1":return
        time.sleep(.05)
    raise AssertionError("no actual transaction lock wait")

# Guard: dedicated container only; exact migration present and fresh test fixture.
if not __debug__:
    raise SystemExit("assertions must be enabled")
project = subprocess.check_output(["docker","inspect","--format",
    '{{index .Config.Labels "com.supabase.cli.project"}}',CONTAINER],text=True,timeout=5).strip()
if project != "vishar-crm-1629":
    raise SystemExit("dedicated disposable Supabase project required")
assert ROOT.name=="vishar-crm-1629"
assert "project_id = \"vishar-crm-1629\"" in (ROOT/"supabase/config.toml").read_text()
assert sql(f"select count(*) from auth.users where id='{ACTOR}';")=="0"
assert sql("select count(*) from crm_private.manual_tattoo_booking_confirmations;")=="0"
fixture=(ROOT/"supabase/tests/407_manual_confirmation_without_deposit.sql").read_text()
prefix=fixture.split("set local role authenticated;\nselect set_config",1)[0]
prefix=prefix[:prefix.index("-- A migration alone")].replace("select no_plan();","")
email=fixture.split("-- Verify the email route with real canonical Gmail history and no provider calls.\n",1)[1].split("select is((select count(*)::int from crm_private.booking_card_deliveries",1)[0]
q=prefix+f"""
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=now()-interval '1 minute' where artist_id='{ARTIST}';
{email}
{AUTH}
"""
for day in (150,155):
    q+=f"""select public.schedule_appointment_with_price('{ARTIST}','f7211111-1111-4111-8111-111111111111',
    'tattoo_session',date_trunc('day',now())+interval '{day} days 11 hours',
    date_trunc('day',now())+interval '{day} days 18 hours','confirmed','f7311111-1111-4111-8111-111111111111',
    'f7511111-1111-4111-8111-111111111111',null,980);\n"""
q+="reset role; commit;"
sql(q)
rows=sql(f"""select b.session_id||'|'||o.id from crm_private.booking_cards b join public.integration_outbox o
on o.dedupe_key='email:booking_card:'||b.id::text where b.artist_id='{ARTIST}' and b.card_kind='tattoo_manual_confirmed'
order by b.start_at;""").splitlines()
assert len(rows)==2,rows
(s1,o1),(s2,o2)=[row.split("|") for row in rows]
sql(f"update public.integration_outbox set next_attempt_at=now()+interval '1 day' where id in ('{o1}','{o2}');")
def receipt(s,request):
    return f"""begin; {AUTH} select public.record_session_receipt('{s}','{request}','deposit',250,'cash'); reset role;"""
def claim(worker):
    return f"""begin; {SERVICE} select outbox_id||':'||job_valid from public.claim_email_outbox('{worker}',1,120);"""
def state(s):
    return f"""select b.card_kind||':'||b.deposit_paid||':'||b.remaining_balance||':'||coalesce(d.skip_reason,d.status,'none') from crm_private.booking_cards b left join crm_private.booking_card_deliveries d on d.booking_card_id=b.id where b.session_id='{s}' and b.superseded_at is null;"""
def msgcount(s):
    return f"select count(*) from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id where b.session_id='{s}';"
holder=Session("manual1629-holder"); rival=Session("manual1629-rival")
try:
    # Worker wins: claim stays uncommitted while actual receipt tries to supersede.
    sql(f"update public.integration_outbox set next_attempt_at=now() where id='{o1}';")
    got=holder.run(claim("manual1629-worker-a"))
    assert got.endswith(o1+":true"),got
    rival.send(receipt(s1,"f7411111-1111-4111-8111-111111111181")+"commit;")
    wait_lock("manual1629-rival")
    print("PASS claim-first actual receipt lock wait",flush=True)
    holder.run("commit;");rival.read()
    assertion(state(s1),"tattoo_deposit_paid:250.00:730.00:prior_manual_confirmation_uncertain","claim-first paid snapshot suppresses uncertain duplicate")
    assertion(msgcount(s1),"1","claim-first exactly one original booking message")
    # Receipt wins: its transaction holds old outbox lock while claimant skips it.
    sql(f"update public.integration_outbox set next_attempt_at=now() where id='{o2}';")
    holder.run(receipt(s2,"f7411111-1111-4111-8111-111111111182"))
    got=rival.run(claim("manual1629-worker-b")+"commit;")
    assert o2 not in got,got
    print("PASS receipt-first old job cannot be claimed during receipt",flush=True)
    holder.run("commit;")
    assertion(state(s2),"tattoo_deposit_paid:250.00:730.00:queued","receipt-first new paid card is queued")
    assertion(msgcount(s2),"2","receipt-first old message plus one paid replacement")
    assertion(f"select status::text from public.integration_outbox where id='{o2}';","dead","receipt-first original job withdrawn")
    assertion(f"select count(*) from public.payment_transactions where idempotency_key in ('f7411111-1111-4111-8111-111111111181','f7411111-1111-4111-8111-111111111182');","2","one real receipt per scenario")
finally:
    holder.close();rival.close()
