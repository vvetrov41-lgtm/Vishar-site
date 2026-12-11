import assert from 'node:assert/strict';
import { createWhatsappReceiptCipher } from '../../workers/lib/whatsapp-receipt-crypto.js';
import { createExternalReceiptAdapter } from './external-worker-candidate.mjs';

const scope={routeId:'77777777-7777-4777-8777-777777777777',artistId:'a2222222-2222-4222-8222-222222222222',integrationKey:'kristina-production',wabaId:'200000000002',phoneNumberId:'100000000002',routeVersion:1,keyVersion:1};
const cipher=await createWhatsappReceiptCipher(crypto.getRandomValues(new Uint8Array(32)),crypto.getRandomValues(new Uint8Array(32)));
const records=new Map(),fingerprints=new Map(),effects=[];
let claimOverride=null, n=0;
function pass(label){n++;console.log('PASS external adapter: '+label);}
function store(items,parentId=null){
 return items.map(envelope=>{
  if(fingerprints.has(envelope.fingerprint))return fingerprints.get(envelope.fingerprint);
  records.set(envelope.receiptId,{receiptId:envelope.receiptId,envelope,parentId,scope,state:'pending',fence:0});
  fingerprints.set(envelope.fingerprint,envelope.receiptId);return envelope.receiptId;
 });
}
const db={
 async capture(s,items){assert.deepEqual(s,scope);return store(items);},
 async claim(){
  if(claimOverride){const c=claimOverride;claimOverride=null;return c;}
  const c=[...records.values()].find(r=>r.state==='pending');if(!c)return null;
  c.state='leased';c.fence++;return structuredClone(c);
 },
 async transfer(s,c,children){const ids=store(children,c.receiptId);records.get(c.receiptId).state='transferred';return ids;},
 async effect(s,c,item){effects.push(item);records.get(c.receiptId).state='committed';return 'committed';},
 async quarantine(s,c){records.get(c.receiptId).state='quarantine';return 'quarantine';}
};
const adapter=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,db});
const item={kind:'signed_change_v1',change:{field:'messages',value:{metadata:{phone_number_id:scope.phoneNumberId},messages:[{type:'text',text:{body:'synthetic body'}}],statuses:[{status:'read'}],future_field:{sample:1}}}};
const first=await adapter.capture(scope,[item]);assert.match(first.receipt_ids[0],/^[0-9a-f-]{36}$/);pass('returns actual storage UUID');
assert.equal(JSON.stringify([...records.values()]).includes('synthetic body'),false);pass('no plaintext before processing');
assert.deepEqual(await adapter.capture(scope,[item]),first);assert.equal(records.size,1);pass('duplicate admission keeps UUID');
assert.equal(await adapter.processOne(scope),'transferred');assert.equal(records.size,4);pass('one parent expands to three encrypted children');
for(let i=0;i<3;i++)assert.equal(await adapter.processOne(scope),'committed');
assert.deepEqual(effects.map(x=>x.kind),['inbound_message_v1','delivery_status_v1','residual_change_v1']);pass('classifier preserves message, status and residual');
assert.ok(effects.every(x=>x.parent===first.receipt_ids[0]));pass('all children linked to parent');
assert.equal(await adapter.processOne(scope),null);pass('empty queue is idle');
const history={kind:'signed_change_v1',change:{field:'history',value:{metadata:{phone_number_id:scope.phoneNumberId}}}};
await adapter.capture(scope,[history]);assert.equal(await adapter.processOne(scope),'quarantine');assert.equal(effects.length,3);pass('history never reaches live effect');
const tampered={...item,change:{...item.change,value:{...item.change.value,extra:'tamper'}}};
const capture=await adapter.capture(scope,[tampered]);
const row=records.get(capture.receipt_ids[0]);row.envelope={...row.envelope,ciphertext:'A'.repeat(40)};
await assert.rejects(()=>adapter.processOne(scope));
assert.equal(row.state,'leased');assert.equal(effects.length,3);
pass('authentication failure leaves lease recoverable before effect');
const malformed={...tampered,change:{...tampered.change,value:{...tampered.change.value,extra:'invalid encoding'}}};
const malformedCapture=await adapter.capture(scope,[malformed]);
const malformedRow=records.get(malformedCapture.receipt_ids[0]);
malformedRow.envelope={...malformedRow.envelope,ciphertext:'!'};
assert.equal(await adapter.processOne(scope),'quarantine');
assert.equal(malformedRow.state,'quarantine');assert.equal(effects.length,3);
pass('structurally malformed envelope quarantined before effect');
await assert.rejects(()=>adapter.capture({...scope,artistId:'a1111111-1111-4111-8111-111111111111'},[item]));pass('resolver mismatch rejected');
const noAck=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,db:{...db,capture:async()=>[]}});
await assert.rejects(()=>noAck.capture(scope,[item]));pass('missing admission acknowledgement rejected');
claimOverride={...row,scope:{...scope,keyVersion:2},fence:1};await assert.rejects(()=>adapter.processOne(scope));pass('wrong claimed key version denied');
// Claim shape is part of the trust boundary. Missing fields are neither
// valid roots nor evidence of corruption in a stored envelope.
const probe=await cipher.seal(scope,crypto.randomUUID(),item);
const validClaim={receiptId:probe.receiptId,scope,parentId:null,envelope:probe,fence:1};
for(const bad of [
 {...validClaim,parentId:undefined},
 {...validClaim,parentId:'not-a-uuid'},
 {...validClaim,receiptId:'not-a-uuid'},
 {...validClaim,scope:null},
 {...validClaim,fence:0}
]){
 let transitions=0;
 const isolated=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,
   db:{claim:async()=>bad,quarantine:async()=>{transitions++;return 'quarantine';},
     effect:async()=>{transitions++;return 'committed';},transfer:async()=>{transitions++;return [];}}});
 await assert.rejects(()=>isolated.processOne(scope));
 assert.equal(transitions,0);
 pass('malformed claim cannot mutate a receipt');
}
const other={...item,change:{...item.change,value:{...item.change.value,future_field:{sample:2}}}};
const repeatedId=crypto.randomUUID();
const ambiguous=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,
 db:{capture:async()=>[repeatedId,repeatedId]}});
await assert.rejects(()=>ambiguous.capture(scope,[item,other]));
pass('distinct fingerprints cannot share one receipt identifier');
assert.deepEqual((await ambiguous.capture(scope,[item,item])).receipt_ids,[repeatedId,repeatedId]);
pass('identical fingerprints may share one receipt identifier');
const noKey=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>{throw new Error('synthetic unavailable key');},
 db:{claim:async()=>validClaim,quarantine:async()=>{throw new Error('unexpected quarantine');}}});
await assert.rejects(()=>noKey.processOne(scope),/synthetic unavailable key/);
pass('unavailable key leaves lease recoverable');
let active=0,maxActive=0;
const bounded=createExternalReceiptAdapter({resolve:async()=>({scope}),
 cipher:async()=>({seal:async(s,id,x)=>{active++;maxActive=Math.max(maxActive,active);
  await new Promise(r=>setTimeout(r,2));try{return await cipher.seal(s,id,x);}finally{active--;}}}),
 db:{capture:async(s,items)=>items.map(x=>x.receiptId)}});
await bounded.capture(scope,Array.from({length:20},(_,i)=>({sample:i})));
assert.ok(maxActive<=8);
pass('encryption work bounded to eight concurrent operations');
for(const outcome of [null,undefined,{},'unexpected']){
 const childId=crypto.randomUUID(),parentId=crypto.randomUUID();
 const envelope=await cipher.seal(scope,childId,{kind:'inbound_message_v1',parent:parentId,item:{type:'text'}});
 const worker=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,
 db:{claim:async()=>({scope,receiptId:childId,parentId,envelope,fence:1}),effect:async()=>outcome}});
 await assert.rejects(()=>worker.processOne(scope));
}
pass('ambiguous child outcome rejected');
const badHistory=await cipher.seal(scope,crypto.randomUUID(),history);
const noQuarantineAck=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,
 db:{claim:async()=>({scope,receiptId:badHistory.receiptId,parentId:null,envelope:badHistory,fence:1}),quarantine:async()=>null}});
await assert.rejects(()=>noQuarantineAck.processOne(scope));
pass('missing quarantine acknowledgement rejected');
const badTransfer=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,
 db:{claim:async()=>validClaim,transfer:async()=>Array(3).fill('invalid')}});
await assert.rejects(()=>badTransfer.processOne(scope));
pass('invalid transfer acknowledgement rejected');
for(const fp of [undefined,null,'',42,'not-a-digest']){
 let called=0;
 const worker=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>({seal:async(s,id,x)=>({...await cipher.seal(s,id,x),fingerprint:fp})}),
 db:{capture:async(s,items)=>{called++;return items.map(x=>x.receiptId);}}});
 await assert.rejects(()=>worker.capture(scope,[item]));
 assert.equal(called,0);
}
pass('malformed sealed fingerprint rejected before storage');
let wrongIdCalls=0;
const wrongSealedId=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>({seal:async(s,id,x)=>cipher.seal(s,crypto.randomUUID(),x)}),
 db:{capture:async(s,items)=>{wrongIdCalls++;return items.map(x=>x.receiptId);}}});
await assert.rejects(()=>wrongSealedId.capture(scope,[item]));
assert.equal(wrongIdCalls,0);
pass('sealed identity must equal proposed row identity before admission');
for(const opened of [null,7,'text',[]]){
 let quarantined=0;
 const worker=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>({open:async()=>opened}),
 db:{claim:async()=>validClaim,quarantine:async()=>{quarantined++;return 'quarantine';}}});
 assert.equal(await worker.processOne(scope),'quarantine');
 assert.equal(quarantined,1);
}
pass('non-object decrypted content quarantined explicitly');
const recoveryItem={kind:'signed_change_v1',change:{field:'messages',value:{metadata:{phone_number_id:scope.phoneNumberId},messages:[{type:'text',text:{body:'synthetic recovery'}}]}}};
const recovered=await adapter.capture(scope,[recoveryItem]);
const recoverRow=records.get(recovered.receipt_ids[0]);
let unavailable=true;
const recovering=createExternalReceiptAdapter({resolve:async()=>({scope}),db,cipher:async()=>({
 seal:cipher.seal,open:async(...args)=>{
  if(unavailable)throw new Error('synthetic transient crypto outage');
  return cipher.open(...args);
 }
})});
await assert.rejects(()=>recovering.processOne(scope));
assert.equal(recoverRow.state,'leased');
assert.equal(effects.length,3);
pass('transient open failure neither quarantines nor commits');
unavailable=false;
// Simulate lease expiry/reclaim in the in-memory fixture only.
recoverRow.state='pending';
assert.equal(await recovering.processOne(scope),'transferred');
assert.equal(recoverRow.fence,2);
assert.equal(await recovering.processOne(scope),'committed');
assert.equal(effects.length,4);
assert.equal(await recovering.processOne(scope),null);
pass('recoverable open succeeds after reclaim with one effect');
console.log('External Worker adapter tests: '+n+'/'+n);

// Dot's four/five deterministic conflict regression. Actual signed handler
// and AES-GCM/HMAC; the storage/effect outcomes are deliberately simulated.
// This is not proof of the external SQL contract or scheduled drain.
const {handleWhatsappWebhook}=await import('../../workers/lib/whatsapp-webhook.js');
const {createHmac}=await import('node:crypto');
const secret='synthetic-long-conflict-batch';
const env={WHATSAPP_KRISTINA_ARTIST_ID:scope.artistId,
 ARTIST_WHATSAPP_KRISTINA_HPRODUCTION:JSON.stringify({phoneNumberId:scope.phoneNumberId,wabaId:scope.wabaId,appSecret:secret})};
for(const conflicts of [4,5]){
 const rows=new Map(), fps=new Map(), canonical=new Map();
 const body='  ### Synthetic brief\n'+('**Detail:** 😀 https://example.invalid/design\n').repeat(150)+'  ';
 assert.ok(Array.from(body).length>4096);
 const messages=Array.from({length:conflicts+1},(_,i)=>({from:'447700910080',id:'wamid.SYNTHETICBATCH'+i,
  timestamp:'1786777200',type:'text',text:{body:i===conflicts?body:'z'.repeat(4097)}}));
 for(let i=0;i<conflicts;i++)canonical.set(messages[i].id,'x'.repeat(4097));
 function admit(items,parentId=null){
  return items.map(envelope=>{
   if(fps.has(envelope.fingerprint))return fps.get(envelope.fingerprint);
   rows.set(envelope.receiptId,{receiptId:envelope.receiptId,envelope,parentId,scope,state:'pending',fence:0});
   fps.set(envelope.fingerprint,envelope.receiptId);return envelope.receiptId;
  });
 }
 let loseAck=true;
 const store={
  async capture(s,items){assert.deepEqual(s,scope);const ids=admit(items);if(loseAck)throw new Error('synthetic ACK loss');return ids;},
  async claim(){const q=[...rows.values()].find(x=>x.state==='pending');if(!q)return null;q.state='leased';q.fence++;return structuredClone(q);},
  async transfer(s,q,children){const ids=admit(children,q.receiptId);rows.get(q.receiptId).state='transferred';return ids;},
  async effect(s,q,item){const old=canonical.get(item.item.id);const result=old!==undefined&&old!==item.item.text.body?'quarantine':'committed';
   if(result==='committed')canonical.set(item.item.id,item.item.text.body);
   rows.get(q.receiptId).state=result;return result;},
  async quarantine(s,q){rows.get(q.receiptId).state='quarantine';return 'quarantine';}
 };
 const worker=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,db:store});
 const payload={object:'whatsapp_business_account',entry:[{id:scope.wabaId,changes:[{field:'messages',value:{metadata:{phone_number_id:scope.phoneNumberId},messages}}]}]};
 const request=()=>{const raw=JSON.stringify(payload);return new Request('https://example.invalid/webhook',{method:'POST',body:raw,headers:{'content-type':'application/json','x-hub-signature-256':'sha256='+createHmac('sha256',secret).update(raw).digest('hex')}});};
 const noDirect={async rpc(){throw new Error('unexpected legacy RPC');}};
 assert.equal((await handleWhatsappWebhook(request(),env,noDirect,worker)).status,503);
 assert.equal(rows.size,1);
 loseAck=false;
 assert.equal((await handleWhatsappWebhook(request(),env,noDirect,worker)).status,200);
 assert.equal(rows.size,1);
 assert.equal(await worker.processOne(scope),'transferred');
 for(let i=0;i<conflicts;i++)assert.equal(await worker.processOne(scope),'quarantine');
 assert.equal(await worker.processOne(scope),'committed');
 assert.equal(await worker.processOne(scope),null);
 assert.equal(canonical.get(messages[conflicts].id),body);
 assert.equal([...rows.values()].filter(x=>x.state==='quarantine').length,conflicts);
 for(const q of rows.values())if(q.state==='quarantine'){
  const decoded=await cipher.open(scope,q.receiptId,q.envelope);
  assert.equal(decoded.item.text.body,'z'.repeat(4097));
  assert.equal(canonical.get(decoded.item.id),'x'.repeat(4097));
 }
 assert.equal((await handleWhatsappWebhook(request(),env,noDirect,worker)).status,200);
 assert.equal(rows.size,conflicts+2);
 assert.equal(await worker.processOne(scope),null);
 pass('signed encrypted fixture: '+conflicts+' conflicts retain original bytes and later long sibling commits once');
}
console.log('External adapter including conflict batches: '+n+'/'+n);
