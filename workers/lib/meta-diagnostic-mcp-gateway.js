// Internal MCP handoff. Uses the signed-in actor for authorization and owner
// RPCs, backend credentials only for the narrowly scoped diagnostic intake.
import { startChatGptMetaDiagnostic } from './meta-diagnostic-orchestrator.js';
import { createMetaDiagnosticBackend } from './meta-diagnostic-backend.js';
import { processMetaBookingDiagnostic } from './meta-diagnostic-delivery.js';
const PREFIX='/internal/meta-booking-diagnostic/';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE=/^TEST[0-9]{1,20}$/;
const ACTIONS=new Set(['start','status','cancel']);
const HEADERS={'cache-control':'no-store','x-content-type-options':'nosniff'};
function reply(status,body){return Response.json(body,{status,headers:HEADERS});}
function action(request){
  try{
    const url=new URL(request.url);
    if(url.origin!=='https://tattooai.internal'||url.search||url.hash||!url.pathname.startsWith(PREFIX))return null;
    const name=url.pathname.slice(PREFIX.length);
    return ACTIONS.has(name)?name:null;
  }catch{return null;}
}
export function isMetaDiagnosticMcpPath(request){
  // Reserve the namespace even on public hosts or malformed query strings.
  // The handler performs the stricter internal-host and operation checks.
  try{return new URL(request.url).pathname.startsWith(PREFIX);}
  catch{return false;}
}

function actorGateway(request,env,fetchImpl){
  const auth=request.headers.get('authorization')||'';
  const url=env?.SUPABASE_URL;
  const key=env?.SUPABASE_PUBLISHABLE_KEY;
  if(!/^Bearer [A-Za-z0-9._~-]{20,8192}$/.test(auth)||typeof url!=='string'
    ||!/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url)||typeof key!=='string'||key.length<20)throw Error('unavailable');
  const base=url.replace(/\/$/,'');
  // Accept the dedicated Plugin OAuth client only. PostgREST independently
  // verifies the actual signed bearer on every call before evaluating claims.
  const jwt=auth.slice(7).split('.');
  let claims;
  try{claims=JSON.parse(atob(jwt[1].replace(/-/g,'+').replace(/_/g,'/')));}catch{throw Error('unavailable');}
  if(typeof env.MCP_PLUGIN_OAUTH_CLIENT_ID!=='string'||!env.MCP_PLUGIN_OAUTH_CLIENT_ID
    ||claims.client_id!==env.MCP_PLUGIN_OAUTH_CLIENT_ID)throw Error('unavailable');
  async function rpc(name,args){
    const response=await fetchImpl(base+'/rest/v1/rpc/'+name,{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(10000),
      headers:{authorization:auth,apikey:key,'content-type':'application/json',accept:'application/json'},
      body:JSON.stringify(args),
    });
    if(!response.ok)throw Error('rpc_unavailable');
    const raw=await response.text();if(raw.length>32768)throw Error('rpc_unavailable');
    return JSON.parse(raw);
  }
  return {
    context:()=>rpc('gpt_artist_context',{p_artist_id:null}),
    owner:()=>rpc('is_owner',{}),
    issue:(artistId,testEventCode)=>rpc('issue_meta_booking_diagnostic',{p_artist_id:artistId,p_test_event_code:testEventCode}),
    status:eventId=>rpc('get_meta_booking_diagnostic',{p_event_id:eventId}),
    cancel:eventId=>rpc('cancel_meta_booking_diagnostic',{p_event_id:eventId}),
  };
}
export async function handleMetaDiagnosticMcpRequest(request,env,{fetchImpl=fetch,now=()=>Date.now()}={}){
  const name=action(request);
  if(!name||request.method!=='POST'||env?.META_BOOKING_DIAGNOSTICS_ENABLED!=='true'
    ||env?.META_BOOKING_DIAGNOSTICS_CHATGPT_ENABLED!=='true')return reply(404,{outcome:'unavailable'});
  let args;
  try{
    const body=await request.text();if(body.length>1024)return reply(400,{outcome:'unavailable'});
    args=JSON.parse(body);
    if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length!==1)return reply(400,{outcome:'unavailable'});
    if(name==='start'?!['consent_granted','consent_denied'].includes(args.scenario):!UUID.test(args.event_id??''))return reply(400,{outcome:'unavailable'});
  }catch{return reply(400,{outcome:'unavailable'});}
  let actor,artistId;
  try{
    actor=actorGateway(request,env,fetchImpl);
    const context=await actor.context();
    artistId=context?.active_artist_id;
    if(!UUID.test(artistId??'')||context.requires_selection!==false
      ||!context.artists?.some(a=>a.id===artistId&&a.slug==='vladimir')
      ||await actor.owner()!==true)return reply(403,{outcome:'unavailable'});
  }catch{return reply(403,{outcome:'unavailable'});}
  if(name==='start'){
    // This is an explicit, short-lived, server-managed test context. Never
    // infer an active Meta session from a model argument or a normal Pixel.
    // A future verified provider/session integration must provision it.
    // Bind the attested test context to this exact isolated dataset. A
    // context obtained for any live Pixel is unusable here.
    const isolatedDataset=env.META_DIAGNOSTIC_ISOLATED_DATASET_ID;
    if(isolatedDataset!=='2246231750105085'
      ||env.META_DIAGNOSTIC_VERIFIED_TEST_DATASET_ID!==isolatedDataset)
      return reply(503,{outcome:'unavailable'});
    const code=env.META_DIAGNOSTIC_VERIFIED_TEST_CODE;
    const expires=Date.parse(env.META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT??'');
    const current=now();
    if(!CODE.test(code??'')||!Number.isFinite(expires)||expires<=current||expires>current+900000)
      return reply(503,{outcome:'unavailable'});
    let backend;try{backend=createMetaDiagnosticBackend(env,fetchImpl);}catch{return reply(503,{outcome:'unavailable'});}
    const result=await startChatGptMetaDiagnostic(env,{
      authorizeTestContext:async()=>({ownerAuthorized:true,testSessionAuthorized:true,artistId,testEventCode:code,
        consentGranted:args.scenario==='consent_granted'}),
      issueRun:async({artistId,testEventCode})=>{
        const run=await actor.issue(artistId,testEventCode);
        if(run?.datasetId!==isolatedDataset)throw Error('diagnostic_dataset_mismatch');
        return run;
      },
      backend,
    });
    // One bounded first attempt, after durable synthetic intake. Do not
    // consume a lease while provider dispatch is disabled or unprovisioned.
    // A read-only status call never performs a provider write.
    if(result.outcome==='intake_recorded' && result.consentGranted===true
      && env.META_DIAGNOSTIC_PROVIDER_SEND_ENABLED==='true'
      && typeof env.META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN==='string'
      && env.META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN.trim()
      && expires>now()+10000){
      try{
        await processMetaBookingDiagnostic(env,result.eventId,{
          ...backend,fetchImpl,now:()=>Math.floor(now()/1000),
        });
      }catch{/* Do not claim a receipt on unconfirmed delivery. */}
    }
    // The readback, not the first attempt's return, is the evidence source.
    return reply(200,result);
  }
  try{
    const eventId=args.event_id;
    const status=await actor.status(eventId);
    if(status?.eventId!==eventId)return reply(403,{outcome:'unavailable'});
    if(name==='cancel'){
      if(await actor.cancel(eventId)!==true)return reply(409,{outcome:'unavailable'});
      return reply(200,{eventId,cancelled:true});
    }
    // Explicitly project only safe status fields. No credentials, contact,
    // provider raw error or configuration is sent back to MCP.
    return reply(200,{eventId,intakeState:status.intakeState,deliveryState:status.deliveryState,
      attempts:status.attempts,cancelled:status.cancelled,expired:status.expired,consentGranted:status.consentGranted,
      browserLeadVerified:false,deduplicationVerified:false});
  }catch{return reply(403,{outcome:'unavailable'});}
}
