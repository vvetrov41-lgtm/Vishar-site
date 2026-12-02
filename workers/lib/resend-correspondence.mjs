// Resend transport for Vladimir's ordinary CRM correspondence.
// The database route (crm_private.resend_correspondence_routes) decides
// whether a reserved job uses Resend; this module only builds and sends one
// already-reserved request. It never retries and never falls back to Gmail.
export const RESEND_ARTIST='a1111111-1111-4111-8111-111111111111';
export const RESEND_INTEGRATION='google_gmail_vladimir';
export const RESEND_MAILBOX='vvetrov41@gmail.com';
export const RESEND_SENDER='info@vishartattoo.com';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL=/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const RFC_ID=/^<[^\s<>]+>$/;
const MAX_RETRY_MS=23*60*60*1000;

function cleanEmail(value) {
  return typeof value==='string'&&value.length<=254&&EMAIL.test(value)?value.toLowerCase():null;
}
// Temporarily reuse the owner's existing domain-scoped sending credential.
// No additional secret or permission expansion is required.
function validKey(value) { return typeof value==='string'&&/^re_[A-Za-z0-9_-]{12,}$/.test(value); }
function bounded(value,max) { return typeof value==='string'&&value.trim().length>0&&value.length<=max&&!value.includes('\0'); }
function validRfcId(value) { return bounded(value,998)&&RFC_ID.test(value)&&!/[\r\n]/.test(value); }

// Worker-side kill switch plus the fixed artist/mailbox binding. The final
// test/live decision is made under the outbox lock by the reservation RPC.
export function resendRouteCandidate(env,target) {
  return env?.VISHAR_ENVIRONMENT==='production'&&env?.RESEND_CORRESPONDENCE_ENABLED==='true'
    &&validKey(env?.LEAD_MAGNET_RESEND_API_KEY)
    &&target?.artist_id===RESEND_ARTIST&&target?.integration_key===RESEND_INTEGRATION
    &&target?.mailbox_email===RESEND_MAILBOX&&target?.delivery_allowed===true;
}

export function prepareResendRequest(env,target,message,{preparedAt,now=Date.now()}={}) {
  // Only trusted server-owned target and a previously persisted attempt may enter.
  if(!resendRouteCandidate(env,{...target,delivery_allowed:true}))throw Error('resend_correspondence_disabled');
  if(target?.delivery_allowed!==true)throw Error('resend_correspondence_scope_invalid');
  const to=cleanEmail(message?.toEmail);
  if(!to||to!==cleanEmail(target.client_email)||to===RESEND_SENDER)
    throw Error('resend_correspondence_recipient_invalid');
  if(!UUID.test(message?.emailMessageId||'')||message.emailMessageId!==target.email_message_id||
     !bounded(message.subject,300)||/[\r\n]/.test(message.subject)||!bounded(message.body,40000)||
     (message.htmlBody!=null&&!bounded(message.htmlBody,30000)))
    throw Error('resend_correspondence_message_invalid');
  // Resend retains idempotency keys for 24 hours; stop conservatively before expiry.
  if(!Number.isFinite(preparedAt)||!Number.isFinite(now)||preparedAt>now||now-preparedAt>=MAX_RETRY_MS)
    throw Error('resend_correspondence_attempt_expired');
  const headers={'X-Vishar-Email-ID':message.emailMessageId.toLowerCase()};
  if(message.inReplyTo!=null) {
    if(!validRfcId(message.inReplyTo))throw Error('resend_correspondence_headers_invalid');
    headers['In-Reply-To']=message.inReplyTo;
  }
  if(message.references!=null&&message.references!=='') {
    if(!bounded(message.references,4096)||/[\r\n]/.test(message.references)||
      !message.references.split(/ +/).every(validRfcId))
      throw Error('resend_correspondence_headers_invalid');
    headers.References=message.references;
  }
  return {
    key:'crm-email/'+message.emailMessageId.toLowerCase(),
    payload:{from:'Vladimir Vishar <'+RESEND_SENDER+'>',to:[to],
      // Blind mailbox copy: CRM history, thread linkage and reply matching read
      // the Gmail copy (identified by X-Vishar-Email-ID), never a Resend UUID.
      ...(to!==RESEND_MAILBOX?{bcc:[RESEND_MAILBOX]}:{}),
      subject:message.subject,text:message.body,
      ...(message.htmlBody!=null?{html:message.htmlBody}:{}),reply_to:RESEND_SENDER,headers}
  };
}

// Never retry in the adapter. An uncertain result must be persisted and reconciled;
// no fallback to Gmail. Return a Resend receipt, never fabricate a Gmail ID.
export async function sendResendCorrespondence(env,target,message,options={}) {
  const {key,payload}=prepareResendRequest(env,target,message,options);
  const fetchImpl=options.fetchImpl||fetch;
  let response;
  try {
    response=await fetchImpl('https://api.resend.com/emails',{method:'POST',redirect:'manual',
      headers:{Authorization:'Bearer '+env.LEAD_MAGNET_RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':key},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
  } catch { throw Error('resend_correspondence_uncertain'); }
  if(!response.ok) {
    if((response.status>=300&&response.status<400)||response.status===409||response.status>=500)throw Error('resend_correspondence_uncertain');
    if(response.status===429)throw Error('resend_correspondence_rate_limited');
    throw Error('resend_correspondence_rejected');
  }
  let data;
  try {data=await response.json();}catch{throw Error('resend_correspondence_uncertain');}
  if(!UUID.test(data?.id||''))throw Error('resend_correspondence_uncertain');
  return {provider:'resend',providerMessageId:data.id.toLowerCase(),acceptance:'accepted'};
}
