// Reviewed booking v5 transport contract. No provider calls or secret logging.
import { resolveProviderBinding } from './provider-routing.js';
const VLADIMIR='a1111111-1111-4111-8111-111111111111';
const counts=new Map([
  ['booking_card_tattoo_cash_single_v5',1],
  ['booking_card_tattoo_cash_pair_v5',2],
  ...Array.from({length:10},(_,i)=>['booking_card_tattoo_cash_group_'+(i+3)+'_v5',i+3]),
]);
export const readableCount=name=>counts.get(name)??null;
// Reject misspelled/new versions instead of treating them as legacy cards.
export const isReadableFamily=name=>typeof name==='string'&&/^booking_card_tattoo_cash_(single|pair|group)/.test(name);
export function readableBody(name,parameters){
  const n=readableCount(name);
  if(n===null||!Array.isArray(parameters)||parameters.length!==n+4
    ||parameters.some(x=>typeof x!=='string'||!x.trim()||x.length>1024||/[\r\n\t]| {5}/.test(x)))return null;
  return [
    'Hi '+parameters[0]+',','',
    n>1?'Your tattoo sessions are confirmed for:':'Your tattoo session is confirmed for:',
    '',...parameters.slice(1,n+1).map((x,i)=>'• '+(n>2?'Session '+(i+1)+': ':'')+x),
    '', 'Payment details:', 'Total cost: '+parameters[n+1],
    'Deposit received: '+parameters[n+2],'Remaining balance: '+parameters[n+3],
    '', 'Cash payment is preferred, if convenient for you.',
    '', 'See you then! If you have any questions, just message me here.',
  ].join('\n');
}
export function readableAllowed(name,language,artistId,parameters){
  if(language!=='en_GB'||artistId!==VLADIMIR)return false;
  const body=readableBody(name,parameters);
  return body!==null&&new TextEncoder().encode(body).length<=1024;
}

const ID=/^[0-9]{5,32}$/;
const GENERATION=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_AGE=24*60*60*1000;
const EPOCH=/^[1-9][0-9]{0,18}$/;

// The flag alone cannot permit a send: require matching private evidence
// from the authoritative booking resolver. The existing SQL returns neither
// approval nor opt-in; thus this code remains dormant after Worker rollout.
export function readableBookingSendAllowed(env,route,message,nowMs=Date.now()){
  if(env?.WHATSAPP_READABLE_BOOKING_V5_ENABLED!=='true'
    ||!readableAllowed(message?.templateName,message?.language,route?.artist_id,message?.bodyParameters)
    ||route?.kind!=='whatsapp_message'||route?.integration_type!=='whatsapp'
    ||route?.provider!=='meta_cloud_api')return false;
  const approved=message?.readableApproval,optIn=message?.readableOptIn;
  try{
    const {credentials}=resolveProviderBinding(env,route);
    const {wabaId,phoneNumberId,credentialGeneration,accessToken}=credentials;
    if(typeof wabaId!=='string'||!ID.test(wabaId)
      ||typeof phoneNumberId!=='string'||!ID.test(phoneNumberId)
      ||typeof credentialGeneration!=='string'||!GENERATION.test(credentialGeneration)
      ||typeof accessToken!=='string'||accessToken.length<20||/\s/.test(accessToken)
      ||optIn?.enabled!==true||approved?.status!=='APPROVED'||approved?.lastFailureCode!==null
      ||typeof approved.authorityEpoch!=='string'||!EPOCH.test(approved.authorityEpoch)
      ||approved.authorityEpoch!==optIn.authorityEpoch
      ||typeof approved.evidenceRevision!=='string'||!GENERATION.test(approved.evidenceRevision))
      return false;
    const date=Date.parse(approved.verifiedAt);
    if(!Number.isFinite(nowMs)||!Number.isFinite(date)||date>nowMs||date<=nowMs-MAX_AGE)return false;
    const identity={artistId:route.artist_id,integrationKey:route.integration_key,
      templateName:message.templateName,language:message.language,wabaId,phoneNumberId,credentialGeneration};
    for(const [key,value] of Object.entries(identity))
      if(approved[key]!==value||optIn[key]!==value)return false;
    return typeof approved.providerTemplateId==='string'&&ID.test(approved.providerTemplateId)
      &&approved.providerTemplateId===optIn.providerTemplateId;
  }catch{return false;}
}

// The authoritative intent transaction must return the exact deadline from
// the approval it actually checked. A bare legacy proceed=true is not v5
// permission. The deadline alone cannot distinguish same-time revisions.
// The transaction returns the exact non-secret authority identity it locked.
export function readableBookingIntentMatches(message,deadline,authority){
  const a=message?.readableApproval;
  const verified=Date.parse(a?.verifiedAt);
  if(typeof deadline!=='string'||!Number.isFinite(verified)
    ||Date.parse(deadline)!==verified+MAX_AGE
    ||!authority||typeof authority!=='object'||Array.isArray(authority)
    ||typeof a?.authorityEpoch!=='string'||!EPOCH.test(a.authorityEpoch)
    ||typeof a.evidenceRevision!=='string'||!GENERATION.test(a.evidenceRevision))return false;
  const keys=['artistId','integrationKey','templateName','language','wabaId','phoneNumberId',
    'credentialGeneration','providerTemplateId','authorityEpoch','evidenceRevision'];
  return keys.every(key=>typeof a[key]==='string'&&a[key]===authority[key]);
}
