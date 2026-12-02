import { verifyResendEvent } from './resend-correspondence-webhook.mjs';
const WEBHOOK_PATH='/v1/webhooks/resend-correspondence';
const WEBHOOK_HOST='gmail.vishartattoo.com';
const MAX_BYTES=65536;
function respond(status,code) {
  return new Response(JSON.stringify({status:code}),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
}
async function boundedRawBody(request) {
  const declared=request.headers.get('content-length');
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>MAX_BYTES))throw Error('body_too_large');
  if(!request.body)throw Error('body_invalid');
  const reader=request.body.getReader();
  const chunks=[];let size=0;
  try {
    while(true){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>MAX_BYTES){await reader.cancel();throw Error('body_too_large');}
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
export async function handleResendCorrespondenceWebhook(request,env,backendRpc,nowSeconds=Math.floor(Date.now()/1000)) {
  const url=new URL(request.url);
  if(url.hostname!==WEBHOOK_HOST||url.pathname!==WEBHOOK_PATH||url.search)return null;
  if(request.method!=='POST')return respond(405,'method_not_allowed');
  const secret=env?.RESEND_CORRESPONDENCE_WEBHOOK_SECRET;
  if(typeof secret!=='string'||!secret.startsWith('whsec_'))return respond(503,'unavailable');
  let event;
  try {
    event=await verifyResendEvent({rawBody:await boundedRawBody(request),headers:request.headers,secret,nowSeconds});
  } catch(error) {
    return respond(error?.message==='body_too_large'?413:401,'invalid_event');
  }
  if(!event)return respond(200,'ignored');
  try {
    const result=await backendRpc('service_record_resend_delivery_event',{
      p_event_id:event.eventId,p_provider_message_id:event.providerMessageId,p_event_type:event.type,
      p_sender:event.from,p_recipients:event.to,p_rfc_message_id:event.rfcMessageId,p_occurred_at:event.createdAt,
    });
    if(result==='retry')return respond(503,'retry');
    if(['recorded','duplicate','ignored'].includes(result))return respond(200,result);
  } catch {}
  // Never log raw requests, signatures, credentials or provider response.
  return respond(503,'unavailable');
}
