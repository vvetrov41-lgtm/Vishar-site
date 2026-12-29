// Purpose-specific protected CRM receipt custody. No default fetch/credentials,
// no public artifact. Existing service-role RPCs only after approved migration.
import {createHash} from 'node:crypto';
import {digest} from './private-photo-scope-switch-core.mjs';
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const sha=b=>createHash('sha256').update(b).digest('hex');
const need=(v,c)=>{if(!v)throw Error(c)};
const SHA=/^[0-9a-f]{64}$/;
const allow=new Set(['service_store_image_preview_switch_receipt','service_read_image_preview_switch_receipt','service_image_preview_switch_custody_state']);
export function createPrivatePhotoReceiptPort({rpc,verifiedMigrationGate,protectedOwnerLock,readOnlyReceiptIdentity}){
 need(typeof rpc==='function'&&typeof verifiedMigrationGate==='function'&&typeof protectedOwnerLock==='function'&&typeof readOnlyReceiptIdentity==='function','receipt_authority_missing');
 const call=async(name,args)=>{need(allow.has(name),'rpc_denied');return rpc(name,args)};
 const authority=async()=>need(await verifiedMigrationGate()===true&&await protectedOwnerLock()===true,'receipt_authority_lost');
 async function read(kind,hash){
  need(['on','off','rollback'].includes(kind)&&SHA.test(hash),'receipt_selector');
  const text=await call('service_read_image_preview_switch_receipt',{p_kind:kind,p_private_digest:hash});
  need(typeof text==='string'&&sha(text)===hash,'receipt_readback_missing');
  return JSON.parse(text);
 }
 return {
  async preflight(operation){
   await authority();
   const state=await call('service_image_preview_switch_custody_state',{});
   need(typeof state?.on==='boolean'&&typeof state.off==='boolean'&&typeof state.rollback==='boolean','receipt_state_unknown');
   need(operation==='on'?!state.on&&!state.off&&!state.rollback:operation==='off'&&state.on&&!state.off&&!state.rollback,'receipt_already_used_or_unresolved');
   return true;
  },
  async persistOwnReceipt({kind,record,privateDigest}){
   await authority();
   const text=JSON.stringify(stable(record));need(sha(text)===privateDigest&&digest(record)===privateDigest&&Buffer.byteLength(text)<=32768,'receipt_digest');
   const result=await call('service_store_image_preview_switch_receipt',{p_kind:kind,p_private_digest:privateDigest,p_record_text:text});
   // RPC ambiguity/mismatched response is HOLD; never repeat store.
   need(result?.persisted===true&&result.kind===kind&&result.privateDigest===privateDigest,'receipt_store_unknown');
   const found=await read(kind,privateDigest);
   need(digest(found)===privateDigest,'receipt_readback_mismatch');
   return {persisted:true,kind,privateDigest};
  },
  async verifyOnReceipt(receipt,privateDigest){
   await authority();
   const r=await read('on',privateDigest);
   const exact={version:r.version,deployment:r.deployment,token:r.token,annotations:r.annotations,approvalSource:r.approvalSource,approvalMarker:r.approvalMarker,payloadSha:r.payloadSha};
   need(digest(exact)===digest(receipt)&&await readOnlyReceiptIdentity(exact)===true,'receipt_authority_mismatch');
   return true;
  }
 };
}
