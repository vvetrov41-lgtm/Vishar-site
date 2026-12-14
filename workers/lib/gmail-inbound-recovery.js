// Bounded recovery inventory for a verified mailbox. A durable recovery
// generation must capture profile.historyId BEFORE inventory starts.
// Completing a list is not proof of complete coverage: Gmail pagination can
// change, and deleted messages cannot be reconstructed. Do not reset a cursor.
import {readBoundedJson} from './gmail-inbound-history.js';
const h=x=>typeof x==='string'&&/^[1-9][0-9]{0,39}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{4,255}$/.test(x);
const token=x=>typeof x==='string'&&x.length>0&&x.length<=4096&&!/[\x00-\x20\x7f]/.test(x);
const review=reason=>({state:'review_required',reason});
function valid(s){
 return s&&typeof s==='object'&&h(s.anchor)&&typeof s.generation==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(s.generation)
  &&(s.page===null||token(s.page))&&s.phase==='inventory';
}
export function planRecoveryInventory(checkpoint,response){
 if(!valid(checkpoint))return review('invalid_recovery_checkpoint');
 if(!response||typeof response!=='object'||Array.isArray(response))return review('invalid_inventory');
 const rows=Object.hasOwn(response,'messages')?response.messages:[];
 const next=Object.hasOwn(response,'nextPageToken')?response.nextPageToken:null;
 if(!Array.isArray(rows)||rows.length>100||(next!==null&&(!token(next)||next===checkpoint.page)))return review('invalid_inventory');
 const refs=new Map();
 for(const row of rows){
  if(!id(row?.id)||!id(row?.threadId))return review('invalid_inventory_reference');
  if(refs.has(row.id)&&refs.get(row.id)!==row.threadId)return review('inventory_conflict');
  refs.set(row.id,row.threadId);
 }
 return {state:'commit_required',expected:{...checkpoint},
   next:{...checkpoint,page:next,phase:next===null?'inventory_exhausted':'inventory'},
   candidates:[...refs].map(([message_id,thread_id])=>({message_id,thread_id}))};
}
export async function readRecoveryInventory(accessToken,checkpoint,fetchImpl=fetch){
 if(!valid(checkpoint)||typeof accessToken!=='string'||!/^[\x21-\x7e]{1,8192}$/.test(accessToken))throw new Error('invalid_recovery_scope');
 const url=new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
 url.searchParams.set('maxResults','100');
 url.searchParams.set('includeSpamTrash','true');
 if(checkpoint.page!==null)url.searchParams.set('pageToken',checkpoint.page);
 const response=await fetchImpl(url.toString(),{method:'GET',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{authorization:'Bearer '+accessToken,accept:'application/json'}});
 if(response.status!==200){try{void response.body?.cancel().catch(()=>{});}catch{}throw new Error('inventory_unavailable');}
 return readBoundedJson(response,262144);
}
export async function captureRecoveryInventoryPage(checkpoint,{readPage,commitPage}){
 if(!valid(checkpoint))return review('invalid_recovery_checkpoint');
 let response;
 try{response=await readPage(checkpoint);}catch{return review('inventory_unavailable');}
 const plan=planRecoveryInventory(checkpoint,response);
 if(plan.state!=='commit_required')return plan;
 try{if(await commitPage(plan)!=='committed')return review('inventory_commit_unconfirmed');}
 catch{return review('inventory_commit_unconfirmed');}
 // Even an exhausted inventory remains a review-required recovery. A separate
 // fenced catch-up from the frozen anchor, coverage evidence and approval of
 // any irrecoverable gap are required before replacing the normal checkpoint.
 return {state:plan.next.phase==='inventory_exhausted'?'review_required':'committed',
  reason:plan.next.phase==='inventory_exhausted'?'inventory_exhausted_not_reconciled':null,
  more:plan.next.phase==='inventory',candidate_count:plan.candidates.length};
}
