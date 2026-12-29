// Exact one-shot binding-only activation of on-demand Telegram /today.
// No Worker requests, client sends, model calls, code or secret changes.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {management,LOGICAL_BACKUP} from './private-image-apply-gate.mjs';
export const REPO='vvetrov41-lgtm/Vishar-site', BRANCH='agent/platform-telegram-self-service';
export const REF='release/private-crm-rc896-backend-auth-telegram-today-on';
export const FLAG='CRM_TODAY_PULSE_ENABLED';
export const P=Object.freeze({
  name:'vishar-telegram-drain-production',id:'8198ec221f264331aea7585577a534d4',version:'2a8e97d7-25f2-4960-8a40-82e1509ec4d6',
  deployment:'04752049-15a3-4890-aafd-ff6f9204a551',file:'telegram-production-scheduler.js',bytes:128562,
  module:'df05df3f874b65b0d18e91650162ff7ef379091fa274dbaf71d5e23ebcb15aac',
  oldBindings:'ba97e570a6fb47e8774bd9676a74f15f177dc512d11ec7a060318a42e6354200',newBindings:'9e9f48c5e726a584da78428b405f573c64e6e9e9349398dd3402be20836d699f',
  oldMeta:'cf7f103d84c320e59bfe21922ec41f862df1bc775382a81fcb7af83fccc469a3',newMeta:'c790fd0252d1f4e38e071615fadaf11267b2c814899c7e0b916041369ca52f29',
  settings:'b5f9d5b37431d1872921b41f15354c0e178ab5b6dc7f41d5e9ef6e5171e85004',
  cron:'0d9b7a55fc07de7676e3899558e5ec505f76b6b79ea35da13d2bfdeb0f620145',subdomain:'30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c',
  domain:'3ab73ed09c3bc39995c9cbd1d2d1b1e90c92e97b8960a5d16fd6668063f5f736'
});
class GateError extends Error{}
const need=(x,c)=>{if(!x)throw new GateError(c);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
export const digest=x=>sha(JSON.stringify(stable(x)));
const hex40=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
export function bindingSet(list){
 need(Array.isArray(list)&&list.length===31&&list.every(x=>typeof x.name==='string'&&typeof x.type==='string')&&new Set(list.map(x=>x.name)).size===list.length,'bindings_shape');
 return list.map(b=>b.type==='secret_text'?{name:b.name,type:b.type}:b).sort((a,b)=>a.name.localeCompare(b.name));
}
export function transition(bindings){
 const list=bindingSet(bindings),f=list.filter(b=>b.name===FLAG);
 need(f.length===1&&f[0].type==='plain_text'&&f[0].text==='false','flag_not_exact_off');
 for(const [name,value] of [['TELEGRAM_LINKING_ENABLED','true'],['CRM_AGENT_TELEGRAM_DIGEST_ENABLED','true'],['PRIVATE_ARRIVAL_GUIDE_ENABLED','false']])
   need(list.some(b=>b.name===name&&b.type==='plain_text'&&b.text===value),'protected_flag_drift');
 return list.map(b=>b.name===FLAG?{...b,text:'true'}:b);
}
const META_IGNORED=['id','number','created_on','modules','annotations','source','author_id','author_email','urls','startup_time_ms','bindings'];
const meta=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!META_IGNORED.includes(k)));
export function verifyVersion(v,id,on,canonical){
 need(v?.id===id&&v.main_module===P.file&&v.modules?.length===1&&v.modules[0].name===P.file&&v.modules[0].content_type==='application/javascript+module','version_shape');
 const b=Buffer.from(v.modules[0].content_base64??'','base64');
 need(b.length===P.bytes&&sha(b)===P.module,'code_drift');
 need(digest(bindingSet(v.bindings))===(on?P.newBindings:P.oldBindings),'version_bindings_drift');
 need(digest(meta(v))===(on?P.newMeta:P.oldMeta),'version_meta_drift');
 if(on)need(hex40(canonical)&&v.annotations?.['workers/tag']===canonical&&v.annotations?.['workers/message']==='Enable on-demand Telegram Today only','candidate_source_tag');
 if(!on)need(digest(transition(v.bindings))===P.newBindings,'transition_drift');
 return b;
}
export function verifySettings(snapshot,allowed){
 const {bindings,annotations,...settings}=snapshot.settings;
 need(allowed.includes(digest(bindingSet(bindings)))&&digest(settings)===P.settings,'settings_drift');
 for(const k of ['cron','subdomain','domain'])need(digest(snapshot[k])===P[k],k+'_drift');
}
export function uploadBody(prior,canonical){
 const b=verifyVersion(prior,P.version,false);
 return {main_module:P.file,modules:[{name:P.file,content_type:'application/javascript+module',content_base64:b.toString('base64')}],
 bindings:bindingSet(prior.bindings).map(x=>x.name===FLAG?{type:'plain_text',name:FLAG,text:'true'}:{type:'inherit',name:x.name,version_id:P.version}),
 compatibility_date:prior.compatibility_date,usage_model:prior.usage_model,
 annotations:{'workers/tag':canonical,'workers/message':'Enable on-demand Telegram Today only'}};
}
function traffic(x){const d=(x.deployments??x)[0];need(d?.versions?.length===1&&d.versions[0].percentage===100,'traffic_not_single');return {version:d.versions[0].version_id,deployment:d.id};}
const script='/scripts/'+P.name,versionPath='/workers/'+P.id+'/versions';
async function snapshot(cf){
 const v=await cf(versionPath);
 return {traffic:traffic(await cf(script+'/deployments')),latest:(v.items??v)[0]?.id,
   settings:await cf(script+'/settings'),cron:await cf(script+'/schedules'),subdomain:await cf(script+'/subdomain'),domain:await cf('/domains?service='+P.name)};
}
const version=(cf,id)=>cf(versionPath+'/'+id+'?include=modules');
const promote=(cf,id)=>cf(script+'/deployments?force=false','POST',{strategy:'percentage',versions:[{version_id:id,percentage:100}]});
// Only the deployment receipt returned by our own mutation can authorize rollback.
export function deploymentReceipt(result,id){
 need(uuid(result?.id),'deployment_receipt_missing_id');
 // If the write response contains a traffic assertion, it must be exact.
 // Some versions of the API return an ID-only successful response.
 if(Object.hasOwn(result,'versions'))need(result.versions?.length===1&&result.versions[0].version_id===id&&result.versions[0].percentage===100,'deployment_receipt_conflict');
 if(Object.hasOwn(result,'strategy'))need(result.strategy==='percentage','deployment_receipt_strategy');
 return result.id;
}
export function exactDeploymentRecord(record,receipt,id){
 need(uuid(receipt)&&record?.id===receipt&&record.strategy==='percentage'&&record.versions?.length===1&&record.versions[0].version_id===id&&record.versions[0].percentage===100,'deployment_readback_conflict');
 return receipt;
}
// A positive returned UUID, not an ID guessed from current traffic, names our
// own write. Authenticate it through the provider's exact GET before use.
export async function authenticateDeploymentReceipt(cf,result,id){
 const receipt=deploymentReceipt(result,id);
 return exactDeploymentRecord(await cf(script+'/deployments/'+receipt),receipt,id);
}
export async function observeUnknownPromotion(cf,candidate,canonical){
 try{
  const s=await snapshot(cf);verifySettings(s,[P.newBindings]);
  need(s.latest===candidate&&s.traffic.version===candidate&&uuid(s.traffic.deployment),'not_exact_candidate');
  verifyVersion(await version(cf,candidate),candidate,true,canonical);
  exactDeploymentRecord(await cf(script+'/deployments/'+s.traffic.deployment),s.traffic.deployment,candidate);
  const final=await snapshot(cf);verifySettings(final,[P.newBindings]);need(final.latest===candidate&&final.traffic.version===candidate&&final.traffic.deployment===s.traffic.deployment,'observation_moved');
  // Observation only: never manufacture ownership from the active ID.
  return 'exact desired version OBSERVED '+candidate+' deployment '+s.traffic.deployment;
 }catch{return 'current desired deployment not proved';}
}
export function requireOwnedDeployment(snapshot,id,receipt){
 need(uuid(receipt)&&snapshot?.traffic?.version===id&&snapshot.traffic.deployment===receipt,'foreign_or_unknown_deployment');
}
async function baseline(cf,latest=P.version,allow=[P.oldBindings]){
 const s=await snapshot(cf);verifySettings(s,allow);
 need(s.traffic.version===P.version&&s.traffic.deployment===P.deployment&&s.latest===latest,'baseline_drift');
 const v=await version(cf,P.version);verifyVersion(v,P.version,false);return v;
}
export async function runActivation(cf,canonical,verifyCurrent,verifyDatabase){
 const prior=await baseline(cf);await verifyCurrent();await verifyDatabase();
 const created=await cf(versionPath+'?deploy=false','POST',uploadBody(prior,canonical));
 need(uuid(created?.id)&&created.id!==P.version,'upload_reply_unknown');
 const id=created.id,allowed=[P.oldBindings,P.newBindings];
 // Settings can describe the latest uploaded version; prior traffic and
 // immutable version independently prove that activation has not happened.
 await baseline(cf,id,allowed);verifyVersion(await version(cf,id),id,true,canonical);
 await verifyCurrent();await verifyDatabase();
 await baseline(cf,id,allowed);verifyVersion(await version(cf,id),id,true,canonical);
 let own=null;
 try{
  own=await authenticateDeploymentReceipt(cf,await promote(cf,id),id);
  need(own!==P.deployment,'deployment_receipt_unknown');
  const immediate=await snapshot(cf);verifySettings(immediate,[P.newBindings]);need(immediate.latest===id,'promotion_latest_drift');
  requireOwnedDeployment(immediate,id,own);verifyVersion(await version(cf,id),id,true,canonical);
  await verifyDatabase();await verifyCurrent();
  const final=await snapshot(cf);verifySettings(final,[P.newBindings]);need(final.latest===id,'promotion_latest_drift');
  requireOwnedDeployment(final,id,own);verifyVersion(await version(cf,id),id,true,canonical);
 }catch(e){
  // An unknown write response or foreign same-version deployment is not
  // authority to overwrite traffic. Only roll back our own exact receipt.
  if(!own||own===P.deployment){
   const reason=e instanceof GateError?e.message:'write_or_read_transport_unknown';
   const observed=await observeUnknownPromotion(cf,id,canonical);
   throw new GateError('PROMOTION RECEIPT UNKNOWN ('+reason+'); '+observed+'; no own receipt, no rollback, no retry');
  }
  try{
   const s=await snapshot(cf);verifySettings(s,[P.newBindings]);need(s.latest===id,'rollback_latest_drift');requireOwnedDeployment(s,id,own);
   verifyVersion(await version(cf,id),id,true,canonical);verifyVersion(await version(cf,P.version),P.version,false);
   const current=await snapshot(cf);verifySettings(current,[P.newBindings]);need(current.latest===id,'rollback_latest_drift');requireOwnedDeployment(current,id,own);
   const restored=await authenticateDeploymentReceipt(cf,await promote(cf,P.version),P.version);
   need(restored!==own&&restored!==P.deployment,'rollback_receipt_unknown');
   const after=await snapshot(cf);verifySettings(after,allowed);requireOwnedDeployment(after,P.version,restored);
   verifyVersion(await version(cf,P.version),P.version,false);
  }catch{throw new GateError('ROLLBACK UNKNOWN; stop; no retry or overwrite');}
  throw new GateError('Activation stopped; exact own rollback receipt verified at 100%');
 }
 return {version:id,deployment:own};
}
const marker=c=>'TELEGRAM TODAY ON canonical='+c+' prior='+P.version+' flag='+FLAG+':false->true';
function gh(p){return JSON.parse(execFileSync('gh',['api','repos/'+REPO+'/'+p],{encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:8*1024*1024}));}
const head=branch=>gh('git/ref/heads/'+branch).object?.sha;
const query=q=>management('query',{method:'POST',body:JSON.stringify({query:q,read_only:true})});
async function verifyDatabase(){
 const rows=await query(`select (select count(*)=1 and bool_and(enabled and deterministic_state and today_pulse) from crm_private.crm_agent_config)
 and (select count(*)>0 from crm_private.telegram_destinations where is_active)
 and (select count(*)=1 and bool_and(has_function_privilege('service_role',p.oid,'execute') and not has_function_privilege('anon',p.oid,'execute') and not has_function_privilege('authenticated',p.oid,'execute')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='service_telegram_today_pulse') as ready`);
 need(rows?.length===1&&rows[0].ready===true,'database_today_not_ready');
}
function cfFactory(e){
 need(e.CLOUDFLARE_ACCOUNT_ID&&sha(e.CLOUDFLARE_ACCOUNT_ID)==='1d4cd1b25f7f387e085b8be8e9b2ae951e072c02f03dfcfad28c14eb61c4721c'&&e.CLOUDFLARE_API_TOKEN,'cloudflare_auth');
 const base='https://api.cloudflare.com/client/v4/accounts/'+e.CLOUDFLARE_ACCOUNT_ID+'/workers';
 return async(p,method='GET',body)=>{
  let r;try{r=await fetch(base+p,{method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});}
  catch{throw new GateError('cloudflare_transport');}
  need(r.ok,'cloudflare_http_'+r.status);
  let x;try{x=await r.json();}catch{throw new GateError('cloudflare_reply_invalid');}
  need(x?.success===true,'cloudflare_refusal');return x.result;
 };
}
async function main(){
 const e=process.env;need(e.GITHUB_REPOSITORY===REPO&&e.GITHUB_REF_NAME===REF&&e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.EVENT_CREATED==='false'&&e.EVENT_FORCED==='false'&&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA),'owner_gate');
 const canonical=head(BRANCH);need(hex40(canonical)&&head(REF)===e.GITHUB_SHA&&e.EVENT_BEFORE===canonical,'source_drift');
 const c=gh('git/commits/'+e.GITHUB_SHA),p=gh('git/commits/'+canonical);
 need(c.sha===e.GITHUB_SHA&&c.parents?.length===1&&c.parents[0].sha===canonical&&c.tree?.sha===p.tree?.sha&&c.message?.trim()===marker(canonical),'marker_gate');
 const runs=gh('actions/runs?head_sha='+canonical+'&event=push&per_page=100').workflow_runs;
 for(const name of ['Static Validation','CRM and booking validation','Vishar skills integrity']){
  const selected=runs.filter(r=>r.name===name&&r.head_sha===canonical&&r.head_branch===BRANCH&&r.event==='push');
  need(selected.length>0&&selected.every(r=>r.status==='completed'&&r.conclusion==='success'),'canonical_ci');
 }
 const verifyCurrent=async()=>need(head(BRANCH)===canonical&&head(REF)===e.GITHUB_SHA,'source_moved');
 const done=await runActivation(cfFactory(e),canonical,verifyCurrent,verifyDatabase);
 console.log('Telegram Today ON; code and all other settings unchanged; active version '+done.version+' deployment '+done.deployment+'; rollback '+P.version);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{await main();}catch(e){console.error('Telegram Today stopped: '+(e instanceof GateError?e.message:'unexpected failure; no retry'));process.exitCode=1;}
