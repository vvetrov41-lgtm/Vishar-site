export function createExternalReceiptAdapter({resolve, db, cipher}) {
  const same = (a,b) => ['artistId','integrationKey','wabaId','phoneNumberId'].every(k=>a[k]===b[k]);
  const reject = () => {throw new Error('external_receipt_rejected');};
  const matchScope=(a,b)=>same(a,b)&&['routeId','routeVersion','keyVersion'].every(k=>a[k]===b[k]);
  return {
    async capture(scope,items) {
      const binding=await resolve(scope);
      if(!binding||!same(scope,binding.scope)) reject();
      const c=await cipher(binding.scope);
      const sealed=await Promise.all(items.map(x=>c.seal(binding.scope,crypto.randomUUID(),x)));
      const ids=await db.capture(binding.scope,sealed);
      if(!Array.isArray(ids)||ids.length!==items.length||ids.some(x=>typeof x!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x))) reject();
      return {receipt_ids:ids};
    },
    async processOne(scope) {
      const binding=await resolve(scope);
      if(!binding||!same(scope,binding.scope)) reject();
      const claimed=await db.claim(binding.scope);
      if(claimed===null) return null;
      if(!matchScope(binding.scope,claimed.scope)||!Number.isSafeInteger(claimed.fence)||claimed.fence<1) reject();
      const c=await cipher(binding.scope);
      let item;
      try {item=await c.open(binding.scope,claimed.receiptId,claimed.envelope);}
      catch {return db.quarantine(binding.scope,claimed);}
      if(claimed.parentId!==null) {
        if(item.parent!==claimed.parentId) return db.quarantine(binding.scope,claimed);
        return db.effect(binding.scope,claimed,item);
      }
      const change=item.change;
      const v=change?.value;
      if(item.kind!=='signed_change_v1'||change?.field!=='messages'||v?.metadata?.phone_number_id!==binding.scope.phoneNumberId)
        return db.quarantine(binding.scope,claimed);
      const kids=[];
      const base={metadata:v.metadata,contacts:v.contacts??null,messaging_product:v.messaging_product??null};
      for(const [name,kind] of [['messages','inbound_message_v1'],['statuses','delivery_status_v1']]) {
        if(Array.isArray(v[name])) for(const [n,x] of v[name].entries()) kids.push({kind,parent:claimed.receiptId,ordinal:n,item:x,context:base});
        else if(Object.hasOwn(v,name)) kids.push({kind:'residual_change_v1',parent:claimed.receiptId,item:{[name]:v[name]},context:base});
      }
      const extra=Object.fromEntries(Object.entries(v).filter(([k])=>!['metadata','contacts','messaging_product','messages','statuses'].includes(k)));
      const changeExtra=Object.fromEntries(Object.entries(change).filter(([k])=>!['field','value'].includes(k)));
      if(Object.keys(extra).length||Object.keys(changeExtra).length) kids.push({kind:'residual_change_v1',parent:claimed.receiptId,item:{extra,changeExtra},context:base});
      if(!kids.length||kids.length>1000) return db.quarantine(binding.scope,claimed);
      const sealed=await Promise.all(kids.map(x=>c.seal(binding.scope,crypto.randomUUID(),x)));
      const ids=await db.transfer(binding.scope,claimed,sealed);
      if(!Array.isArray(ids)||ids.length!==kids.length) reject();
      return 'transferred';
    },
  };
}
