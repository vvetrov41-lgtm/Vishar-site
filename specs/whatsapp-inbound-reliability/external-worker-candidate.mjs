import { isMalformedWhatsappReceiptEnvelope } from '../../workers/lib/whatsapp-receipt-crypto.js';

export function createExternalReceiptAdapter({resolve, db, cipher}) {
  const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const uuid = x => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
  const same = (a,b) => isObject(a) && isObject(b) && ['artistId','integrationKey','wabaId','phoneNumberId'].every(k=>a[k]===b[k]);
  const reject = () => {throw new Error('external_receipt_rejected');};
  const matchScope=(a,b)=>same(a,b)&&['routeId','routeVersion','keyVersion'].every(k=>a[k]===b[k]);
  async function sealBatch(c,scope,items) {
    if (!Array.isArray(items) || items.length<1 || items.length>1000) reject();
    const sealed=[];
    // Limit concurrent crypto calls and stop starting new work on failure.
    for(let i=0;i<items.length;i+=8) {
      sealed.push(...await Promise.all(items.slice(i,i+8).map(async x=>{
        const id=crypto.randomUUID();
        const envelope=await c.seal(scope,id,x);
        if(!isObject(envelope)||envelope.receiptId!==id
          ||typeof envelope.fingerprint!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(envelope.fingerprint)) reject();
        return envelope;
      })));
    }
    return sealed;
  }
  function validateAck(ids,sealed) {
    if(!Array.isArray(ids)||ids.length!==sealed.length||!ids.every(uuid)) reject();
    const byId=new Map(),byFingerprint=new Map();
    for(let i=0;i<ids.length;i++) {
      const id=ids[i],fp=sealed[i].fingerprint;
      if ((byId.has(id)&&byId.get(id)!==fp)||(byFingerprint.has(fp)&&byFingerprint.get(fp)!==id)) reject();
      byId.set(id,fp);byFingerprint.set(fp,id);
    }
  }
  async function quarantine(scope,claimed) {
    const result=await db.quarantine(scope,claimed);
    if(result!=='quarantine') reject();
    return result;
  }
  return {
    async capture(scope,items) {
      const binding=await resolve(scope);
      if(!binding||!same(scope,binding.scope)) reject();
      const c=await cipher(binding.scope);
      const sealed=await sealBatch(c,binding.scope,items);
      const ids=await db.capture(binding.scope,sealed);
      validateAck(ids,sealed);
      return {receipt_ids:ids};
    },
    async processOne(scope) {
      const binding=await resolve(scope);
      if(!binding||!same(scope,binding.scope)) reject();
      const claimed=await db.claim(binding.scope);
      if(claimed===null) return null;
      if(!isObject(claimed)||!matchScope(binding.scope,claimed.scope)||!uuid(claimed.receiptId)
        ||!Number.isSafeInteger(claimed.fence)||claimed.fence<1
        ||(claimed.parentId!==null&&!uuid(claimed.parentId))||!isObject(claimed.envelope)) reject();
      const c=await cipher(binding.scope);
      let item;
      try {item=await c.open(binding.scope,claimed.receiptId,claimed.envelope);}
      catch(error) {
        if(isMalformedWhatsappReceiptEnvelope(error)) return quarantine(binding.scope,claimed);
        // Unknown failures, including wrong key/failed authentication, leave
        // the fenced lease recoverable. Do not surface raw runtime errors.
        reject();
      }
      if(!isObject(item)) return quarantine(binding.scope,claimed);
      if(claimed.parentId!==null) {
        if(item.parent!==claimed.parentId) return quarantine(binding.scope,claimed);
        const result=await db.effect(binding.scope,claimed,item);
        if(!['committed','quarantine','pending'].includes(result)) reject();
        return result;
      }
      const change=item.change;
      const v=change?.value;
      if(item.kind!=='signed_change_v1'||change?.field!=='messages'||v?.metadata?.phone_number_id!==binding.scope.phoneNumberId)
        return quarantine(binding.scope,claimed);
      const kids=[];
      const base={metadata:v.metadata,contacts:v.contacts??null,messaging_product:v.messaging_product??null};
      for(const [name,kind] of [['messages','inbound_message_v1'],['statuses','delivery_status_v1']]) {
        if(Array.isArray(v[name])) for(const [n,x] of v[name].entries()) kids.push({kind,parent:claimed.receiptId,ordinal:n,item:x,context:base});
        else if(Object.hasOwn(v,name)) kids.push({kind:'residual_change_v1',parent:claimed.receiptId,item:{[name]:v[name]},context:base});
      }
      const extra=Object.fromEntries(Object.entries(v).filter(([k])=>!['metadata','contacts','messaging_product','messages','statuses'].includes(k)));
      const changeExtra=Object.fromEntries(Object.entries(change).filter(([k])=>!['field','value'].includes(k)));
      if(Object.keys(extra).length||Object.keys(changeExtra).length) kids.push({kind:'residual_change_v1',parent:claimed.receiptId,item:{extra,changeExtra},context:base});
      if(!kids.length||kids.length>1000) return quarantine(binding.scope,claimed);
      const sealed=await sealBatch(c,binding.scope,kids);
      const ids=await db.transfer(binding.scope,claimed,sealed);
      validateAck(ids,sealed);
      if(new Set(ids).size!==ids.length) reject();
      return 'transferred';
    },
  };
}
