// Offline integration candidate only. No active Worker imports this module.
// Secrets remain in the selected Worker binding; never include them in evidence.
import { resolveProviderBinding } from '../../workers/lib/provider-routing.js';
import { GRAPH_API_VERSION } from '../../workers/lib/whatsapp.js';
import { __testing as proposal } from '../../workers/lib/whatsapp-reviewed-proposals.js';
import { readableCount, readableBookingSendAllowed } from '../../workers/lib/readable-booking-contract.mjs';

const ARTIST='a1111111-1111-4111-8111-111111111111';
const ID=/^[0-9]{5,32}$/;
const GENERATION=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function selected(env,route){
  if(route?.artist_id!==ARTIST||route?.kind!=='whatsapp_message'
    ||route?.integration_type!=='whatsapp'||route?.provider!=='meta_cloud_api')throw new Error('readable_booking_route_invalid');
  const {credentials}=resolveProviderBinding(env,route);
  const {wabaId,phoneNumberId,credentialGeneration,accessToken}=credentials;
  if(typeof wabaId!=='string'||!ID.test(wabaId)
    ||typeof phoneNumberId!=='string'||!ID.test(phoneNumberId)
    ||typeof credentialGeneration!=='string'||!GENERATION.test(credentialGeneration)
    ||typeof accessToken!=='string'||accessToken.length<20||/\s/.test(accessToken))
    throw new Error('readable_booking_binding_invalid');
  return {wabaId,phoneNumberId,credentialGeneration,accessToken};
}

async function getCompleteList(binding,edge,fields,fetchImpl){
  // Never follow provider-supplied next URLs; they may contain a token.
  // Fail closed on incomplete pages until bounded cursor traversal is reviewed.
  const url=new URL('https://graph.facebook.com/'+GRAPH_API_VERSION+'/'+binding.wabaId+'/'+edge);
  url.searchParams.set('fields',fields);
  url.searchParams.set('limit','100');
  const r=await fetchImpl(url.toString(),{
    method:'GET',redirect:'manual',headers:{Authorization:'Bearer '+binding.accessToken,Accept:'application/json'},
  });
  if(!r.ok)throw new Error('readable_booking_provider_read_failed');
  const body=await r.json();
  if(!Array.isArray(body?.data)||body.data.length>100||body.paging?.next)
    throw new Error('readable_booking_provider_list_incomplete');
  return body.data;
}

// Returns only provider identity metadata, not token, customer data or raw API results.
// nowMs is injected only for isolated deterministic tests; production must use clock.
export async function readBindingEvidence(env,route,target,fetchImpl,nowMs=Date.now()){
  const binding=selected(env,route);
  if(target?.artist_id!==route.artist_id||target?.integration_key!==route.integration_key
    ||readableCount(target?.template_name)===null)throw new Error('readable_booking_target_invalid');
  const expected=proposal.definition(target);
  const phones=await getCompleteList(binding,'phone_numbers','id',fetchImpl);
  if(phones.filter(x=>x?.id===binding.phoneNumberId).length!==1)
    throw new Error('readable_booking_phone_not_in_waba');
  const rows=await getCompleteList(binding,'message_templates','id,name,status,language,category,components',fetchImpl);
  const matching=rows.filter(x=>x?.name===expected.name&&x?.language===expected.language);
  if(matching.length!==1||matching[0].status!=='APPROVED'
    ||typeof matching[0].id!=='string'||!ID.test(matching[0].id)
    ||!Array.isArray(matching[0].components)
    ||matching[0].components.length!==2
    ||matching[0].components.filter(c=>c?.type==='BODY').length!==1
    ||matching[0].components.filter(c=>c?.type==='BUTTONS').length!==1
    ||!proposal.matches(matching[0],expected))
    throw new Error('readable_booking_provider_contract_invalid');
  return {artistId:route.artist_id,integrationKey:route.integration_key,templateName:expected.name,
    language:expected.language,wabaId:binding.wabaId,phoneNumberId:binding.phoneNumberId,
    credentialGeneration:binding.credentialGeneration,providerTemplateId:matching[0].id,
    verifiedAt:new Date(nowMs).toISOString()};
}

// Called against the authoritative DB opt-in and evidence before send intent.
// This check is an additional guard; it does not itself authorize a send.
export function bindingEvidenceMatches(env,route,message,approved,optIn,nowMs=Date.now()){
  const n=readableCount(message?.templateName);
  // The old focused evidence-only tests supply no body. Use synthetic
  // nonempty parameters, exercising the exact shared runtime identity gate.
  return readableBookingSendAllowed({...env,WHATSAPP_READABLE_BOOKING_V5_ENABLED:'true'},route,{
    ...message,bodyParameters:n===null?[]:Array(n+4).fill('test'),
    readableApproval:approved,readableOptIn:optIn,
  },nowMs);
}
