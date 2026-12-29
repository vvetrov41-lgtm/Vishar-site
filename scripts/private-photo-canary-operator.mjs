import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readinessSql} from './mcp-catalogue-delta.mjs';
import {scopePayload,digest} from './private-photo-scope-switch-core.mjs';
import {verifySelectedTargetSnapshot} from './private-photo-scope-protected-adapter.mjs';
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
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const canonical=x=>JSON.stringify(stable(x));
export function parsePayload(a,raw){
 need(actions.includes(a),'Unknown operator action');
 if(a==='read'||a==='stop'){need(!raw,'Action must have no payload');return null}
 let p;try{p=JSON.parse(raw)}catch{throw Error('Invalid protected payload')}
 const admit=a.startsWith('admit');
 const fields=admit?['actor_profile_id','oauth_client_id','source','parent_id','image_id','expires_at','decision_ref','runtime_version','on_digest','expected_metadata']:['decision_ref'];
 need(keys(p,fields)&&decision(p.decision_ref),'Invalid protected payload');
 if(admit)need(a==='admit1'&&/^[a-f0-9]{64}$/.test(p.on_digest??'')&&p.expected_metadata&&typeof p.expected_metadata==='object'&&!Array.isArray(p.expected_metadata)&&uid(p.actor_profile_id)&&uid(p.parent_id)&&uid(p.image_id)&&uid(p.runtime_version)&&typeof p.oauth_client_id==='string'&&/^[A-Za-z0-9._:/-]{1,256}$/.test(p.oauth_client_id)&&p.source==='enquiry'&&typeof p.expires_at==='string'&&Number.isFinite(Date.parse(p.expires_at))&&Date.parse(p.expires_at)>Date.now()&&Date.parse(p.expires_at)<=Date.now()+30*60*1000,'Invalid admission tuple');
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
  need(a==='admit1'&&before.state==='CLOSED','Admission phase refused; slot2 needs separate reviewed scope');
  await checkRuntime(p);
  if(a==='admit1')await checkClosed();
 } else if(a.startsWith('verify'))need(before.state==='CLAIMED'&&before.active===slot(a)&&!before.verified,'Verification phase refused');
 else need(a==='stop','Invalid operation');
 const name=a==='stop'?'service_stop_image_preview_canary':a.startsWith('admit')?'service_admit_image_preview_canary_exact':'service_verify_image_preview_canary';
 let body={};if(a.startsWith('admit')){body={p_on_digest:p.on_digest,p_expected_text:canonical(p.expected_metadata),p_expires_at:p.expires_at,p_decision_ref:p.decision_ref}}
 if(a.startsWith('verify'))body={p_slot:slot(a),p_decision_ref:p.decision_ref};
 try{
  const out=await rpc(name,body);
  need(a==='stop'?out==='STOPPED':a==='admit1'?out?.admitted===true&&out.slot===1&&out.onDigest===p.on_digest:out===null,'Unexpected mutation result');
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
 async function checkRuntime(p){
  const version=p.runtime_version;
  // Exact private custody receipt; raw object metadata never returned/logged.
  const raw=await rpc('service_read_image_preview_switch_receipt',{p_kind:'on',p_private_digest:p.on_digest});
  need(typeof raw==='string'&&sha(raw)===p.on_digest,'Exact ON receipt custody unavailable');
  const receipt=JSON.parse(raw),tuple=receipt.tuple;
  need(canonical(receipt)===raw&&receipt.version===version&&tuple?.target_mode==='owner_selected_existing'&&receipt.payloadSha===digest(tuple),'Exact ON receipt scope refused');
  need(tuple.actor_profile_id===p.actor_profile_id&&tuple.oauth_client_id===p.oauth_client_id&&tuple.source===p.source&&tuple.parent_id===p.parent_id&&tuple.image_id===p.image_id,'Admission tuple differs');
  need(scopePayload(tuple)===receipt.token&&Date.parse(p.expires_at)<=tuple.expiresMs,'Admission scope expired');
  need(verifySelectedTargetSnapshot(tuple,p.expected_metadata),'Selected target metadata refused');
  // Reconfirm exact active owner and plugin consent/session and artist ACL
  // through existing protected READ-ONLY management authority; no image bytes.
  need(e.SUPABASE_ACCESS_TOKEN&&uid(tuple.user_id)&&tuple.user_id===tuple.actor_profile_id&&uid(tuple.oauth_client_id),'Protected actor proof unavailable');
  const sqlQuote=x=>"'"+String(x).replaceAll("'","''")+"'";
  const u=sqlQuote(tuple.user_id),c=sqlQuote(tuple.oauth_client_id),parent=sqlQuote(tuple.parent_id),image=sqlQuote(tuple.image_id);
  const metadata=p.expected_metadata;
  const q=`select exists(select 1 from public.profiles p join auth.users u on u.id=p.id
   join crm_private.artist_access a on a.profile_id=p.id and a.is_active
   join public.artists ar on ar.id=a.artist_id and ar.is_active
   join crm_private.artist_state ast on ast.artist_id=ar.id and ast.is_active
   join public.enquiries en on en.artist_id=ar.id and en.id=${parent}::uuid and en.archived_at is null
   join public.enquiry_files f on f.enquiry_id=en.id and f.id=${image}::uuid and f.upload_state='ready'
   join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path
   join storage.buckets b on b.id=o.bucket_id and not b.public
   join crm_private.gpt_action_clients gc on gc.oauth_client_id=${c} and gc.is_active and gc.can_manage_crm and gc.binding_mode='profile'
   join crm_private.gpt_profile_artist_contexts ctx on ctx.gpt_client_id=gc.id and ctx.profile_id=p.id and ctx.artist_id=ar.id
   join auth.oauth_clients oc on oc.id::text=gc.oauth_client_id and oc.deleted_at is null and oc.client_type::text='public' and oc.token_endpoint_auth_method='none'
   join auth.oauth_consents co on co.client_id=oc.id and co.user_id=p.id and co.revoked_at is null
   join auth.sessions s on s.oauth_client_id=oc.id and s.user_id=p.id and (s.not_after is null or s.not_after>now())
   where p.id=${u}::uuid and p.role='owner' and p.is_active
   and (select count(*) from public.profiles p2 where p2.role='owner' and p2.is_active)=1
   and crm_private.capability_from_grant(p.role,a.access_level,a.can_view_finance,a.can_manage_finance,a.can_manage_sessions,a.can_manage_integrations,'manage')
   and exists(select 1 from auth.refresh_tokens rt where rt.session_id=s.id and rt.revoked=false)
   and o.id=${sqlQuote(metadata.object_id)}::uuid and to_jsonb(o)->>'version'=${sqlQuote(metadata.object_version)}
   and o.updated_at=${sqlQuote(metadata.object_updated_at)}::timestamptz and o.metadata->>'size'=${sqlQuote(metadata.byte_size)}
   and f.byte_size=${sqlQuote(metadata.byte_size)}::bigint and o.metadata->>'mimetype'='image/png' and f.mime_type='image/png') as ready`;
  const proof=await fetch('https://api.supabase.com/v1/projects/vfjexhfdbrjmuxfdvbdx/database/query',{method:'POST',headers:{Authorization:'Bearer '+e.SUPABASE_ACCESS_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({query:q,read_only:true}),redirect:'error',signal:AbortSignal.timeout(15000)});
  need(proof.ok,'Selected actor/OAuth/ACL proof unavailable');
  const rows=await proof.json();need(Array.isArray(rows)&&rows.length===1&&rows[0]?.ready===true,'Selected actor/OAuth/ACL proof refused');
  need(sha(e.CLOUDFLARE_ACCOUNT_ID||'')==='1d4cd1b25f7f387e085b8be8e9b2ae951e072c02f03dfcfad28c14eb61c4721c'&&e.CLOUDFLARE_API_TOKEN,'Exact runtime account refused');
  async function cf(path){const r=await fetch(API+e.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/vishar-mcp-production'+path,{headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(15000)});need(r.ok,'Runtime readback refused');const j=await r.json();need(j.success===true,'Runtime readback rejected');return j.result}
  const ds=await cf('/deployments'),active=(ds.deployments?.[0]||ds[0]),vs=active?.versions;
  need(active?.strategy==='percentage'&&vs?.length===1&&vs[0].percentage===100&&vs[0].version_id===version&&active.id===receipt.deployment,'Live canary version differs');
  const v=await cf('/versions/'+version),b=v.resources?.bindings;
  need(v.id===version&&Array.isArray(b)&&digest(v.annotations)===digest(receipt.annotations),'Runtime bindings unavailable');
  need(b.filter(x=>x.name==='MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE').length===1&&b.find(x=>x.name==='MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE')?.text===receipt.token,'Live canary scope mismatch');
  const settings=await cf('/settings');
  need(settings.bindings?.filter(x=>x.name==='MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE').length===1&&settings.bindings.find(x=>x.name==='MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE')?.text===receipt.token,'Script scope mismatch');
  for(const [name,text] of [['VISHAR_ENVIRONMENT','production'],['SUPABASE_URL',DB],['MCP_PRIVATE_IMAGE_PREVIEW_ENABLED','false'],['MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED','true'],['MCP_PRIVATE_IMAGE_MAX_BYTES','1048576']])need(b.filter(x=>x.name===name).length===1&&b.find(x=>x.name===name)?.text===text,'Unexpected live canary binding');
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
