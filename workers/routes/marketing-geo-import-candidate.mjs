// Branch-only candidate for existing tattooai Worker. No provider, queue,
// credential, generic proxy, or fallback. Actual RPC wrappers are not granted.
import { readSupabaseConfig } from '../lib/supabase.js';
import { importGeoCandidate } from '../lib/marketing-geo-transaction-candidate.mjs';

export const GEO_IMPORT_PATH='/crm/marketing-geo-import';
// This separately protected operator import is not admitted from public CRM.
const CRM_ORIGINS=new Set(['https://app.vishartattoo.com']);
const MAX=1_000_000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROPERTY=/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const WEEK=/^\d{4}-\d{2}-\d{2}$/;
const TOKEN=/^[A-Za-z0-9._~-]{32,8192}$/;
const serviceNames=Object.freeze({
  marketing_geo_snapshot_candidate:'service_marketing_geo_snapshot_candidate',
  marketing_geo_commit_candidate:'service_marketing_geo_commit_candidate',
});
export function isGeoImportPath(request){
  try{return new URL(request.url).pathname===GEO_IMPORT_PATH;}catch{return false;}
}
function headers(request){
  const origin=request.headers.get('Origin');
  return {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    ...(CRM_ORIGINS.has(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Authorization, Content-Type, X-Vishar-Artist, X-Vishar-Property, X-Vishar-Week',
      'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Max-Age':'300',Vary:'Origin'}:{})};
}
const result=(request,status,body)=>Response.json(body,{status,headers:headers(request)});
async function readBytes(request,max){
  const declared=request.headers.get('Content-Length');
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))throw Error('body_size');
  if(!request.body)throw Error('body_missing');
  const reader=request.body.getReader(),chunks=[];let n=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>max)throw Error('body_size');chunks.push(value);}}
  catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
  if(!n)throw Error('body_missing');
  const bytes=new Uint8Array(n);let off=0;for(const c of chunks){bytes.set(c,off);off+=c.byteLength;}
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
async function approvedActor(fetchImpl,config,publishable,token){
  // Auth is verified remotely; decoding an unverified JWT is not identity.
  const res=await fetchImpl(config.url+'/auth/v1/user',{method:'GET',redirect:'manual',
    headers:{apikey:publishable,Authorization:'Bearer '+token,Accept:'application/json'},
    signal:AbortSignal.timeout(6000)});
  if(res.status===401||res.status===403)return null;
  if(!res.ok)throw Error('auth_unavailable');
  const user=JSON.parse(await readBytes(res,65536));
  return user?.role==='authenticated'&&user.is_anonymous!==true&&typeof user.id==='string'&&UUID.test(user.id)?user.id:null;
}
function scopedRpc(fetchImpl,config){
  return async(name,args)=>{
    if(!Object.hasOwn(serviceNames,name))throw Error('rpc_denied');
    // Exact service RPCs only, same already-configured backend key. No shared
    // allow-list expansion, no automatic 401/network retry or response echo.
    const response=await fetchImpl(config.url+'/rest/v1/rpc/'+serviceNames[name],{
      method:'POST',redirect:'manual',headers:{...config.authHeaders,'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify(args),signal:AbortSignal.timeout(15000)});
    if(!response.ok){
      if(response.status===403)throw Error('not_admitted');
      throw Error('geo_storage_unconfirmed');
    }
    return JSON.parse(await readBytes(response,9_000_000));
  };
}

export async function handleGeoImportCandidate(request,env,{fetchImpl=fetch,now=Date.now}={}){
  // Existing Worker, default OFF, explicit browser origins only.
  if(env?.MARKETING_GEO_IMPORT_ENABLED!=='true'||!isGeoImportPath(request))return result(request,404,{error:'not_found'});
  const url=new URL(request.url);
  if(url.search||!CRM_ORIGINS.has(request.headers.get('Origin')))return result(request,403,{error:'access_denied'});
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:headers(request)});
  if(request.method!=='POST')return result(request,405,{error:'method_not_allowed'});
  if(request.headers.get('Content-Type')!=='application/json')return result(request,415,{error:'invalid_content_type'});
  const token=(request.headers.get('Authorization')||'').match(/^Bearer (.+)$/)?.[1];
  if(!token||!TOKEN.test(token))return result(request,401,{error:'authentication_required'});
  // Artist is the selected existing CRM scope, never the actor. The database
  // checks owner membership against exact property/project/domain set twice.
  const artistId=request.headers.get('X-Vishar-Artist');
  const expectedProperty=request.headers.get('X-Vishar-Property'),expectedWeek=request.headers.get('X-Vishar-Week');
  if(!artistId||!UUID.test(artistId)||!expectedProperty||!PROPERTY.test(expectedProperty)||!expectedWeek||!WEEK.test(expectedWeek))return result(request,400,{error:'invalid_scope'});
  // Cloudflare supplies this boundary header at the existing custom domain.
  // Anonymous traffic must not reach Supabase Auth without a bounded budget.
  const ip=request.headers.get('CF-Connecting-IP');
  try{
    const limit=env.PUBLIC_WRITE_RATE_LIMIT;
    if(!ip||!/^([0-9a-fA-F:.]{2,45})$/.test(ip)||!limit||typeof limit.limit!=='function')throw Error('limiter');
    if((await limit.limit({key:'geo-import-ip:'+ip}))?.success!==true)return result(request,429,{error:'rate_limited'});
  }catch{return result(request,503,{error:'geo_unavailable'});}
  let config,actorId;
  try{
    config=readSupabaseConfig(env);
    const publishable=String(env.SUPABASE_PUBLISHABLE_KEY||'');
    if(!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishable))throw Error('auth_unavailable');
    actorId=await approvedActor(fetchImpl,config,publishable,token);
  }catch{return result(request,503,{error:'geo_unavailable'});}
  if(!actorId)return result(request,401,{error:'authentication_required'});
  // Existing limiter is mandatory for this expensive owner upload path.
  try{
    const limit=env.PUBLIC_WRITE_RATE_LIMIT;
    if(!limit||typeof limit.limit!=='function')throw Error('limiter');
    if((await limit.limit({key:'geo-import:'+actorId}))?.success!==true)return result(request,429,{error:'rate_limited'});
  }catch{return result(request,503,{error:'geo_unavailable'});}
  let text;
  try{text=await readBytes(request,MAX);}catch{return result(request,400,{error:'invalid_export'});}
  let commitAttempt=false;
  const rpc=scopedRpc(fetchImpl,config);
  try{
    const receipt=await importGeoCandidate(text,{actorId,artistId,expectedProperty,expectedWeek,now,rpc:(name,args)=>{
      if(name==='marketing_geo_commit_candidate')commitAttempt=true;
      return rpc(name,args);
    }});
    return result(request,200,{status:'confirmed',...receipt});
  }catch(e){
    // Once commit entered, never imply rollback even if acknowledgement or
    // receipt validation fails. Readback or exact owner resend is required.
    if(commitAttempt)return result(request,503,{error:'commit_unconfirmed'});
    if(e?.message==='not_admitted')return result(request,403,{error:'access_denied'});
    if(e?.name==='GeoImportError'||['week_not_closed','no_measurements','domain_not_admitted','property_not_selected','week_not_selected'].includes(e?.message))
      return result(request,400,{error:'invalid_export'});
    return result(request,503,{error:'geo_unavailable'});
  }
}
