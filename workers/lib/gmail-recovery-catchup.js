// Candidate catch-up port. No runtime mounting, provider identity enrollment
// or gap completion. Trusted caller binds verified mailbox and recovery
// generation; storage must fence every page with the original checkpoint.
import {captureOnePage} from './gmail-inbound-page.js';
import {readGmailHistoryPage} from './gmail-inbound-history.js';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const dec=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(x);
const review=reason=>({state:'review_required',reason});
export async function runRecoveryCatchupPage({enabled,bindingId,generation,accessToken,store,fetchImpl=fetch,now=Date.now()}={}){
 if(enabled!==true)return {state:'disabled'};
 if(!uuid(bindingId)||!uuid(generation)||typeof accessToken!=='string'||!/^[\x21-\x7e]{1,8192}$/.test(accessToken))return review('scope_unverified');
 if(typeof store?.claim!=='function'||typeof store?.commit!=='function'||typeof store?.expired!=='function')return review('store_unavailable');
 const scope={binding_id:bindingId,generation};
 let c;
 try{c=await store.claim(scope);}catch{return review('claim_unavailable');}
 if(c?.state==='idle')return {state:'idle'};
 if(c?.state==='review_required')return review(['awaiting_review','history_expired'].includes(c.reason)?c.reason:'recovery_unavailable');
 if(c?.state!=='claimed'||!dec(c.revision)||!dec(c.epoch)||c.epoch==='0'||typeof c.lease_until!=='string'||
 !Number.isFinite(now)||!Number.isFinite(Date.parse(c.lease_until))||Date.parse(c.lease_until)<=now||
 typeof c.checkpoint?.start!=='string'||!/^[1-9][0-9]{0,39}$/.test(c.checkpoint.start)||
 !(c.checkpoint.page===null||typeof c.checkpoint.page==='string'&&c.checkpoint.page.length>0&&c.checkpoint.page.length<=4096&&!/[\x00-\x20\x7f]/.test(c.checkpoint.page)))return review('invalid_claim');
 const identity={...scope,revision:c.revision,epoch:c.epoch};
 const result=await captureOnePage(c.checkpoint,{
 readPage:cp=>readGmailHistoryPage(accessToken,cp,fetchImpl),
 commitPage:plan=>store.commit({...identity,...plan})
 });
 if(result.reason==='history_expired'){
 try{if(await store.expired({...identity,expected:c.checkpoint})!=='recorded')return review('gap_unconfirmed');}
 catch{return review('gap_unconfirmed');}
 }
 if(result.state==='committed'&&!result.more)return review('awaiting_review');
 return result;
}
