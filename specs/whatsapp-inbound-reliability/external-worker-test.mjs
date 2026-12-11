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
assert.equal(await adapter.processOne(scope),'quarantine');assert.equal(effects.length,3);pass('tampered ciphertext quarantined before effect');
await assert.rejects(()=>adapter.capture({...scope,artistId:'a1111111-1111-4111-8111-111111111111'},[item]));pass('resolver mismatch rejected');
const noAck=createExternalReceiptAdapter({resolve:async()=>({scope}),cipher:async()=>cipher,db:{...db,capture:async()=>[]}});
await assert.rejects(()=>noAck.capture(scope,[item]));pass('missing admission acknowledgement rejected');
claimOverride={...row,scope:{...scope,keyVersion:2},fence:1};await assert.rejects(()=>adapter.processOne(scope));pass('wrong claimed key version denied');
console.log('External Worker adapter tests: '+n+'/'+n);
