// Read-only metadata eligibility gate for a durable history reference.
// A verified mailbox and a leased, scoped reference are required from the
// caller. This is not wired to a scheduler or an external classifier yet.
import {mailboxAddresses,extractEmails} from './google-gmail.js';
import {readBoundedJson} from './gmail-inbound-history.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{4,255}$/.test(x);
const review=reason=>({state:'review_required',reason});
const ignored=reason=>({state:'not_inbound',reason});

export function evaluateGmailInboundMetadata(message,ref,mailboxEmail){
  const owned=mailboxAddresses(mailboxEmail);
  if(!id(ref?.message_id)||!id(ref?.thread_id)||!owned.size||
     message?.id!==ref.message_id||message.threadId!==ref.thread_id)
    return review('reference_unverified');
  if(!Array.isArray(message.labelIds)||!message.labelIds.every(x=>typeof x==='string')||
     !Array.isArray(message.payload?.headers)) return review('metadata_incomplete');
  const headers=new Map();
  for(const h of message.payload.headers){
    if(typeof h?.name!=='string'||typeof h.value!=='string'||h.value.length>8192)
      return review('metadata_incomplete');
    const name=h.name.toLowerCase();
    if(!['from','to','cc','bcc'].includes(name))continue;
    if(headers.has(name))return review('metadata_ambiguous');
    headers.set(name,h.value);
  }
  const from=[...extractEmails(headers.get('from'))];
  const recipients=['to','cc','bcc'].flatMap(k=>[...extractEmails(headers.get(k))]);
  const labels=new Set(message.labelIds);
  // A provider label alone (spam/trash/sent) never hides an external enquiry.
  // Preserve ambiguous cases for the operator rather than silently discard.
  if(from.length!==1)return review('sender_ambiguous');
  const own=owned.has(from[0]);
  if(own&&labels.has('DRAFT'))return ignored('verified_own_draft');
  if(own&&labels.has('SENT')&&!recipients.some(x=>owned.has(x)))return ignored('verified_own_sent');
  if(own||labels.has('SENT')||labels.has('DRAFT'))return review('direction_ambiguous');
  if(labels.has('SPAM')||labels.has('TRASH'))return review('provider_filtered');
  if(!recipients.some(x=>owned.has(x)))return review('recipient_unverified');
  return {state:'inbound_verified'};
}

export async function inspectGmailInboundReference({accessToken,ref,mailboxEmail,fetchImpl=fetch}={}){
  if(!id(ref?.message_id)||!id(ref?.thread_id)||!mailboxAddresses(mailboxEmail).size||
     typeof accessToken!=='string'||!/^[\x21-\x7e]{1,8192}$/.test(accessToken))
    return review('reference_unverified');
  const url=new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages/'+encodeURIComponent(ref.message_id));
  url.searchParams.set('format','metadata');
  for(const h of ['From','To','Cc','Bcc'])url.searchParams.append('metadataHeaders',h);
  try{
    const response=await fetchImpl(url.toString(),{method:'GET',redirect:'manual',
      headers:{authorization:'Bearer '+accessToken,accept:'application/json'},signal:AbortSignal.timeout(5000)});
    if(response.status!==200){
      try{void response.body?.cancel().catch(()=>{});}catch{}
      return review(response.status===404?'reference_missing':'metadata_unavailable');
    }
    return evaluateGmailInboundMetadata(await readBoundedJson(response,65536),ref,mailboxEmail);
  }catch{return review('metadata_unavailable');}
}
