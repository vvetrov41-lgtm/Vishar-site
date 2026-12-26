// Dormant, purpose-bound M08 server-to-server receiver. No grant provisioning.
// The sealed Worker snapshot is only a credential-to-binding hint; the SQL
// transaction locks and rechecks the authoritative CRM ownership/policy row.
import {createMuseM08SupabaseClient} from '../lib/supabase.js';
import {resolveMuseAdmissionSnapshot} from '../../specs/marketing-hub/muse-provider-binding/binding.mjs';
import {runMuseCrmTransaction} from '../../specs/marketing-hub/muse-crm-transaction-candidate.mjs';

const paths=new Map([
 ['/internal/marketing-muse/v1/admit','admit'],
 ['/internal/marketing-muse/v1/reconcile','reconcile'],
]);
const MAX_BODY=16384;
const response=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const unavailable=()=>response(503,{code:'unavailable'});
export function isMuseM08Path(request){
 try{return paths.has(new URL(request.url).pathname);}catch{return false;}
}
async function resolveCredential(env,credential,nowMs){
 // One owner-approved, provisioned pilot snapshot at most. No account or
 // artist selector is read from the request; never log the binding or digest.
 const raw=env?.MUSE_M08_BINDING;
 if(typeof raw!=='string'||raw.length<1||raw.length>16384)return null;
 let config;
 try{config=JSON.parse(raw);}catch{return null;}
 if(!config||typeof config!=='object'||Array.isArray(config)||
    Object.keys(config).sort().join(',')!=='accountMappings,grants,ownership,principal,token_sha256'||
    typeof config.token_sha256!=='string'||!/^[0-9a-f]{64}$/.test(config.token_sha256))return null;
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(credential)));
 let difference=0;
 for(let i=0;i<digest.length;i++)difference|=digest[i]^parseInt(config.token_sha256.slice(i*2,i*2+2),16);
 if(difference!==0)return null;
 const snapshot=resolveMuseAdmissionSnapshot({
  principal:config.principal,grants:config.grants,accountMappings:config.accountMappings,ownership:config.ownership,nowMs,
 });
 if(!snapshot)return null;
 return {credentialId:config.principal.credentialId,...snapshot};
}
async function readBody(request){
 const length=request.headers.get('content-length');
 if(length!==null&&(!/^\d{1,8}$/.test(length)||Number(length)>MAX_BODY))return {status:413};
 if(!request.body)return {status:422};
 const reader=request.body.getReader(),chunks=[];
 let size=0,timer;
 const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve({timedOut:true}),5000);});
 try{
  while(true){
   const result=await Promise.race([reader.read(),deadline]);
   if(result.timedOut){void reader.cancel().catch(()=>{});return {status:408};}
   const {done,value}=result;
   if(done)break;
   size+=value.byteLength;
   if(size>MAX_BODY){void reader.cancel().catch(()=>{});return {status:413};}
   chunks.push(value);
  }
  const bytes=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return {input:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))};
 }catch{return {status:422};}
 finally{clearTimeout(timer);reader.releaseLock();}
}
export async function handleMuseM08Request(request,env,{fetchImpl=fetch,clock=Date.now,dbFactory=createMuseM08SupabaseClient}={}){
 if(env?.MUSE_M08_RECEIVE_ENABLED!=='true'||!isMuseM08Path(request))return response(404,{code:'not_found'});
 const url=new URL(request.url);
 if(url.protocol!=='https:'||url.search||request.method!=='POST')return response(404,{code:'not_found'});
 try{
  // The platform rate-limit namespace counts per Cloudflare location.
  // One server-owned coarse key covers both paths without trusting headers
  // or generating a separate bucket for each unverified token. It also
  // bounds requests without an authorization header. Fail closed.
  const limiter=env.PUBLIC_WRITE_RATE_LIMIT;
  if(typeof limiter?.limit!=='function')return unavailable();
  const preAuth=await limiter.limit({key:'muse-m08-preauth:v1'});
  if(preAuth?.success===false)return response(429,{code:'rate_limited'});
  if(preAuth?.success!==true)return unavailable();
  const auth=request.headers.get('authorization')||'';
  const credential=auth.startsWith('Bearer ')?auth.slice(7):'';
  if(credential.length<32||credential.length>512||/[^\x21-\x7e]/.test(credential))return response(401,{code:'unauthorized'});
  const now=clock();
  if(!Number.isSafeInteger(now)||now<=0)return unavailable();
  const resolved=await resolveCredential(env,credential,now);
  if(!resolved)return response(401,{code:'unauthorized'});
  const limited=await limiter.limit({key:'muse-m08:'+resolved.credentialId});
  if(limited?.success===false)return response(429,{code:'rate_limited'});
  if(limited?.success!==true)return unavailable();
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||''))return response(415,{code:'unsupported_media_type'});
  const body=await readBody(request);
  if(body.status)return response(body.status,{code:body.status===413?'body_too_large':body.status===408?'request_timeout':'invalid_batch'});
  let db;
  const rpc=(name,args)=>{db??=dbFactory(env,fetchImpl);return db.rpc(name,args);};
  const result=await runMuseCrmTransaction({mode:paths.get(url.pathname),credential,input:body.input,
    resolveCurrent:async()=>resolved,rpc,clock});
  return response(result.status,result.body);
 }catch{return unavailable();}
}
