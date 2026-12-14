import {sendResendCorrespondence,resendRouteCandidate,RESEND_SENDER} from './resend-correspondence.mjs';

export {resendRouteCandidate};

// Errors raised before or without any accepted provider request: never sent.
const NOT_SENT=new Set(['resend_correspondence_rejected','resend_correspondence_rate_limited',
  'resend_correspondence_attempt_expired','resend_correspondence_message_invalid',
  'resend_correspondence_headers_invalid','resend_correspondence_recipient_invalid',
  'resend_correspondence_scope_invalid','resend_correspondence_disabled']);

async function sha256Hex(value) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
}

// Returns null only when the database route says this job is not a Resend job
// (route off, or test route and recipient not allow-listed). That decision is
// made before any provider call. Every later problem throws or records a
// terminal Resend receipt: never a Gmail fallback.
export async function dispatchResendCorrespondence({job,env,db,target,workerId,fetchImpl,subject,inReplyTo=null,references=null,threadContextId=null,gmailThreadId=null}) {
  if(!resendRouteCandidate(env,target))return null;
  const message={toEmail:target.client_email,emailMessageId:job.email_message_id,subject,body:job.body,
    htmlBody:job.html_body??null,inReplyTo:inReplyTo||null,references:references||null};
  // The database route decides eligibility first, so Resend-only limits never
  // affect a job that stays on Gmail. The hash binds the exact message fields;
  // transport validation runs after reservation and, on failure, records a
  // terminal rejection before any provider call.
  const hash=await sha256Hex(JSON.stringify(message));
  const reserved=await db.backendRpc('service_reserve_resend_correspondence',{
    p_outbox_id:job.outbox_id,p_worker_id:workerId,p_payload_sha256:hash,p_subject:subject,
    p_thread_context_id:threadContextId,p_gmail_thread_id:gmailThreadId,
  });
  if(reserved?.routed===false)return null;
  if(reserved?.reserved!==true||reserved.email_message_id!==job.email_message_id)throw Error('resend_correspondence_reservation_denied');
  let state='uncertain',providerId=null,blockedCode=null;
  try{
    // A reservation is durable duplicate protection, not a perpetual send
    // permit. Revalidate booking cards after the reservation response and
    // before the synchronous provider handoff. Never fall back to Gmail.
    if(target.configuration?.booking_card_reply_in_existing_thread===true){
      let current;
      try{
        const rows=await db.backendRpc('service_resolve_gmail_outbox_target',{
          p_outbox_id:job.outbox_id,p_worker_id:workerId,
        });
        current=Array.isArray(rows)&&rows.length===1?rows[0]:null;
      }catch{ /* no provider request has started */ }
      if(!current||current.delivery_allowed!==true
        ||current.outbox_id!==job.outbox_id||current.email_message_id!==job.email_message_id
        ||current.artist_id!==target.artist_id||current.client_id!==target.client_id
        ||current.enquiry_id!==target.enquiry_id||current.client_email!==target.client_email
        ||current.integration_key!==target.integration_key||current.mailbox_email!==target.mailbox_email
        ||current.configuration?.booking_card_reply_in_existing_thread!==true){
        blockedCode='resend_correspondence_booking_card_obsolete';
        throw Error(blockedCode);
      }
    }
    const preparedAt=Date.parse(reserved.prepared_at);
    const sent=await sendResendCorrespondence(env,target,message,{preparedAt,fetchImpl});
    providerId=sent.providerMessageId;state='accepted';
  }catch(error){
    if(blockedCode||NOT_SENT.has(error?.message))state='rejected';
  }
  const receipt=await db.backendRpc('service_record_resend_correspondence',{p_outbox_id:job.outbox_id,p_worker_id:workerId,p_payload_sha256:hash,p_state:state,p_provider_message_id:providerId});
  if(receipt?.state!==state)throw Error('resend_correspondence_receipt_unconfirmed');
  return {outbox_id:job.outbox_id,outcome:state==='accepted'?'sent':state,provider:'resend',
    ...(state==='accepted'?{}:{error_code:blockedCode||'resend_correspondence_'+state})};
}

const ID=/^[A-Za-z0-9_-]{4,255}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RFC_ID=/^<[^\s<>]+>$/;
const EMAIL=/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;

function header(message,name) {
  const wanted=name.toLowerCase();
  const row=(message?.payload?.headers||[]).find(h=>String(h?.name||'').toLowerCase()===wanted);
  return typeof row?.value==='string'?row.value.trim():null;
}

// Find the blind Gmail copy of one accepted Resend message. Identity is the
// exact X-Vishar-Email-ID we set plus our sender and recipient, not a subject
// or date guess. The search is pinned to a window around acceptance and
// paged with a hard bound, so a busy recipient cannot push the copy out of
// reach. Returns Gmail IDs and the RFC Message-ID Resend generated.
const COPY_WINDOW_BEFORE=300, COPY_WINDOW_AFTER=6*3600, COPY_PAGE=25, COPY_PAGES=4;
export async function findResendMailboxCopy(gmailFetch,{emailMessageId,clientEmail,acceptedAt}) {
  const accepted=Math.floor(Date.parse(acceptedAt)/1000);
  if(!UUID.test(emailMessageId||'')||!EMAIL.test(clientEmail||'')||!Number.isFinite(accepted))throw Error('resend_copy_candidate_invalid');
  const q=`from:${RESEND_SENDER} to:${clientEmail} after:${accepted-COPY_WINDOW_BEFORE} before:${accepted+COPY_WINDOW_AFTER}`;
  let pageToken=null;
  for(let page=0;page<COPY_PAGES;page++){
    const listing=await gmailFetch(`/gmail/v1/users/me/messages?maxResults=${COPY_PAGE}&q=${encodeURIComponent(q)}`
      +(pageToken?`&pageToken=${encodeURIComponent(pageToken)}`:''));
    const ids=(Array.isArray(listing?.messages)?listing.messages:[]).map(m=>m?.id).filter(id=>ID.test(id||'')).slice(0,COPY_PAGE);
    for(const id of ids){
      const message=await gmailFetch(`/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata`
        +'&metadataHeaders=X-Vishar-Email-ID&metadataHeaders=Message-ID&metadataHeaders=From&metadataHeaders=To');
      if(header(message,'X-Vishar-Email-ID')?.toLowerCase()!==emailMessageId.toLowerCase())continue;
      const from=String(header(message,'From')||'').toLowerCase();
      const to=String(header(message,'To')||'').toLowerCase();
      const rfc=header(message,'Message-ID');
      if(!from.includes(RESEND_SENDER)||!to.includes(clientEmail.toLowerCase())||!ID.test(message?.id||'')
        ||!ID.test(message?.threadId||'')||!rfc||rfc.length>998||!RFC_ID.test(rfc))return null;
      return {gmailMessageId:message.id,gmailThreadId:message.threadId,rfcMessageId:rfc};
    }
    pageToken=typeof listing?.nextPageToken==='string'&&/^[A-Za-z0-9_-]{1,512}$/.test(listing.nextPageToken)?listing.nextPageToken:null;
    if(!pageToken)break;
  }
  return null;
}

// Bounded post-send reconciliation: expire abandoned reservations as
// uncertain (never resend), then bind accepted messages to their Gmail copy.
export async function reconcileResendCorrespondence({env,db,openGmail}) {
  if(env?.RESEND_CORRESPONDENCE_ENABLED!=='true')return {skipped:true};
  await db.backendRpc('service_expire_resend_correspondence_reservations',{});
  const candidates=await db.backendRpc('service_list_resend_copy_checks',{});
  if(!Array.isArray(candidates)||candidates.length>3)throw Error('resend_copy_candidate_scope_invalid');
  if(!candidates.length)return {skipped:false,checked:0,matched:0};
  // Opened only when there is work; read-only Gmail access of the pinned mailbox.
  const gmailFetch=await openGmail();
  let matched=0;
  for(const c of candidates){
    let copy=null;
    try{copy=await findResendMailboxCopy(gmailFetch,{emailMessageId:c.email_message_id,clientEmail:c.client_email,acceptedAt:c.accepted_at});}
    catch(error){if(error?.message==='resend_copy_candidate_invalid')continue;throw error;}
    await db.backendRpc('service_record_resend_mailbox_copy',{p_email_message_id:c.email_message_id,
      p_gmail_message_id:copy?.gmailMessageId??null,p_gmail_thread_id:copy?.gmailThreadId??null,p_rfc_message_id:copy?.rfcMessageId??null});
    if(copy)matched++;
  }
  return {skipped:false,checked:candidates.length,matched};
}
