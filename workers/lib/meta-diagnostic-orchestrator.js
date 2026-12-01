// ChatGPT-first orchestration candidate. Only a trusted authenticated gateway
// may supply authorizeTestContext/issueRun; no model-provided routing, token,
// form fields, contact data, image or provider credentials. No live route yet.
import { DIAGNOSTIC_EMAIL, DIAGNOSTIC_FIELD } from './diagnostic-booking-validation.js';
import { handleDiagnosticIntake } from '../routes/meta-booking-diagnostics.js';

const ORIGIN = 'https://vishartattoo.com';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE = /^TEST[0-9]{1,20}$/;
// A fixed synthetic 1x1 PNG, not a client photograph.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0XkAAAAASUVORK5CYII=';

function fixture(run, consentGranted) {
  const form = new FormData();
  const fields = {
    idempotencyKey:run.eventId, [DIAGNOSTIC_FIELD]:run.token,
    formSchema:'enquiry-v2', projectDetails:JSON.stringify({
      areas:[{region:'arm',placements:['forearm'],work:['new']}],
      styles:['black_grey'],sizeNotes:'Synthetic diagnostic reference, 18 cm',
    }),name:'Diagnostic fixture',email:DIAGNOSTIC_EMAIL,phone:'',preferredReply:'Email',
    timing:'Flexible',idea:'Synthetic diagnostic fixture only',discoverySource:'instagram',
    website:'',source:'/booking/',privacyAcknowledged:'true',privacyNoticeVersion:'2026-09-09',
    metaAdsMeasurementConsent:consentGranted?'granted':'denied',
    ...(consentGranted?{metaAdsSourceUrl:ORIGIN+'/booking/'}:{}),
  };
  for (const [key,value] of Object.entries(fields)) form.set(key,value);
  const bytes=Uint8Array.from(atob(PNG), character=>character.charCodeAt(0));
  form.append('designReferences',new Blob([bytes],{type:'image/png'}),'synthetic-reference.png');
  return form;
}

export async function startChatGptMetaDiagnostic(env, {
  authorizeTestContext, issueRun, backend,
} = {}) {
  if (env?.META_BOOKING_DIAGNOSTICS_ENABLED !== 'true'
    || env?.META_BOOKING_DIAGNOSTICS_CHATGPT_ENABLED !== 'true'
    || typeof authorizeTestContext !== 'function' || typeof issueRun !== 'function'
    || typeof backend?.claimRun !== 'function' || typeof backend?.persistEvidence !== 'function')
    return {outcome:'unavailable'};
  let context;
  try { context=await authorizeTestContext(); }
  catch { return {outcome:'unavailable'}; }
  if (context?.ownerAuthorized !== true || context.testSessionAuthorized !== true
    || !UUID.test(context.artistId ?? '') || !CODE.test(context.testEventCode ?? '')
    || typeof context.consentGranted !== 'boolean') return {outcome:'unavailable'};
  let run;
  try { run=await issueRun({artistId:context.artistId,testEventCode:context.testEventCode}); }
  catch { return {outcome:'issuance_unconfirmed'}; }
  if (!UUID.test(run?.eventId ?? '') || !/^[0-9a-f]{64}$/.test(run?.token ?? ''))
    return {outcome:'issuance_unconfirmed'};
  // Credential is kept within this backend call, never returned to the model.
  const eventId=run.eventId;
  try {
    const request=new Request(ORIGIN+'/internal-test/booking-diagnostic',{
      method:'POST',headers:{Origin:ORIGIN},body:fixture(run,context.consentGranted),
    });
    const response=await handleDiagnosticIntake(request,env,backend);
    const result=await response.json();
    if (!response.ok || result?.diagnosticOnly !== true || result.eventId !== eventId
      || result.intakeState !== 'complete' || result.consentGranted !== context.consentGranted)
      return {outcome:'intake_unconfirmed',eventId};
    return {outcome:'intake_recorded',eventId,consentGranted:result.consentGranted,
      syntheticFixture:true,realBrowserFormVerified:false,providerReceiptVerified:false,
      browserLeadVerified:false,deduplicationVerified:false};
  } catch { return {outcome:'intake_unconfirmed',eventId}; }
}
