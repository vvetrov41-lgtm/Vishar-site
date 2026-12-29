// Exact private owner-pilot route, no generic RPC or new scheduler.
import {CRM_ORIGINS} from '../lib/crm-origins.js';
import {readSupabaseConfig} from '../lib/supabase.js';
import {createPushAuthority,drainPersonalWebPushOnce} from '../lib/crm-web-push-authority.mjs';
import {unb64} from '../lib/crm-web-push-transport.mjs';
const PATH='/crm/web-push';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RPC_BROWSER=new Set(['service_web_push_context','service_web_push_device_status','service_web_push_register','service_web_push_revoke']);
const RPC_DRAIN=new Set(['service_web_push_reserve','service_web_push_spend','service_web_push_terminal','service_web_push_purge']);
export function isWebPushPath(request){try{return new URL(request.url).pathname===PATH}catch{return false}}
function headers(request){
 const origin=request.headers.get('Origin');
 return {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...(CRM_ORIGINS.has(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, GET, OPTIONS','Vary':'Origin'}:{})};
}
const reply=(r,status,body)=>Response.json(body,{status,headers:headers(r)});
async function readJson(r,max){
 if(!r.body)throw Error('missing_body');
 const declared=r.headers.get('Content-Length');
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))throw Error('body_cap');
 const reader=r.body.getReader(),chunks=[];let size=0;
 try{while(true){const v=await reader.read();if(v.done)break;size+=v.value.byteLength;if(size>max)throw Error('body_cap');chunks.push(v.value)}}catch(e){await reader.cancel().catch(()=>{});throw e}finally{reader.releaseLock()}
 const bytes=new Uint8Array(size);let off=0;for(const c of chunks){bytes.set(c,off);off+=c.length}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
function rpcPort(env,fetchImpl,allowed){
 const config=readSupabaseConfig(env);
 return async(name,args)=>{
  if(!allowed.has(name))throw Error('rpc_denied');
  const response=await fetchImpl(config.url+'/rest/v1/rpc/'+name,{method:'POST',redirect:'manual',headers:{...config.authHeaders,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(6000)});
  // Workers supports manual, not error; refuse every non-2xx (including redirects).
  if(!response.ok)throw Error('rpc_unknown');
  return readJson(response,16384);
 };
}
async function verifiedSession(env,request,fetchImpl){
 const token=request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{40,8192})$/)?.[1];
 const key=env.SUPABASE_PUBLISHABLE_KEY;
 if(!token||typeof key!=='string'||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key))return null;
 const config=readSupabaseConfig(env);
 const userResponse=await fetchImpl(config.url+'/auth/v1/user',{redirect:'manual',headers:{apikey:key,Authorization:'Bearer '+token},signal:AbortSignal.timeout(6000)});
 // Never follow an upstream redirect or send bearer credentials to another URL.
 if(!userResponse.ok)return null;
 const user=await readJson(userResponse,65536);
 // Decode session/assurance claims ONLY after remote Auth verified this exact
 // bearer token; also match the authoritative user ID and reject delegated OAuth.
 const parts=token.split('.');
 if(parts.length!==3)return null;
 let claims;try{claims=JSON.parse(atob(parts[1].replace(/-/g,'+').replace(/_/g,'/')))}catch{return null}
 if(user?.role!=='authenticated'||user.is_anonymous===true||!UUID.test(user.id??'')||claims.sub!==user.id||claims.role!=='authenticated'||claims.client_id||!UUID.test(claims.session_id??'')||!['aal1','aal2'].includes(claims.aal)||!Number.isSafeInteger(claims.exp)||claims.exp<=Math.floor(Date.now()/1000))return null;
 return {actorProfileId:user.id,sessionId:claims.session_id,aal:claims.aal};
}
async function storageKey(env){return crypto.subtle.importKey('raw',unb64(env.CRM_WEB_PUSH_STORAGE_KEY,32),'AES-GCM',false,['encrypt','decrypt'])}
async function limiter(env,key){if((await env.PUBLIC_WRITE_RATE_LIMIT?.limit({key}))?.success!==true)throw Error('rate_limited')}
export async function handleWebPush(request,env,{fetchImpl=fetch}={}){
 if(env?.CRM_WEB_PUSH_CONTROL_ENABLED!=='true'||!isWebPushPath(request))return reply(request,404,{error:'not_found'});
 const url=new URL(request.url);
 if(url.search||!CRM_ORIGINS.has(request.headers.get('Origin')))return reply(request,403,{error:'access_denied'});
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:headers(request)});
 if(!['GET','POST'].includes(request.method))return reply(request,405,{error:'method_not_allowed'});
 try{
  const ip=request.headers.get('CF-Connecting-IP');
  if(!ip||!/^([0-9a-fA-F:.]{2,45})$/.test(ip))throw Error('rate_limited');
  await limiter(env,'web-push-ip:'+ip);
  const session=await verifiedSession(env,request,fetchImpl);
  if(!session)return reply(request,401,{error:'authentication_required'});
  await limiter(env,'web-push-profile:'+session.actorProfileId);
  const rpc=rpcPort(env,fetchImpl,RPC_BROWSER);
  const context=await rpc('service_web_push_context',{p_profile:session.actorProfileId,p_session:session.sessionId,p_aal:session.aal});
  if(!context||context.actorProfileId!==session.actorProfileId||!UUID.test(context.artistId??'')||!UUID.test(context.keyVersion??''))return reply(request,404,{error:'not_found'});
  const registrationReady=context.eligible===true&&context.keyVersion===env.CRM_WEB_PUSH_KEY_VERSION;
  const actor={...session,verified:true,artistId:context.artistId};
  // Status/revoke remain usable even if pilot disabled/storage key unavailable.
  const authPort=createPushAuthority({enabled:true,resolveActor:async()=>actor,rpc,storageKey:undefined,keyVersion:context.keyVersion});
  if(request.method==='GET'){
   const device=await authPort.status(request);
   if(!device)return reply(request,503,{error:'status_unknown'});
   return reply(request,200,{actorProfileId:actor.actorProfileId,artistId:actor.artistId,sessionId:actor.sessionId,eligible:registrationReady,publicKey:registrationReady?env.CRM_WEB_PUSH_PUBLIC_KEY:null,device});
  }
  if(request.headers.get('Content-Type')!=='application/json')return reply(request,415,{error:'invalid_content_type'});
  const body=await readJson(request,8192);
  // A captured browser gesture is only an assertion, not source of authority.
  // Reject a stale owner/session even when the current bearer is valid.
  if(body?.expected?.actorProfileId!==actor.actorProfileId||body.expected.artistId!==actor.artistId||body.expected.sessionId!==actor.sessionId)return reply(request,409,{error:'stale_intent_no_retry'});
  if(body?.action==='revoke')return reply(request,200,await authPort.revoke(request,body.device));
  if(body?.action!=='register'||!registrationReady)return reply(request,403,{error:'access_denied'});
  // Validate exact configured public key shape before accepting a subscription.
  if(unb64(env.CRM_WEB_PUSH_PUBLIC_KEY,65)[0]!==4)throw Error('key_invalid');
  const port=createPushAuthority({enabled:true,resolveActor:async()=>actor,rpc,storageKey:await storageKey(env),keyVersion:context.keyVersion});
  return reply(request,200,await port.register(request,body.subscription));
 }catch{return reply(request,503,{error:'web_push_unknown_no_retry'})}
}
export async function scheduledWebPush(env,{fetchImpl=fetch}={}){
 if(env?.CRM_WEB_PUSH_DRAIN_ENABLED!=='true')return {state:'off'};
 const rpc=rpcPort(env,fetchImpl,RPC_DRAIN);
 // Existing drain invocation purges stale encrypted destinations before claim.
 await rpc('service_web_push_purge',{});
 const privateJwk=JSON.parse(env.CRM_WEB_PUSH_VAPID_PRIVATE_JWK);
 const publicBytes=unb64(env.CRM_WEB_PUSH_PUBLIC_KEY,65);
 const x=unb64(privateJwk.x,32),y=unb64(privateJwk.y,32);
 if(publicBytes[0]!==4||!publicBytes.slice(1,33).every((v,i)=>v===x[i])||!publicBytes.slice(33).every((v,i)=>v===y[i]))throw Error('push_configuration_invalid');
 const authority=createPushAuthority({enabled:true,resolveActor:async()=>null,rpc,storageKey:await storageKey(env),keyVersion:env.CRM_WEB_PUSH_KEY_VERSION});
 return drainPersonalWebPushOnce({enabled:true,authority,privateJwk,contact:env.CRM_WEB_PUSH_CONTACT,transport:request=>{const {url,...init}=request;return fetchImpl(url,init)}});
}
