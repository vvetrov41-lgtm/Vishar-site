import {createSupabaseClient} from '../lib/supabase.js';
import {CREATIVE_OBSERVATION_PATH,receiveCreativeObservation} from '../lib/marketing-creative-observation-transport.mjs';

const accountRe=/^act_[1-9][0-9]{1,24}$/;
const artistRe=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const epochRe=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const deny=()=>Response.json({error:'not_found'},{status:404,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
export function isCreativeObservationPath(request){
 try{return new URL(request.url).pathname===CREATIVE_OBSERVATION_PATH;}catch{return false;}
}
function bindingFor(env,account){
 try{
  const bindings=JSON.parse(env.MARKETING_CREATIVE_OBSERVATION_BINDINGS||'{}');
  if(!bindings||Array.isArray(bindings)||!Object.hasOwn(bindings,account))return null;
  const b=bindings[account];
  if(!b||Array.isArray(b)||Object.keys(b).length!==3||!Object.hasOwn(b,'key')||!Object.hasOwn(b,'artist_id')||!Object.hasOwn(b,'verified_at')
     ||typeof b.key!=='string'||b.key.length<32||typeof b.artist_id!=='string'||!artistRe.test(b.artist_id)
     ||typeof b.verified_at!=='string'||!epochRe.test(b.verified_at))return null;
  return b;
 }catch{return null;}
}
// Real dispatcher, disabled unless explicitly configured. Key, artist and
// exact registry epoch come from one trusted secret binding; rotate the key
// whenever that tuple changes. No legacy account-only key fallback.
export async function handleCreativeObservationRequest(request,env,{fetchImpl=fetch,now=Date.now,dbFactory=createSupabaseClient}={}){
 if(env?.MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED!=='true'||!isCreativeObservationPath(request))return deny();
 const account=request.headers.get('x-vishar-account')||'';
 if(!accountRe.test(account))return deny();
 const binding=bindingFor(env,account);
 if(!binding||request.headers.get('x-vishar-verified-at')!==binding.verified_at)return deny();
 let db;
 const rpc=(name,args)=>{db??=dbFactory(env,fetchImpl);return db.rpc(name,args);};
 return receiveCreativeObservation(request,{
  MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED:'true',
  MARKETING_CREATIVE_OBSERVATION_KEYS:JSON.stringify({[account]:binding.key}),
 },{
  now,
  resolveIdentity:async a=>{
   // Signed requests only. Worker egress is not exempt; missing/broken
   // limiter is a service outage rather than an unlimited write path.
   const limiter=env.PUBLIC_WRITE_RATE_LIMIT;
   if(!limiter||typeof limiter.limit!=='function')throw Error('limiter_unavailable');
   const result=await limiter.limit({key:'creative-observation:'+a});
   if(result?.success!==true)throw Error('limiter_unavailable');
   const identity=await rpc('service_marketing_creative_observation_identity',{p_account_id:a,p_expected_artist_id:binding.artist_id});
   if(!identity||identity.account_id!==a||identity.verified_at!==binding.verified_at||typeof identity.timezone!=='string')return null;
   return {...identity,artist_id:binding.artist_id};
  },
  store:(facts,a,e,artist)=>rpc('service_store_marketing_creative_observations',{
    p_snapshot:facts,p_expected_account_id:a,p_expected_verified_at:e,p_expected_artist_id:artist,
  }),
 });
}
