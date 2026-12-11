import assert from 'node:assert/strict';
import { createWhatsappReceiptCipher, isMalformedWhatsappReceiptEnvelope } from '../workers/lib/whatsapp-receipt-crypto.js';
const scope={routeId:'66666666-6666-4666-8666-666666666666',artistId:'a1111111-1111-4111-8111-111111111111',integrationKey:'vladimir-production',wabaId:'200000000001',phoneNumberId:'100000000001',routeVersion:1,keyVersion:1};
const a='10000000-0000-4000-8000-000000000001',b='10000000-0000-4000-8000-000000000002';
const key=crypto.getRandomValues(new Uint8Array(32)),mac=crypto.getRandomValues(new Uint8Array(32));
const cipher=await createWhatsappReceiptCipher(key,mac);
let n=0;
function check(ok,label){assert.ok(ok,label);n++;console.log('PASS: '+label);}
async function rejects(fn,label){await assert.rejects(fn,e=>e.code==='whatsapp_receipt_crypto_invalid'&&e.message==='whatsapp_receipt_crypto_invalid');n++;console.log('PASS: '+label);}
const item={kind:'signed_change_v1',change:{field:'messages',value:{body:'synthetic secret 😀',list:[1,null,true]}}};
const first=await cipher.seal(scope,a,item);
const second=await cipher.seal(scope,b,{change:item.change,kind:item.kind});
assert.deepEqual(await cipher.open(scope,a,first),item);check(true,'round trip of signed change');
check(first.fingerprint===second.fingerprint,'key order and receipt identity do not alter dedupe fingerprint');
check(first.nonce!==second.nonce&&first.ciphertext!==second.ciphertext,'independent nonce and ciphertext');
check(!JSON.stringify(first).includes('synthetic secret'),'no plaintext in envelope');
await rejects(()=>cipher.open(scope,a,second),'whole envelope swapped to another row');
await rejects(()=>cipher.open(scope,a,{...second,receiptId:a}),'paired ciphertext and fingerprint swap rejected');
for(const [k,v] of Object.entries({routeId:'77777777-7777-4777-8777-777777777777',artistId:'a2222222-2222-4222-8222-222222222222',integrationKey:'kristina-production',wabaId:'200000000002',phoneNumberId:'100000000002',routeVersion:2,keyVersion:2})) {
 await rejects(()=>cipher.open({...scope,[k]:v},a,first),'wrong '+k+' rejected');
}
for(const k of ['nonce','ciphertext','fingerprint']) {
 const s=first[k];await rejects(()=>cipher.open(scope,a,{...first,[k]:(s[0]==='A'?'B':'A')+s.slice(1)}),'modified '+k+' rejected');
}
await rejects(()=>cipher.open(scope,a,{...first,ciphertext:first.ciphertext+'='}),'noncanonical encoding rejected');
await rejects(()=>cipher.seal(scope,'bad',item),'invalid row identity rejected');
await rejects(()=>cipher.seal(scope,a,{body:'x'.repeat(262144)}),'oversized content rejected');
await rejects(()=>createWhatsappReceiptCipher(key,key),'same key cannot serve encryption and fingerprint');
await rejects(()=>createWhatsappReceiptCipher(new Uint8Array(16),mac),'invalid key length rejected');
const other=await createWhatsappReceiptCipher(crypto.getRandomValues(new Uint8Array(32)),mac);
await rejects(()=>other.open(scope,a,first),'wrong encryption key rejected');
const otherMac=await createWhatsappReceiptCipher(key,crypto.getRandomValues(new Uint8Array(32)));
await rejects(()=>otherMac.open(scope,a,first),'wrong fingerprint key rejected after authenticated decryption');
await rejects(()=>cipher.seal({...scope,routeId:[scope.routeId]},a,item),'route identity must be a string');
await rejects(()=>cipher.seal({...scope,phoneNumberId:Number(scope.phoneNumberId)},a,item),'provider identity must be a string');
await rejects(()=>cipher.seal(scope,a,{list:new Array(1)}),'sparse non-JSON arrays rejected');
check(Object.isFrozen(first)&&Object.isFrozen(cipher),'envelope and API immutable');
// Exercise the actual cipher path, not only a stub adapter.
for(const method of ['decrypt','verify']){
 const original=crypto.subtle[method];
 try{
  crypto.subtle[method]=async()=>{throw new DOMException('synthetic transient failure','OperationError');};
  await assert.rejects(()=>cipher.open(scope,a,first),e=>e.code==='whatsapp_receipt_crypto_invalid'&&!isMalformedWhatsappReceiptEnvelope(e));
 }finally{crypto.subtle[method]=original;}
 assert.deepEqual(await cipher.open(scope,a,first),item);
 check(true,'transient '+method+' failure remains recoverable');
}
await assert.rejects(()=>cipher.open(scope,a,{...first,ciphertext:'!'}),isMalformedWhatsappReceiptEnvelope);
check(true,'impossible ciphertext encoding is positively malformed');
await assert.rejects(()=>cipher.open(scope,a,{...first,version:2}),e=>!isMalformedWhatsappReceiptEnvelope(e));
check(true,'unsupported format version remains recoverable');
await assert.rejects(()=>other.open(scope,a,first),e=>!isMalformedWhatsappReceiptEnvelope(e));
await assert.rejects(()=>otherMac.open(scope,a,first),e=>!isMalformedWhatsappReceiptEnvelope(e));
check(true,'wrong encryption or fingerprint key is not proof of corruption');
check(!isMalformedWhatsappReceiptEnvelope({code:'whatsapp_receipt_crypto_invalid'}),'generic error cannot impersonate structural evidence');
console.log('WhatsApp receipt crypto tests: '+n+'/'+n);
