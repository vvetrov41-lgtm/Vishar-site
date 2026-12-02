import { validateMarketingSpendSnapshot } from './marketing-spend-snapshot.mjs';

// Deliberately independent from the read-only Meta funnel keys. The signed
// envelope is purpose-bound, account-bound, fresh and covers the exact bytes.
export const MARKETING_SPEND_PATH='/internal/marketing-spend/v1';
const MAX_BYTES=1048576, SKEW_SECONDS=300;
const encoder=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const accountId=/^act_[1-9][0-9]{1,24}$/;
const notFound=()=>new Response('Not found',{status:404,headers:{'cache-control':'no-store'}});
const json=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
async function readBytes(request){
 const declared=request.headers.get('content-length');
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>MAX_BYTES))throw Error('body_size');
 if(!request.body)throw Error('body_missing');
 const reader=request.body.getReader();let size=0;const chunks=[];
 try{
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BYTES)throw Error('body_size');chunks.push(value);}
 }catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
 if(size===0)throw Error('body_missing');
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
 return bytes;
}
function keyFor(env,account){
 try{const map=JSON.parse(env.MARKETING_SPEND_KEYS||'{}');const key=Object.hasOwn(map,account)?map[account]:null;return typeof key==='string'&&key.length>=32?key:null;}catch{return null;}
}
export async function verifyMarketingSpendEnvelope(request,env,nowMs=Date.now()){
 if(env.MARKETING_SPEND_RECEIVE_ENABLED!=='true'||!Number.isFinite(nowMs))return null;
 const url=new URL(request.url);
 if(url.pathname!==MARKETING_SPEND_PATH||url.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return null;
 const account=request.headers.get('x-vishar-account')||'';
 const timestamp=request.headers.get('x-vishar-timestamp')||'';
 const signature=request.headers.get('x-vishar-signature')||'';
 if(!accountId.test(account)||!/^\d{10}$/.test(timestamp)||! /^[0-9a-f]{64}$/.test(signature)||Math.abs(Math.floor(nowMs/1000)-Number(timestamp))>SKEW_SECONDS)return null;
 const secret=keyFor(env,account);if(!secret)return null;
 try{
  const bytes=await readBytes(request);
  const digest=hex(await crypto.subtle.digest('SHA-256',bytes));
  const input=['vishar-marketing-spend','v1','POST',MARKETING_SPEND_PATH,timestamp,account,digest].join('\n');
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const mac=Uint8Array.from(signature.match(/../g),s=>parseInt(s,16));
  if(!await crypto.subtle.verify('HMAC',key,mac,encoder.encode(input)))return null;
  return {account,snapshot:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))};
 }catch{return null;}
}

// Dependencies must be server-side: resolveIdentity reads the verified account
// registry, store commits all days atomically with a monotonic extraction guard.
// No caller-supplied artist, database credentials or raw payload leave this boundary.
export async function receiveMarketingSpend(request,env,{resolveIdentity,store,now=Date.now}={}){
 const nowMs=now();const envelope=await verifyMarketingSpendEnvelope(request,env,nowMs);
 if(!envelope)return notFound();
 let identity;try{identity=await resolveIdentity(envelope.account);}catch{return json(503,{error:'identity_unavailable'});}
 if(!identity||identity.account_id!==envelope.account)return notFound();
 let snapshot;try{snapshot=validateMarketingSpendSnapshot(envelope.snapshot,identity,nowMs);}catch{return json(400,{error:'invalid_snapshot'});}
 try{
  const status=await store(snapshot);
  if(!['applied','duplicate','stale'].includes(status))return json(503,{error:'cache_unavailable'});
  if(status==='stale')return json(409,{error:'stale_snapshot'});
  return json(200,{status,account_id:snapshot.account_id,extracted_at:snapshot.extracted_at});
 }catch{return json(503,{error:'cache_unavailable'});}
}
