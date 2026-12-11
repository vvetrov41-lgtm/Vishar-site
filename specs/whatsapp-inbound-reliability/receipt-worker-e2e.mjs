// Synthetic signed Worker -> disposable installed PostgreSQL -> canonical RPC.
// Never uses provider APIs or external database URLs.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { handleWhatsappWebhook } from '../../workers/lib/whatsapp-webhook.js';
const C = process.argv[2];
assert.match(C, /^wa-receipt-real-[0-9]+$/);
const R = '77777777-7777-4777-8777-777777777777';
const artist = 'a2222222-2222-4222-8222-222222222222';
const waba = '200000000002', phone = '100000000002';
const secret = 'synthetic-e2e-app-secret';
const env = {
  WHATSAPP_KRISTINA_ARTIST_ID: artist,
  ARTIST_WHATSAPP_KRISTINA_HPRODUCTION: JSON.stringify({ phoneNumberId: phone, wabaId: waba, appSecret: secret }),
};
const sql = (source) => execFileSync('docker', ['exec','-i',C,'psql','-X','-h','/tmp','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-Atq'], {
  input: source, encoding: 'utf8', maxBuffer: 1024*1024,
}).trim();
const scoped = source => sql('set session authorization wa_proof_route_k;\n'+source);
const encodeJson = item => Buffer.from(JSON.stringify(item)).toString('hex');
const check = (condition, label) => { assert.ok(condition, label); console.log('PASS Worker e2e: '+label); };
const payload = {
  object: 'whatsapp_business_account',
  entry: [{ id:waba, changes:[
    { field:'messages', value:{ metadata:{phone_number_id:phone}, contacts:[{user_id:'synthetic'}],
      messages:[
        {from:'447700910040',id:'wamid.SYNTHETICE2ETEXT01',timestamp:'1786778200',type:'text',text:{body:'synthetic e2e text'}},
        {from:'opaque-identity',id:'wamid.SYNTHETICE2EOPAQUE1',timestamp:'1786778200',type:'text',text:{body:'unresolved identity'}},
        {from:'447700910040',id:'wamid.SYNTHETICE2EAUDIO1',timestamp:'1786778200',type:'audio',audio:{id:'123456789015'}},
      ]}},
    {field:'history',value:{metadata:{phone_number_id:phone},messages:[{id:'wamid.SYNTHETICE2EHISTORY',from:'447700910040',type:'text',timestamp:'1786778200',text:{body:'history'}}]}},
    {field:'future_unknown',value:{metadata:{phone_number_id:phone},synthetic:'preserve'}},
  ]}],
};
function request(p=payload, key=secret) {
  const body = JSON.stringify(p);
  return new Request('https://synthetic.example/webhook',{method:'POST',headers:{
    'Content-Type':'application/json',
    'X-Hub-Signature-256':'sha256='+createHmac('sha256',key).update(body).digest('hex'),
  },body});
}
let calls=0, direct=0, loseAck=true, captured;
const db={async rpc(){direct++;throw new Error('direct writes forbidden in receipt mode');}};
const sink={async capture(scope,items){
  calls++;
  assert.deepEqual(scope,{artistId:artist,integrationKey:'kristina-production',wabaId:waba,phoneNumberId:phone});
  const ids=JSON.parse(scoped("select array_to_json(wa_candidate.capture_changes('"+R+"',1,'"+waba+"','"+phone+"',convert_from(decode('"+encodeJson(items)+"','hex'),'UTF8')::jsonb))::text;"));
  if(captured) assert.deepEqual(ids,captured);
  captured=ids;
  if(loseAck) throw new Error('synthetic acknowledgement loss after DB commit');
  return {receipt_ids:ids};
}};
check((await handleWhatsappWebhook(request(),env,db,sink)).status===503,'lost SQL acknowledgement produces retryable HTTP 503');
assert.equal(captured.length,3);
const ids=captured.join(',');
check(sql("select count(*) from wa_candidate.receipts where id in ("+ids+") and state='pending' and payload is not null;")==='3','all three complete signed changes durably captured before ACK');
loseAck=false;
check((await handleWhatsappWebhook(request(),env,db,sink)).status===200,'retry confirms existing durable IDs');
check(sql("select count(*) from wa_candidate.receipts where id in ("+ids+");")==='3','retry did not duplicate parents');
check(sql("select count(*) from public.communication_messages where provider_message_id like 'wamid.SYNTHETICE2E%';")==='0','no premature canonical writes before drain');
check((await handleWhatsappWebhook(request(payload,'invalid-secret'),env,db,sink)).status===401&&calls===2,'invalid signature cannot reach SQL capture');
const foreign=structuredClone(payload);foreign.entry[0].changes[0].value.metadata.phone_number_id='100000000001';
check((await handleWhatsappWebhook(request(foreign),env,db,sink)).status===503&&calls===2,'unverified route cannot reach SQL capture');
let drained=0;
for(;drained<30;drained++){
  const claimed=scoped("select receipt_id||' '||fence from wa_candidate.sealed_claim('"+R+"',1);");
  if(!claimed) break;
  const [id,fence]=claimed.split(' ');
  assert.match(id,/^[0-9]+$/);assert.match(fence,/^[0-9]+$/);
  scoped("select wa_candidate.dispatch('"+R+"',1,"+id+","+fence+");");
}
assert.ok(drained<30);
check(sql("select count(*) from public.communication_messages where artist_id='"+artist+"' and provider_message_id like 'wamid.SYNTHETICE2E%';")==='2','real CRM committed only text and audio');
check(sql("select count(*) from crm_private.whatsapp_audio_transcription_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICE2EAUDIO1';")==='1','actual audio queue contains exactly one job');
check(sql("select count(*) from wa_candidate.receipts where (id in ("+ids+") or parent_id in ("+ids+")) and state='quarantine' and payload is not null;")==='3','opaque identity, history and unknown event retained');
check(sql("select count(*) from public.communication_messages where provider_message_id in ('wamid.SYNTHETICE2EHISTORY','wamid.SYNTHETICE2EOPAQUE1');")==='0','unsupported and historical records never masquerade as live inbound');
check((await handleWhatsappWebhook(request(),env,db,sink)).status===200&&direct===0,'post-processing redelivery remains idempotent without direct writes');
sql("update wa_candidate.receipts set retain_until=clock_timestamp()-interval '1 second' where parent_id in ("+ids+") and state='quarantine';select wa_candidate.expire();");
check((await handleWhatsappWebhook(request(),env,db,sink)).status===503,'expired unresolved child prevents false success for parent replay');
