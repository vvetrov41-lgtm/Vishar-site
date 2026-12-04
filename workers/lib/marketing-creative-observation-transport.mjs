import {normalizeCreativeObservationFacts} from './marketing-creative-observation-facts.mjs';

// Candidate only: not routed, no real secrets or database wiring.
// The identity must be looked up before collection by the trusted producer,
// and again here; verification epoch is signed, never inferred on receipt.
export const CREATIVE_OBSERVATION_PATH='/internal/marketing-creative-observations/v1';
export const CREATIVE_OBSERVATION_PURPOSE='vishar-marketing-creative-observations';
const MAX_BYTES=131072, SKEW_SECONDS=300, enc=new TextEncoder();
const artistRe=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const accountRe=/^act_[1-9][0-9]{1,24}$/;
const epochRe=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
const denied=()=>reply(404,{error:'not_found'});
function keyFor(env,account){
 try{
  const keys=JSON.parse(env.MARKETING_CREATIVE_OBSERVATION_KEYS||'{}');
  if(!keys||Array.isArray(keys)||!Object.hasOwn(keys,account))return null;
  const key=keys[account];
  // Independent key domain. Never fall back to the spend or funnel key.
  if(typeof key!=='string'||key.length<32)return null;
  return key;
 }catch{return null;}
}
async function readBytes(request){
 const length=request.headers.get('content-length');
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BYTES))throw Error('size');
 if(!request.body)throw Error('body');
 const reader=request.body.getReader();const chunks=[];let n=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>MAX_BYTES)throw Error('size');chunks.push(value);}
 }catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
 if(!n)throw Error('body');
 const bytes=new Uint8Array(n);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
 return bytes;
}
export async function verifyCreativeObservationEnvelope(request,env,nowMs=Date.now()){
 if(env?.MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED!=='true'||!Number.isFinite(nowMs))return null;
 const url=new URL(request.url);
 if(url.pathname!==CREATIVE_OBSERVATION_PATH||url.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return null;
 const account=request.headers.get('x-vishar-account')||'';
 const epoch=request.headers.get('x-vishar-verified-at')||'';
 const timestamp=request.headers.get('x-vishar-timestamp')||'';
 const signature=request.headers.get('x-vishar-signature')||'';
 if(!accountRe.test(account)||!epochRe.test(epoch)||!/^\d{10}$/.test(timestamp)||!/^[0-9a-f]{64}$/.test(signature)||
    Math.abs(Math.floor(nowMs/1000)-Number(timestamp))>SKEW_SECONDS)return null;
 const secret=keyFor(env,account);if(!secret)return null;
 try{
  const bytes=await readBytes(request),digest=hex(await crypto.subtle.digest('SHA-256',bytes));
  const input=[CREATIVE_OBSERVATION_PURPOSE,'v1','POST',CREATIVE_OBSERVATION_PATH,timestamp,account,epoch,digest].join('\n');
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const mac=Uint8Array.from(signature.match(/../g),s=>parseInt(s,16));
  if(!await crypto.subtle.verify('HMAC',key,mac,enc.encode(input)))return null;
  return {account,epoch,digest,snapshot:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))};
 }catch{return null;}
}
export async function receiveCreativeObservation(request,env,{resolveIdentity,store,now=Date.now}={}){
 const nowMs=now(),envelope=await verifyCreativeObservationEnvelope(request,env,nowMs);
 if(!envelope)return denied();
 let identity;try{identity=await resolveIdentity(envelope.account);}catch{return reply(503,{error:'identity_unavailable'});}
 if(!identity||identity.account_id!==envelope.account||identity.verified_at!==envelope.epoch||typeof identity.artist_id!=='string'||!artistRe.test(identity.artist_id))return denied();
 let facts;
 try{facts=normalizeCreativeObservationFacts(envelope.snapshot,identity,nowMs);}catch{return reply(400,{error:'invalid_snapshot'});}
 try{
  const status=await store(facts,envelope.account,envelope.epoch,identity.artist_id);
  if(status!=='accepted')return reply(503,{error:'storage_unavailable'});
  return reply(200,{status:'accepted',history_complete:false,account_id:envelope.account,verified_at:envelope.epoch,payload_sha256:envelope.digest});
 }catch{return reply(503,{error:'storage_unavailable'});}
}
