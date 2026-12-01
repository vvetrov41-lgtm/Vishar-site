// Native MCP diagnostics are separate from the normal operator registry.
// Default off; use an authenticated, fixed first-party service binding only.
import { McpPluginActionError } from './mcp-plugin-actions.js';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const operations=Object.freeze({
  crm_start_meta_booking_diagnostic:'start',
  crm_get_meta_booking_diagnostic:'status',
  crm_retry_meta_booking_diagnostic:'retry',
  crm_cancel_meta_booking_diagnostic:'cancel',
});
const idSchema={type:'string',format:'uuid'};
function tool(name,description,properties,required,readOnly) {
  return Object.freeze({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
    annotations:{readOnlyHint:readOnly,destructiveHint:false,openWorldHint:false,idempotentHint:readOnly},
    securitySchemes:[{type:'oauth2',scopes:['email']}]});
}
export const META_BOOKING_DIAGNOSTIC_TOOLS=Object.freeze([
  tool('crm_start_meta_booking_diagnostic',
    'Start an owner-authorized isolated synthetic booking validation. No real enquiry or normal Lead. Use when asked to diagnose booking-to-Meta delivery. Server selects the active verified test context; never request or expose credentials. Does not verify a real browser, provider receipt or deduplication.',
    {scenario:{type:'string',enum:['consent_granted','consent_denied']}},['scenario'],false),
  tool('crm_get_meta_booking_diagnostic','Read redacted evidence for a previously returned diagnostic run. Provider receipt is not proof of browser Lead or deduplication.',
    {event_id:idSchema},['event_id'],true),
  tool('crm_retry_meta_booking_diagnostic','Resume an existing authorized synthetic diagnostic only when its retry is due. Reuses the same event ID, at most three attempts. Check status and retryEligible first. Never creates a real enquiry or sends to a live Pixel.',
    {event_id:idSchema},['event_id'],false),
  tool('crm_cancel_meta_booking_diagnostic','Cancel a specific diagnostic run. Does not cancel a real booking or undo an in-flight provider request.',
    {event_id:idSchema},['event_id'],false),
]);
export function metaBookingDiagnosticTools(env) {
  return env?.MCP_META_BOOKING_DIAGNOSTICS_ENABLED==='true'
    && typeof env?.META_DIAGNOSTIC_SERVICE?.fetch==='function' ? META_BOOKING_DIAGNOSTIC_TOOLS : [];
}
export function metaBookingDiagnosticTool(name,env) {
  return metaBookingDiagnosticTools(env).find(entry=>entry.name===name) || null;
}
function invalid(){throw new McpPluginActionError('diagnostic_unavailable','Diagnostic service unavailable or result unconfirmed.',503);}
const SAFE_ERRORS=new Set(['meta_rate_limited','meta_provider_unavailable','meta_auth_rejected',
  'meta_request_rejected','meta_response_invalid','meta_timeout','meta_network_error',
  'meta_access_token_missing','meta_diagnostic_run_invalid','meta_diagnostic_unavailable',
  'meta_connector_error','expired']);
const BLOCKERS=new Set(['not_pending','provider_not_ready','retry_time_unconfirmed','not_due']);
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
function projection(action,value,args) {
  if(!value || typeof value!=='object')return invalid();
  if(action==='start'){
    if(!['intake_recorded','intake_unconfirmed','issuance_unconfirmed','unavailable'].includes(value.outcome))return invalid();
    if(['intake_recorded','intake_unconfirmed'].includes(value.outcome)&&!UUID.test(value.eventId??''))return invalid();
    if(value.outcome==='intake_recorded'&&value.consentGranted!==(args.scenario==='consent_granted'))return invalid();
    return {outcome:value.outcome,...(UUID.test(value.eventId??'')?{eventId:value.eventId}:{}),
      ...(value.outcome==='intake_recorded'?{consentGranted:value.consentGranted,syntheticFixture:true}:{}),
      realBrowserFormVerified:false,providerReceiptVerified:false,browserLeadVerified:false,deduplicationVerified:false};
  }
  if(value.eventId!==args.event_id)return invalid();
  if(action==='cancel'){
    if(value.cancelled!==true)return invalid();
    return {eventId:args.event_id,cancelled:true};
  }
  if(!['complete','not_recorded'].includes(value.intakeState)
    || !['not_queued','pending','leased','succeeded','failed','expired'].includes(value.deliveryState)
    || !Number.isInteger(value.attempts)||value.attempts<0||value.attempts>3
    || typeof value.cancelled!=='boolean'||typeof value.expired!=='boolean'
    || !(value.consentGranted===null||typeof value.consentGranted==='boolean'))return invalid();
  return {eventId:args.event_id,intakeState:value.intakeState,deliveryState:value.deliveryState,
    attempts:value.attempts,cancelled:value.cancelled,expired:value.expired,consentGranted:value.consentGranted,
    referenceCount:Number.isInteger(value.referenceCount)&&value.referenceCount>=1&&value.referenceCount<=6?value.referenceCount:null,
    nextAttemptAt:timestamp(value.nextAttemptAt),
    providerAcknowledgedAt:value.deliveryState==='succeeded'?timestamp(value.providerAcknowledgedAt):null,
    errorCode:SAFE_ERRORS.has(value.errorCode)?value.errorCode:null,
    retryEligible:value.retryEligible===true && value.consentGranted===true && !value.cancelled && !value.expired
      && ['pending','leased'].includes(value.deliveryState)&&value.attempts<3,
    retryBlocker:BLOCKERS.has(value.retryBlocker)?value.retryBlocker:null,
    providerReceiptVerified:value.deliveryState==='succeeded',realBrowserFormVerified:false,
    browserLeadVerified:false,deduplicationVerified:false};
}
export async function callMetaBookingDiagnosticTool(entry,args,request,env) {
  const action=operations[entry.name];
  if(!action||!metaBookingDiagnosticTool(entry.name,env))return invalid();
  const auth=request.headers.get('authorization')||'';
  if(!/^Bearer [A-Za-z0-9._~-]{20,8192}$/.test(auth))throw new McpPluginActionError('authentication_required','CRM authentication is required.',401);
  let response;
  try{
    response=await env.META_DIAGNOSTIC_SERVICE.fetch(new Request('https://tattooai.internal/internal/meta-booking-diagnostic/'+action,{
      method:'POST',redirect:'manual',headers:{authorization:auth,'content-type':'application/json'},body:JSON.stringify(args),
    }));
  }catch{return invalid();}
  if(response.status===403)throw new McpPluginActionError('permission_denied','Diagnostic access denied.',403);
  if(!response.ok)return invalid();
  let value;try{const raw=await response.text();if(raw.length>8192)return invalid();value=JSON.parse(raw);}catch{return invalid();}
  return projection(action,value,args);
}
