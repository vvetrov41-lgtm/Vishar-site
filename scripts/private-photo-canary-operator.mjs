import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readinessSql} from './mcp-catalogue-delta.mjs';
const DB='https://vfjexhfdbrjmuxfdvbdx.supabase.co';
const API='https://api.cloudflare.com/client/v4/accounts/';
const sha=x=>createHash('sha256').update(x).digest('hex');
class GuardError extends Error {}
const need=(v,msg)=>{if(!v)throw new GuardError(msg)};
const actions=['read','admit1','verify1','admit2','verify2','stop'];
const uid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const keys=(x,names)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...names].sort().join(',');
const decision=x=>typeof x==='string'&&/^[A-Za-z0-9._#/-]{8,80}$/.test(x);
const slot=a=>Number(a.at(-1));
export function parsePayload(a,raw){
 need(actions.includes(a),'Unknown operator action');
 if(a==='read'||a==='stop'){need(!raw,'Action must have no payload');return null}
 let p;try{p=JSON.parse(raw)}catch{throw Error('Invalid protected payload')}
 const admit=a.startsWith('admit');
 const fields=admit?['actor_profile_id','oauth_client_id','source','parent_id','image_id','expires_at','decision_ref','runtime_version']:['decision_ref'];
 need(keys(p,fields)&&decision(p.decision_ref),'Invalid protected payload');
 if(admit)need(uid(p.actor_profile_id)&&uid(p.parent_id)&&uid(p.image_id)&&uid(p.runtime_version)&&typeof p.oauth_client_id==='string'&&/^[A-Za-z0-9._:/-]{1,256}$/.test(p.oauth_client_id)&&['enquiry','project','message'].includes(p.source)&&typeof p.expires_at==='string'&&Number.isFinite(Date.parse(p.expires_at))&&Date.parse(p.expires_at)>Date.now()&&Date.parse(p.expires_at)<=Date.now()+30*60*1000,'Invalid admission tuple');
 return p;
}
export function assertState(s){
 need(keys(s,['state','active_slot','events'])&&Array.isArray(s.events)&&s.events.length<=7,'Invalid canary readback');
 let state='CLOSED',active=null,verified=false;const refs=new Set();
 for(const e of s.events){
  need(keys(e,['kind','slot','decision_ref','at'])&&typeof e.at==='string'&&Number.isFinite(Date.parse(e.at)),'Invalid event');
  const k=e.kind;
  need((k==='admitted'||k==='verified')?decision(e.decision_ref)&&!refs.has(e.decision_ref):e.decision_ref===null,'Invalid event decision');
  if(e.decision_ref!==null)refs.add(e.decision_ref);
  if(k==='admitted'){need((state==='CLOSED'&&e.slot===1)||(state==='CLAIMED'&&active===1&&verified&&e.slot===2),'Invalid admission history');state='READY';active=e.slot;verified=false}
  else if(k==='claimed'){need(state==='READY'&&e.slot===active,'Invalid claim history');state='CLAIMED'}
  else if(k==='verified'){need(state==='CLAIMED'&&e.slot===active&&!verified,'Invalid verification history');verified=true}
  else if(k==='stopped'){need(state!=='STOPPED'&&e.slot===null,'Invalid stop history');state='STOPPED'}
  else throw Error('Invalid event kind');
 }
 need(s.state===state&&s.active_slot===active,'Canary state and immutable event history disagree');
 return {state,active,verified,count:s.events.length};
}
export async function operator(a,p,rpc,checkRuntime,checkClosed){
 const before=assertState(await rpc('service_read_image_preview_canary',{}));
 if(a==='read'){if(before.state==='CLOSED'){await checkClosed();return {...before,zero_permits:true}}return before}
 if(a.startsWith('admit')){
  need((a==='admit1'&&before.state==='CLOSED')||(a==='admit2'&&before.state==='CLAIMED'&&before.active===1&&before.verified),'Admission phase refused');
  await checkRuntime(p.runtime_version);
  if(a==='admit1')await checkClosed();
 } else if(a.startsWith('verify'))need(before.state==='CLAIMED'&&before.active===slot(a)&&!before.verified,'Verification phase refused');
 else need(a==='stop','Invalid operation');
 const name=a==='stop'?'service_stop_image_preview_canary':a.startsWith('admit')?'service_admit_image_preview_canary':'service_verify_image_preview_canary';
 let body={};if(a.startsWith('admit')){body={p_slot:slot(a)};for(const k of ['actor_profile_id','oauth_client_id','source','parent_id','image_id','expires_at','decision_ref'])body['p_'+k]=p[k]}
 if(a.startsWith('verify'))body={p_slot:slot(a),p_decision_ref:p.decision_ref};
 try{
  const out=await rpc(name,body);
  need(a==='stop'?out==='STOPPED':out===null,'Unexpected mutation result');
  const evidence=await rpc('service_read_image_preview_canary',{});
  const after=assertState(evidence);
  if(a!=='stop')need(evidence.events.some(x=>x.slot===slot(a)&&x.kind===(a.startsWith('admit')?'admitted':'verified')&&x.decision_ref===p.decision_ref),'Exact owner decision absent from readback');
  if(a==='stop')need(after.state==='STOPPED'&&after.count===before.count+(before.state==='STOPPED'?0:1),'STOP readback not confirmed');
  else if(a.startsWith('admit'))need(['READY','CLAIMED'].includes(after.state)&&after.active===slot(a)&&[before.count+1,before.count+2].includes(after.count),'Admission readback not confirmed');
  else need(after.state==='CLAIMED'&&after.active===slot(a)&&after.verified&&after.count===before.count+1,'Verification readback not confirmed');
  return after;
 }catch{throw new GuardError('UNKNOWN: mutation or readback not confirmed; never retry automatically. STOP unconfirmed unless independently read back.')}
}
async function main(){
 const e=process.env,a=e.GITHUB_REF_NAME?.split('-').at(-1),raw=e.PHOTO_PAYLOAD||'';
 need(actions.includes(a)&&e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_REF_NAME==='release/private-crm-rc1779-backend-auth-photo-canary-operator-'+a&&/^[0-9a-f]{40}$/.test(e.GITHUB_SHA||'')&&/^[0-9a-f]{40}$/.test(e.APPROVED_SHA||'')&&e.GITHUB_SHA!==e.APPROVED_SHA,'Exact owner operation refused');
 const p=parsePayload(a,raw);
 need(e.PHOTO_APPROVAL===('PHOTO_CANARY '+a+' source='+e.APPROVED_SHA+' marker='+e.GITHUB_SHA+' payload='+ (raw?sha(raw):'none')),'Exact protected approval absent');
 need(e.SUPABASE_URL===DB&&/^sb_secret_[A-Za-z0-9_-]+$/.test(e.SUPABASE_SECRET_KEY||''),'Production RPC target refused');
 async function rpc(name,body){
  const r=await fetch(DB+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:e.SUPABASE_SECRET_KEY,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
  need(r.ok,'Canary RPC refused');const t=await r.text();return t?JSON.parse(t):null;
 }
 async function checkRuntime(version){
  need(sha(e.CLOUDFLARE_ACCOUNT_ID||'')==='1d4cd1b25f7f387e085b8be8e9b2ae951e072c02f03dfcfad28c14eb61c4721c'&&e.CLOUDFLARE_API_TOKEN,'Exact runtime account refused');
  async function cf(path){const r=await fetch(API+e.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/vishar-mcp-production'+path,{headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(15000)});need(r.ok,'Runtime readback refused');const j=await r.json();need(j.success===true,'Runtime readback rejected');return j.result}
  const ds=await cf('/deployments'),vs=(ds.deployments?.[0]||ds[0])?.versions;
  need(vs?.length===1&&vs[0].percentage===100&&vs[0].version_id===version,'Live canary version differs');
  const v=await cf('/versions/'+version),b=v.resources?.bindings;
  need(v.id===version&&Array.isArray(b),'Runtime bindings unavailable');
  for(const [name,text] of [['VISHAR_ENVIRONMENT','production'],['SUPABASE_URL',DB],['MCP_PRIVATE_IMAGE_PREVIEW_ENABLED','false'],['MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED','true']])need(b.filter(x=>x.name===name).length===1&&b.find(x=>x.name===name)?.text===text,'Unexpected live canary binding');
 }
 async function checkClosed(){
  need(e.SUPABASE_ACCESS_TOKEN,'Existing protected read-only management credential unavailable');
  const r=await fetch('https://api.supabase.com/v1/projects/vfjexhfdbrjmuxfdvbdx/database/query',{
    method:'POST',headers:{Authorization:'Bearer '+e.SUPABASE_ACCESS_TOKEN,'Content-Type':'application/json'},
    body:JSON.stringify({query:readinessSql('photo-canary-dormant'),read_only:true}),redirect:'error',signal:AbortSignal.timeout(15000)});
  need(r.ok,'Canary closed readiness unavailable');
  const rows=await r.json();need(Array.isArray(rows)&&rows.length===1&&rows[0]?.available===true,'Canary CLOSED/zero-permit exact readiness refused');
 }
 const result=await operator(a,p,rpc,checkRuntime,checkClosed);console.log('PHOTO_CANARY '+JSON.stringify(result));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(err=>{console.error(err instanceof GuardError?err.message:'Protected canary operation refused');process.exitCode=1});
