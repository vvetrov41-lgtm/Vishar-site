// Candidate CRM-side receipt orchestration. The transport and durable
// store are injected trusted ports, not a configured external host.
// No production scheduler or real provider data is authorized here.
const hashRe=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const keyRe=/^cls:[A-Za-z0-9-]{1,150}:rev1:[0-9a-f]{64}$/;
const reasons=new Set(['unavailable','stale_or_unverified','invalid_result','uncertain','inconsistent_result','model_timeout','invalid_output','muse_unavailable','context_stale','hash_mismatch','claim_unknown']);
const allowed={new_enquiry:['tattoo_request'],potential_client:['tattoo_request','price_interest'],existing_client:['client_context'],business_operations:['business_context'],personal:['personal_context'],marketing_spam:['promotion']};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const review=reason=>({state:'review_required',reason,visible:true});
function canonical(x){
 if(x===null||typeof x!=='object')return JSON.stringify(x);
 if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
 return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
}
async function digest(x){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(x)));
 return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
function validDecision(d){
 if(d?.visible!==true)return false;
 if(d.state==='pending_review')return exact(d,['state','reason','visible'])&&reasons.has(d.reason);
 return d.state==='shadow_suggestion'&&exact(d,['state','category','confidence','reason_code','visible'])&&
 Object.hasOwn(allowed,d.category)&&allowed[d.category].includes(d.reason_code)&&typeof d.confidence==='number'&&Number.isFinite(d.confidence)&&d.confidence>=.90&&d.confidence<=1;
}
export async function reconcileMuseDelivery({artistId,eventId,admission,transport,store}={}){
 if(!uuid.test(artistId??'')||!uuid.test(eventId??'')||!keyRe.test(admission?.dedup_key??'')||!hashRe.test(admission?.payload_sha256??'')||admission.rev!==1)
 return review('invalid_admission');
 let response;
 try{response=await transport.read(eventId);}catch{return review('result_unavailable');}
 if(['queued','claimed','revoked','stale','superseded'].includes(response?.status))return review('not_reported');
 if(!exact(response,['status','dedup_key','payload_sha256','rev','decision','result_sha256'])||
 !['reported','pending_review','done'].includes(response.status)||response.dedup_key!==admission.dedup_key||
 response.payload_sha256!==admission.payload_sha256||response.rev!==1||
 !hashRe.test(response.result_sha256??'')||!validDecision(response.decision)||
 (response.status==='reported'&&response.decision.state!=='shadow_suggestion')||
 (response.status==='pending_review'&&response.decision.state!=='pending_review'))return review('invalid_result');
 const {status,result_sha256,...projection}=response;
 if(await digest(projection)!==result_sha256)return review('result_digest_mismatch');
 const write={artistId,eventId,dedup_key:projection.dedup_key,payload_sha256:projection.payload_sha256,result_sha256,decision:projection.decision};
 try{if(!['stored','existing'].includes(await store.persist(write)))return review('persistence_unconfirmed');}catch{return review('persistence_unconfirmed');}
 // No acknowledgement before durable storage. A lost acknowledgement can be
 // recovered by reading the same result and committing idempotently again.
 try{
 const receipt=await transport.receipt({event_id:eventId,result_sha256});
 if(receipt?.received!==true||receipt.done!==true)return review('receipt_unconfirmed');
 if(await store.confirm({artistId,eventId,result_sha256})!=='confirmed')return review('receipt_unconfirmed');
 }catch{return review('receipt_unconfirmed');}
 return {state:'stored',decision:projection.decision,visible:true};
}
