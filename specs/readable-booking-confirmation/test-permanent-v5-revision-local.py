"""Real local queue/intent proof with separate connections and Worker contract.
Run only after the synthetic setup generator in a new disposable stack.
No provider network calls. Destroy the named stack afterwards.
"""
from pathlib import Path
import json
import os
import re
import subprocess
root=Path(__file__).resolve().parents[2]
container='supabase_db_vishar-1608-revision'
assert os.environ.get('VISHAR_DISPOSABLE_REVISION_PROOF')=='yes'
assert subprocess.check_output(['docker','inspect','--format','{{.Name}}',container],text=True).strip()=='/'+container
base=['docker','exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1']
claims="""set request.jwt.claims='{"role":"service_role"}';\n"""
def sql(s):
 return subprocess.check_output(base,input=claims+s,text=True,stderr=subprocess.STDOUT).strip()
def check(c,label):
 assert c,label
 print('PASS '+label,flush=True)
def hold(s):
 p=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
 p.stdin.write(claims+'begin;\n'+s+'\n\\echo READY\n');p.stdin.flush()
 result=[]
 while True:
  line=p.stdout.readline()
  if not line:raise RuntimeError(''.join(result))
  if line.strip()=='READY':return p,''.join(result).strip()
  result.append(line)
def finish(p,commit):
 p.stdin.write(('commit' if commit else 'rollback')+';\n\\q\n');p.stdin.flush()
 assert p.wait(timeout=10)==0
def blocked(s):
 result=subprocess.run(base,input=claims+"set lock_timeout='250ms';\n"+s,text=True,capture_output=True)
 return result.returncode!=0 and 'lock timeout' in result.stderr
artist="'a1111111-1111-4111-8111-111111111111'"
name="'booking_card_tattoo_cash_group_3_v5'"
gen="'11111111-1111-4111-8111-111111111111'"
args=f"{artist},{name},'vladimir-production','10001','10002',{gen},1"
outbox=sql("""select o.id from public.integration_outbox o join crm_private.booking_card_whatsapp_payloads p
on p.communication_message_id=o.communication_message_id where p.template_name='booking_card_tattoo_cash_group_3_v5';""")
assert re.fullmatch(r'[0-9a-f-]{36}',outbox)
# Restore only the synthetic leased job's time window before the test.
sql(f"update public.integration_outbox set lease_expires_at=clock_timestamp()+interval '120 seconds' where id='{outbox}';")
intent=f"select public.service_begin_communication_send('{outbox}','v5-proof-worker');"
resolve=f"select crm_private.readable_booking_resolver_candidate('{outbox}','v5-proof-worker');"
snapshot=json.loads(sql(resolve))
approval=snapshot['readable_approval']
check(approval['evidenceRevision']=='33333333-3333-4333-8333-333333333333','resolver returned original real private revision')
check(approval['authorityEpoch']=='1','epoch is exact decimal string')
# Revocation held on separate connection: actual intent cannot bypass lock.
p,result=hold(f"select crm_private.readable_booking_invalidate_candidate({artist},{gen},1,{gen});")
try:
 check(result=='t','revocation owns route lock')
 check(blocked(intent),'actual outbox intent cannot bypass concurrent revocation')
finally:finish(p,False)
check(sql(f"select provider_send_started_at is null from public.integration_outbox where id='{outbox}';")=='t','blocked intent leaves no durable marker')
# Same timestamp: a genuine newer readback claim and record, with the
# synthetic claim deadline aligned to the previous observation time.
claim=sql(f"select crm_private.readable_booking_claim_candidate({args});")
assert re.fullmatch(r'[0-9a-f-]{36}',claim)
sql(f"""update crm_private.readable_booking_template_authority set
readback_claim_expires_at=verified_at+interval '5 minutes'
where template_name={name} and readback_claim_id='{claim}';""")
check(sql(f"select crm_private.readable_booking_record_candidate({args},'{claim}','APPROVED','10003',null);")=='t',
      'separate connection records new evidence revision')
fresh=json.loads(sql(resolve))
check(fresh['readable_approval']['verifiedAt']==approval['verifiedAt'],'two distinct readbacks share exact timestamp')
check(fresh['readable_approval']['evidenceRevision']==claim and claim!=approval['evidenceRevision'],'new evidence revision differs')
receipt=json.loads(sql(intent))
check(receipt['proceed'] is True and receipt['readable_authority']['evidenceRevision']==claim,'actual intent returns locked new revision')
check(receipt['readable_authority']['authorityEpoch']=='1','intent binds exact epoch')
# Real SQL resolver and intent JSON, fed directly to exact Worker contract.
# No Graph or other network access: just local JS.
js="""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readableBookingIntentMatches,readableBookingSendAllowed} from './workers/lib/readable-booking-contract.mjs';
import {bindingNameFor} from './workers/lib/provider-routing.js';
const {old,fresh,receipt}=JSON.parse(readFileSync(0,'utf8'));
function msg(x){return {templateName:x.template_name,language:x.template_language,bodyParameters:x.body_parameters,
 readableApproval:x.readable_approval,readableOptIn:x.readable_opt_in};}
const a=fresh.readable_approval;
const route={artist_id:a.artistId,integration_key:a.integrationKey,kind:'whatsapp_message',integration_type:'whatsapp',provider:'meta_cloud_api'};
const env={WHATSAPP_READABLE_BOOKING_V5_ENABLED:'true',[bindingNameFor('whatsapp',route.integration_key)]:
 JSON.stringify({wabaId:a.wabaId,phoneNumberId:a.phoneNumberId,credentialGeneration:a.credentialGeneration,accessToken:'unit-test-v5-placeholder'})};
assert.equal(readableBookingSendAllowed(env,route,msg(old)),true);
assert.equal(readableBookingSendAllowed(env,route,msg(fresh)),true);
assert.equal(readableBookingIntentMatches(msg(old),receipt.readable_approval_deadline,receipt.readable_authority),false);
assert.equal(readableBookingIntentMatches(msg(fresh),receipt.readable_approval_deadline,receipt.readable_authority),true);
console.log('PASS Worker rejects old authority despite equal deadline; current snapshot matches');
"""
print(subprocess.check_output(['node','--input-type=module','-e',js],cwd=root,input=json.dumps(dict(old=snapshot,fresh=fresh,receipt=receipt)),text=True).strip(),flush=True)
check(sql(f"select provider_send_started_at is not null from public.integration_outbox where id='{outbox}';")=='t','one durable intent recorded')
check(json.loads(sql(intent))=={'proceed':False,'reason':'send_result_unknown'},'retry remains unknown, no second send intent')
check(sql("""select count(*) from public.integration_outbox o join crm_private.booking_card_whatsapp_payloads p
on p.communication_message_id=o.communication_message_id where p.template_name='booking_card_tattoo_cash_group_3_v5';""")=='1','exactly one original queue job remains')
print('14 actual-schema revision/intent checks passed (including Worker contract group).',flush=True)
