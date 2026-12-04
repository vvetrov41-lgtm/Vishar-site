// A delivery failure is evidence only after the producer's scoped grant and
// credential recheck. Do not treat configuration, revocation or quota as outage.
const known=new Set(['act_2128002004809955','act_899170029105750']);
const stages=new Set(['configuration','quota','grant','collect','recheck','deliver']);
const success=new Set(['applied','duplicate','stale','throttled']);
const deliveryFailures=new Set(['delivery_network','delivery_unavailable','delivery_upstream_error']);
export const MARKETING_SPEND_INCIDENT_PATH='/internal/marketing-spend/incident';
export const MARKETING_SPEND_INCIDENT_URL='https://tattooai.internal'+MARKETING_SPEND_INCIDENT_PATH;
export function observedDeliveryOutages(status,summary){
 if(status!==503||summary?.status!=='partial_failure'||!Array.isArray(summary.accounts)||summary.accounts.length<1||summary.accounts.length>2)return [];
 const seen=new Set(),accounts=[];
 for(const row of summary.accounts){
  if(!row||!known.has(row.account_id)||seen.has(row.account_id))return [];
  seen.add(row.account_id);
  if(success.has(row.status))continue;
  if(row.status!=='failed'||!stages.has(row.stage))return [];
  if(row.stage==='deliver'&&deliveryFailures.has(row.reason))accounts.push(row.account_id);
 }
 return accounts.sort();
}
export function receiverOutageAccountEnabled(env,account){
 if(env?.VISHAR_ENVIRONMENT!=='production'||env.MARKETING_SPEND_RECEIVE_ENABLED!=='true'||!known.has(account))return false;
 try{
  const keys=JSON.parse(env.MARKETING_SPEND_KEYS||'{}');
  return keys!==null&&typeof keys==='object'&&!Array.isArray(keys)&&Object.hasOwn(keys,account)&&typeof keys[account]==='string'&&keys[account].length>=32;
 }catch{return false;}
}
export function isMarketingSpendIncidentPath(request){
 try{return new URL(request.url).pathname===MARKETING_SPEND_INCIDENT_PATH;}catch{return false;}
}
async function readBounded(request){
 if(!request.body)return null;
 const reader=request.body.getReader();let size=0;const chunks=[];
 try{
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>256){await reader.cancel().catch(()=>{});return null;}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 }catch{return null;}finally{reader.releaseLock();}
}
const reply=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const notFound=()=>new Response('Not found',{status:404,headers:{'cache-control':'no-store'}});
// Synthetic host reachable via existing TattooAI service binding. No browser
// CORS or caller-selected RPC, artist, message, or arbitrary provider account.
export async function handleMarketingSpendIncident(request,env,notify){
 if(request.url!==MARKETING_SPEND_INCIDENT_URL||request.method!=='POST'||request.headers.get('content-type')!=='application/json'||env?.VISHAR_ENVIRONMENT!=='production'||env.MARKETING_SPEND_OUTAGE_ALERTS_ENABLED!=='true'||env.MARKETING_SPEND_RECEIVE_ENABLED!=='true')return notFound();
 const value=await readBounded(request);
 if(!value||Object.keys(value).length!==1||!Array.isArray(value.accounts)||value.accounts.length<1||value.accounts.length>2||new Set(value.accounts).size!==value.accounts.length||!value.accounts.every(account=>known.has(account)))return reply(400,{error:'invalid_scope'});
 let created=0;
 try{
  for(const account of value.accounts){
   if(!receiverOutageAccountEnabled(env,account))continue;
   const count=await notify(account);
   if(!Number.isSafeInteger(count)||count<0||count>25)throw Error('invalid_count');
   created+=count;
  }
 }catch{return reply(503,{error:'alert_unavailable'});}
 return reply(200,{created});
}
