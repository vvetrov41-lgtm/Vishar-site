// Bounded scheduler candidate, not mounted. The caller must use the
// existing trusted backend RPC client after the follow-up migration is installed.
// No provider API, payload read, classification, send or retry in this module.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHANNELS=['whatsapp','instagram'];
const LIMIT=20;
const RPC='service_capture_muse_meta_refs';

export function metaCaptureScopes(env){
 if(env?.VISHAR_ENVIRONMENT!=='production'||env?.MUSE_META_CAPTURE_ENABLED!=='true')return {state:'disabled'};
 const value=env.MUSE_META_CAPTURE_ARTIST_IDS;
 if(typeof value!=='string'||value.length>73)return {state:'review_required',reason:'scope_invalid'};
 const artists=value.split(',');
 if(artists.length<1||artists.length>2||artists.some(a=>!UUID.test(a))||new Set(artists).size!==artists.length)
  return {state:'review_required',reason:'scope_invalid'};
 return {state:'ready',scopes:artists.flatMap(artist=>CHANNELS.map(channel=>({artist,channel})))};
}

export async function runMetaInboundCapture(env,{rpc}={}){
 const plan=metaCaptureScopes(env);
 if(plan.state!=='ready')return plan;
 if(typeof rpc!=='function')return {state:'review_required',reason:'backend_unavailable'};
 let captured=0,disabled=0,failed=0;
 // At most four calls, no parallel burst, no retry of ambiguous writes.
 // One failed scope does not prevent the other scopes from being attempted.
 for(const {artist,channel} of plan.scopes){
  try{
   const result=await rpc(RPC,{p_artist:artist,p_channel:channel,p_limit:LIMIT});
   if(result?.state==='disabled'&&Object.keys(result).length===1){disabled++;continue;}
   if(result?.state!=='captured'||result.coverage!=='partial'||!Number.isInteger(result.count)||result.count<0||result.count>LIMIT||
      Object.keys(result).sort().join(',')!=='count,coverage,state'){failed++;continue;}
   captured+=result.count;
  }catch{failed++;}
 }
 return {state:failed?'review_required':'completed',coverage:'partial',attempted:plan.scopes.length,captured,disabled,failed};
}
