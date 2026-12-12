// Read-only metadata eligibility gate for a durable history reference.
// A verified mailbox and a leased, scoped reference are required from the
// caller. This is not wired to a scheduler or an external classifier yet.
import {mailboxAddresses} from './google-gmail.js';
import {readBoundedJson} from './gmail-inbound-history.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{4,255}$/.test(x);
const review=reason=>({state:'review_required',reason});
const ignored=reason=>({state:'not_inbound',reason});

// Conservative mailbox syntax, not a general RFC 5322 parser. Reject
// unsupported groups, comments, quoted local parts and malformed lists.
// A display name is never searched for an address.
function parseMailboxList(value) {
  if(value===undefined)return [];
  if(typeof value!=='string'||/[\r\n\x00-\x1f\x7f]/.test(value))return null;
  if(!value.trim())return [];
  const parts=[];let quoted=false,escaped=false,start=0;
  for(let i=0;i<value.length;i++){
    const c=value[i];
    if(escaped){escaped=false;continue;}
    if(quoted&&c==='\\'){escaped=true;continue;}
    if(c==='"'){quoted=!quoted;continue;}
    if(c===','&&!quoted){parts.push(value.slice(start,i));start=i+1;}
  }
  if(quoted||escaped)return null;
  parts.push(value.slice(start));
  const addr=/^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
  const result=[];
  for(const raw of parts){
    const part=raw.trim();
    // Only a bare addr-spec or a single angle-address with an optional
    // plain/quoted display name is recognized. No nested angle addresses.
    const angle=/^(?:(?:"(?:[^"\\\r\n]|\\.)*"|[^"<>@(),:;\\]+)\s*)?<([^<>\s]+)>$/.exec(part);
    const address=angle?angle[1]:part;
    if(address.length>254||!addr.test(address)||address.startsWith('.')||address.includes('..')||address.includes('.@'))return null;
    result.push(address.toLowerCase());
  }
  return result;
}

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
  const from=parseMailboxList(headers.get('from'));
  const lists=['to','cc','bcc'].map(k=>parseMailboxList(headers.get(k)));
  if(from===null||lists.some(x=>x===null))return review('metadata_ambiguous');
  const recipients=lists.flat();
  const labels=new Set(message.labelIds);
  // A provider label alone (spam/trash/sent) never hides an external enquiry.
  // Preserve ambiguous cases for the operator rather than silently discard.
  if(from.length!==1)return review('sender_ambiguous');
  const own=owned.has(from[0]);
  if(own&&labels.has('DRAFT'))return ignored('verified_own_draft');
  if(own&&labels.has('SENT')&&recipients.length>0&&!recipients.some(x=>owned.has(x)))return ignored('verified_own_sent');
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
