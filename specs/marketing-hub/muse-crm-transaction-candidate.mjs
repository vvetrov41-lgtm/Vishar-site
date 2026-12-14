// Offline adapter for the CRM/Postgres candidate. No route/binding added.
// resolveCurrent performs trusted credential verification; mode is selected by
// the server route, not request JSON. RPC is an allowlisted CRM Worker client.
import {validateMuseBatch} from './muse-data-provider-candidate.mjs';
import {sameMuseReceiptBinding} from './muse-provider-binding/binding.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const replies={401:'unauthorized',403:'forbidden',404:'receipt_not_found',409:'conflict',422:'invalid_batch',503:'unavailable'};
const result=(status)=>({status,body:{code:replies[status]}});
export async function runMuseCrmTransaction({mode,credential,input,resolveCurrent,rpc,clock=Date.now}={}){
  if(!['admit','reconcile'].includes(mode)||typeof resolveCurrent!=='function'||typeof rpc!=='function')
    return result(503);
  if(typeof credential!=='string'||credential.length<32||credential.length>512||/[^\x21-\x7e]/.test(credential))
    return result(401);
  try {
    const resolved=await resolveCurrent(credential);
    if(!resolved) return result(401);
    const {credentialId,grant,provenance:p}=resolved;
    const now=clock();
    if(!Number.isSafeInteger(now)||now<=0) return result(503);
    if(typeof credentialId!=='string'||!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(credentialId)
       ||!sameMuseReceiptBinding(p,p)||grant?.provider!==p.provider||grant?.artist!==p.artistRef
       ||grant?.account!==p.storageAccount||grant.active!==true||grant.permission!=='muse:admit'
       ||!Number.isSafeInteger(grant.expires_at)||grant.expires_at<=now||grant.policy?.account_ref!==p.accountRef)
      return result(mode==='reconcile'?404:403);
    const args={p_credential_id:credentialId,p_expected_binding:p,p_batch:input};
    if(mode==='admit'){
      const checked=validateMuseBatch(input,grant.policy,now);
      if(!checked.ok) return result(checked.code==='policy'?503:422);
      args.p_batch=checked.normalized;
      args.p_expected_policy=grant.policy;
    }
    const saved=await rpc(mode==='admit'?'service_muse_m08_admit':'service_muse_m08_reconcile',args);
    if((saved?.status===200||(mode==='admit'&&saved?.status===201))
      &&typeof saved.receipt_id==='string'&&uuid.test(saved.receipt_id))
      return {status:saved.status,body:{receipt_id:saved.receipt_id}};
    const valid=mode==='admit'?[403,409,422]:[404];
    return result(valid.includes(saved?.status)?saved.status:503);
  } catch { return result(503); }
}
