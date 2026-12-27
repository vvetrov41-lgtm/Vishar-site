"""Concurrent synthetic proof. ONLY run against the named disposable stack.
No real provider operations. All data and helpers are destroyed with the stack.
"""
import subprocess
import re
import os
from pathlib import Path
CONTAINER='supabase_db_vishar-1608-storage-installed'
assert os.environ.get('VISHAR_DISPOSABLE_AUTHORITY_PROOF')=='yes'
assert subprocess.check_output(['docker','inspect','--format','{{.Name}}',CONTAINER],text=True).strip()=='/'+CONTAINER
base=['docker','exec','-i',CONTAINER,'psql','-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1']
def sql(s):
    return subprocess.check_output(base,input=s,text=True,stderr=subprocess.STDOUT).strip()
artist="'a1111111-1111-4111-8111-111111111111'"
g1="'11111111-1111-4111-8111-111111111111'"
g2="'22222222-2222-4222-8222-222222222222'"
name="'booking_card_tattoo_cash_pair_v5'"
key="'vladimir-staging'"
def args(g=g1,e=1):
    return f"{artist},{name},{key},'10001','10002',{g},{e}"
def claim(g=g1,e=1):
    return 'select crm_private.readable_booking_claim_candidate('+args(g,e)+');'
def record(c,g=g1,e=1,status='APPROVED',failure='null',provider="'10003'"):
    assert re.fullmatch(r'[0-9a-f-]{36}',c)
    return f"select crm_private.readable_booking_record_candidate({args(g,e)},'{c}','{status}',{provider},{failure});"
def invalidate(g=g1,e=1,new=g2):
    return f'select crm_private.readable_booking_invalidate_candidate({artist},{g},{e},{new});'
def check(condition,label):
    assert condition,label
    print('PASS '+label,flush=True)
def hold(s):
    p=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
    p.stdin.write('begin;\n'+s+'\n\\echo READY\n')
    p.stdin.flush()
    result=[]
    while True:
        line=p.stdout.readline().strip()
        if line=='READY':break
        if p.poll() is not None:raise RuntimeError(str(result)+line)
        result.append(line)
    return p,'\n'.join(result)
def blocked(s):
    result=subprocess.run(base,input="set lock_timeout='200ms';\n"+s,text=True,capture_output=True)
    return result.returncode!=0 and 'lock timeout' in result.stderr
def commit(p):
    p.stdin.write('commit;\n\\q\n');p.stdin.flush()
    assert p.wait(timeout=5)==0
# Exact local artist staging route. No provider call or live account.
sql(f"""insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,is_enabled)
values({artist},'whatsapp','meta_cloud_api',{key},true)
on conflict(artist_id,integration_type,integration_key) do update set is_enabled=true;
insert into crm_private.readable_booking_route_authority(artist_id,integration_key,waba_id,phone_number_id,credential_generation)
values({artist},{key},'10001','10002',{g1});""")
check(sql("""select not exists(
select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
cross join unnest(array['anon','authenticated','service_role']) r
where n.nspname='crm_private' and p.proname in ('readable_booking_claim_candidate','readable_booking_record_candidate','readable_booking_invalidate_candidate')
and has_function_privilege(r,p.oid,'EXECUTE'));""")=='t','all candidate private functions closed to API roles')
p,c1=hold(claim())
try:
    check(bool(re.fullmatch(r'[0-9a-f-]{36}',c1)),'first claim reserved')
    check(blocked(claim()),'concurrent claim cannot bypass route lock')
finally:commit(p)
check(sql(claim())=='','committed claim prevents second reservation')
p,out=hold(invalidate())
try:
    check(out=='t','rotation locks authority')
    check(blocked(record(c1)),'concurrent stale readback cannot bypass rotation lock')
finally:commit(p)
check(sql(record(c1))=='f','old generation/epoch/claim rejected after rotation')
check(sql(claim())=='','old generation cannot acquire a new claim')
check(sql("select not enabled and authority_epoch=2 from crm_private.readable_booking_route_authority;")=='t','rotation disables authority and advances epoch')
c2=sql(claim(g2,2))
check(bool(re.fullmatch(r'[0-9a-f-]{36}',c2)) and c2!=c1,'new generation gets distinct claim')
check(sql(record(c1,g2,2))=='f','old claim rejected even with new generation')
check(sql(record(c2,g2,2))=='t','current readback recorded')
check(sql("select approval_status='APPROVED' and observed_provider_template_id='10003' and not enabled and pinned_provider_template_id is null and readback_claim_id is null from crm_private.readable_booking_template_authority;")=='t','approval does not opt in or pin itself')
check(sql(record(c2,g2,2))=='f','consumed readback cannot be replayed')
c3=sql(claim(g2,2))
sql("update crm_private.readable_booking_template_authority set readback_claim_expires_at=clock_timestamp()-interval '1 second';")
check(sql(record(c3,g2,2))=='f','expired claim denied')
c4=sql(claim(g2,2))
check(c4!=c3 and bool(re.fullmatch(r'[0-9a-f-]{36}',c4)),'expired claim replaced')
check(sql(record(c3,g2,2))=='f','expired claim cannot overwrite replacement')
check(sql(record(c4,g2,2,status='UNKNOWN',failure="'synthetic_read_failed'",provider='null'))=='t','current failure stored')
check(sql("select approval_status='UNKNOWN' and observed_provider_template_id is null and verified_at is null and last_failure_code='synthetic_read_failed' from crm_private.readable_booking_template_authority;")=='t','failed readback clears fresh approval evidence')
check(sql(invalidate(g2,2,g2))=='t','same-generation revoke advances epoch')
check(sql(claim(g2,2))=='','pre-revocation epoch cannot claim')
print('21 concurrent/authority checks passed; no provider calls.',flush=True)
