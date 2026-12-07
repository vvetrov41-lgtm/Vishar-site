import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {reconcileMuseDelivery} from '../../workers/lib/muse-crm-result.js';
if(process.env.MUSE_INBOUND_LOCAL_CI!=='true'||!process.env.MUSE_ADAPTER_CHECKOUT)throw Error('local CI only');
const {createAdapter}=await import(pathToFileURL(resolve(process.env.MUSE_ADAPTER_CHECKOUT,'specs/muse-inbound-classifier/adapter/server.mjs')).href);
const artist='a1111111-1111-4111-8111-111111111111',other='a2222222-2222-4222-8222-222222222222',account='f1573000-0000-4000-8000-000000000001',event='f1573000-0000-4000-8000-000000000002';
function sql(query,vars={}){
 const args=['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','54322','-U','postgres','-d','postgres'];
 for(const [k,v] of Object.entries(vars))args.push('-v',k+'='+String(v));
 return execFileSync('psql',args,{input:query,encoding:'utf8',env:{PATH:process.env.PATH,PGPASSWORD:'postgres'},timeout:15000}).trim();
}
const vars={artist,other,account,event};
const keys=Object.fromEntries(['vladimir','kristina','crm','admin'].map(x=>[x,{key:'synthetic-worker-key-'+x+'-local-only',testOnly:true}]));
const crmKeys=Object.fromEntries(['vladimir','kristina'].map(x=>[x,{key:'synthetic-crm-port-key-'+x+'-local-only',testOnly:true}]));
test('real HTTP/SQLite adapter and PostgreSQL receipt: lost persist response, lost ack, restart',async()=>{
 assert.equal(sql('select count(*) from muse_inbound.accounts;'),'0');
 sql('begin;\n'+readFileSync(new URL('classification-delivery.sql',import.meta.url),'utf8')+"\ninsert into muse_inbound.accounts values(:'account',:'artist','gmail','synthetic-receipt');\ninsert into muse_inbound.messages(account_id,message_id,thread_id) values(:'account','msg1','thr1');\ncommit;",vars);
 assert.equal(sql("select muse_inbound.register_delivery(:'artist',:'account','msg1',:'event');",vars),event);
 assert.equal(sql("select muse_inbound.register_delivery(:'artist',:'account','msg1',:'other');",vars),event);
 const dir=mkdtempSync(join(tmpdir(),'muse-local-ci-'));let adapter,origin;
 const start=async()=>{adapter=createAdapter({dbPath:join(dir,'adapter.sqlite'),keys,syntheticCrmPort:true,crmArtistKeys:crmKeys,crmHeadSha:'b'.repeat(40)});origin=(await adapter.listen(0)).url;};
 const call=async(method,path,key,body)=>{const r=await fetch(origin+path,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});if(!r.ok)throw Error('synthetic HTTP '+r.status);return r.json();};
 let receipts=0,losePersist=true,loseReceipt=true;
 const transport={read:id=>call('GET','/v1/crm/result?event_id='+id,crmKeys.vladimir.key),
 receipt:async body=>{receipts++;const r=await call('POST','/v1/crm/receipt',crmKeys.vladimir.key,body);if(loseReceipt){loseReceipt=false;throw Error('lost receipt response');}return r;}};
 const store={persist:async v=>{const result=sql("select muse_inbound.persist_delivery_result(:'artist',:'event',:'key',:'payload',:'result',:'decision'::jsonb);",{artist:v.artistId,event:v.eventId,key:v.dedup_key,payload:v.payload_sha256,result:v.result_sha256,decision:JSON.stringify(v.decision)});if(losePersist){losePersist=false;throw Error('lost database response');}return result;},
 confirm:async v=>sql("select muse_inbound.confirm_delivery_receipt(:'artist',:'event',:'result');",{artist:v.artistId,event:v.eventId,result:v.result_sha256})};
 try{
  await start();
  const admission=await call('POST','/v1/crm/intake',crmKeys.vladimir.key,{event_id:event,channel:'gmail',text:'Synthetic tattoo enquiry',known_client:false,context_fresh:true});
  assert.equal(sql("select muse_inbound.record_delivery_admission(:'artist',:'event',:'key',:'payload');",{...vars,key:admission.dedup_key,payload:admission.payload_sha256}),'stored');
  const dedup_key=admission.dedup_key,run_id='synthetic-local-run';
  const c=await call('POST','/v1/claim',keys.vladimir.key,{dedup_key,run_id});
  const fencing_token=c.fencing_token;
  const fetched=await call('GET','/v1/task?dedup_key='+encodeURIComponent(dedup_key)+'&run_id='+run_id+'&fencing_token='+fencing_token,keys.vladimir.key);
  await call('POST','/v1/report',keys.vladimir.key,{dedup_key,run_id,fencing_token,payload_sha256:fetched.payload_sha256,result:{category:'new_enquiry',confidence:.95,mixed_intent:false,reason_code:'tattoo_request',version:1}});
  for(const invalid of [{state:'pending_review',reason:null,visible:true},{state:'pending_review',reason:'uncertain',visible:true,body:'synthetic'}]){
    assert.throws(()=>sql("select muse_inbound.persist_delivery_result(:'artist',:'event',:'key',:'payload',:'result',:'decision'::jsonb);",{...vars,key:admission.dedup_key,payload:admission.payload_sha256,result:'0'.repeat(64),decision:JSON.stringify(invalid)}));
  }
  assert.equal(sql("select count(*) from muse_inbound.classification_delivery where result_digest is not null;"),'0');
  const options={artistId:artist,eventId:event,admission,transport,store};
  assert.equal((await reconcileMuseDelivery(options)).reason,'persistence_unconfirmed');assert.equal(receipts,0);
  assert.equal((await transport.read(event)).status,'reported');
  assert.equal(sql("select count(*) from muse_inbound.classification_delivery where event_id=:'event' and result_digest is not null and acknowledged_at is null;",vars),'1');
  assert.equal((await reconcileMuseDelivery(options)).reason,'receipt_unconfirmed');assert.equal(receipts,1);
  await adapter.close();adapter=null;await start();
  assert.equal((await transport.read(event)).status,'done');
  const done=await reconcileMuseDelivery(options);assert.equal(done.state,'stored');assert.equal(done.decision.category,'new_enquiry');assert.equal(receipts,2);
  assert.equal(sql("select count(*) from muse_inbound.classification_delivery where event_id=:'event' and acknowledged_at is not null;",vars),'1');
  assert.equal(sql("select count(*) from muse_inbound.classification_delivery;",vars),'1');
  assert.equal((await reconcileMuseDelivery({...options,artistId:other})).reason,'persistence_unconfirmed');assert.equal(receipts,2);
 }finally{if(adapter)await adapter.close();rmSync(dir,{recursive:true,force:true});}
});
