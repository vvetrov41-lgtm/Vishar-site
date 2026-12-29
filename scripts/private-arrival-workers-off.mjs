// Two exact predecessor-only Worker versions, arrival OFF. Protected operator;
// no script settings, schedules, domains, storage, secrets or provider messages.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { management, LOGICAL_LEDGER_QUERY, LOGICAL_BACKUP } from './private-image-apply-gate.mjs';

export const REF='release/private-crm-rc1769-arrival-workers-off';
const DB_WORKFLOW='.github/workflows/deploy-private-production-database.yml';
const PRIOR_ATTEMPT=Object.freeze({id:'52429290849',source:'34039ed250a811080f46736f44c66414697a8145',
 workflow:'.github/workflows/private-arrival-workers-off.yml',job:162184488279});
const FLAG='PRIVATE_ARRIVAL_GUIDE_ENABLED';
const EXTRA='MARKETING_CREATIVE_OBSERVATION_PILOT_AT';
const P=Object.freeze([
 Object.freeze({name:'vishar-telegram-drain-production',workerId:'8198ec221f264331aea7585577a534d4',host:'telegram.vishartattoo.com',source:'85238c47658dd94a1c13963e98801cf814e0ae8d',
  previous:'7fb44417-1fc4-4ee9-9a75-df2d323d5eac',deployment:'79b0fb85-71ab-4f73-84cb-7cf116288d96',
  tag:'5eb425890e5a0b821f107c59fca018099ebf0bf9',file:'telegram-production-scheduler.js',out:'arrival-telegram-bundle',
  bundle:'df05df3f874b65b0d18e91650162ff7ef379091fa274dbaf71d5e23ebcb15aac',
  oldBundle:'168348b8ef6a77441f0fb62ff8edf8af8d47842670193cd8821d5f253b99b2b8',
  settings:'b25c229dc59ac73102a4b832df06346706359e673fe262c29f5cae570948eb96',
  bindings:'ad36bb0a832f82915d57277e659a65d0a246a074f84ac7e6045a08fa901dba76',
  versionBindings:'503d8f649341ff7b05ecfc3b9b7d3cd926787f7ed07fdaa16fa0e7757de607de',
  cron:'0d9b7a55fc07de7676e3899558e5ec505f76b6b79ea35da13d2bfdeb0f620145',
  domain:'3ab73ed09c3bc39995c9cbd1d2d1b1e90c92e97b8960a5d16fd6668063f5f736',count:30,inherit:29,extra:EXTRA,
  resume:Object.freeze({rollback:'fb1a2920-1087-42c8-80f2-e70f1891374a',candidate:'2a8e97d7-25f2-4960-8a40-82e1509ec4d6'})}),
 Object.freeze({name:'vishar-booking-host-production',workerId:'72ed9c8b78134e9e8b0c76150cc5d2f0',host:'booking.vishartattoo.com',source:'e1cd296778c7a1fa7a2a8614317695f2c3465861',
  previous:'68b16741-458d-4d8d-9256-944613357adb',deployment:'fd44758a-1a19-4938-8141-9518fbc62d14',
  tag:null,file:'booking-host-production.js',out:'arrival-booking-bundle',
  bundle:'e2e95f85810af879408a6fc7976c5fee368f0354ac445e0b9319129b6716df61',
  oldBundle:'a22bebaae52f99220c27b5cffcc5b4688b47aed2568ad60385052ea0f710b2e4',
  settings:'a37141c73c8a68b1c17a5d542cccd815fb1d7f5997da2510bee7ec1c717720e8',
  bindings:'73944401a15822e394f80fc9b81094dbf5289d88a50f4530e4697a04530d9d9d',
  versionBindings:'73944401a15822e394f80fc9b81094dbf5289d88a50f4530e4697a04530d9d9d',
  cron:'6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
  domain:'4ad1f06b727a026ab49032ba8f8971cbe687f076d6088a07f8a0d006889bfd41',count:1,inherit:1,extra:null}),
]);
const SUBDOMAIN='30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c';
const hex40=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
class GateError extends Error{}
const need=(ok,code)=>{if(!ok)throw new GateError(code);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const digest=x=>sha(JSON.stringify(stable(x)));
const equals=(a,b)=>digest(a)===digest(b);
function bindingSet(list){
 need(Array.isArray(list)&&list.every(x=>x&&typeof x.name==='string'&&typeof x.type==='string')
  &&new Set(list.map(x=>x.name)).size===list.length,'binding_shape');
 return list.map(x=>x.type==='secret_text'?{name:x.name,type:x.type}:x).sort((a,b)=>a.name.localeCompare(b.name));
}
const runtimeSettings=s=>({compatibility_date:s.compatibility_date,compatibility_flags:s.compatibility_flags??[],usage_model:s.usage_model});
const scalarSettings=s=>({compatibility_date:s.compatibility_date,compatibility_flags:s.compatibility_flags??[],usage_model:s.usage_model,
 logpush:s.logpush,tail_consumers:s.tail_consumers??[],observability:s.observability??null});
const currentVersion=d=>{const a=Array.isArray(d)?d:d?.deployments;need(a?.[0]?.versions?.length===1&&a[0].versions[0].percentage===100,'traffic_not_single');return {deployment:a[0].id,version:a[0].versions[0].version_id};};
function defaultOffName(x){return x.name===FLAG||x.name==='PRIVATE_ARRIVAL_CONTENT';}
export function planBindings(pin,settingsBindings,versionBindings){
 const prior=bindingSet(settingsBindings), version=bindingSet(versionBindings);
 need(prior.length===pin.count&&version.length===pin.inherit&&!prior.some(defaultOffName)&&!version.some(defaultOffName),'prior_scope');
 const map=new Map(prior.map(x=>[x.name,x]));
 need(version.every(x=>map.has(x.name)&&equals(map.get(x.name),x)),'prior_version_binding_drift');
 const extra=prior.filter(x=>!version.some(y=>y.name===x.name));
 need(extra.length===(pin.extra?1:0)&&(!pin.extra||(extra[0].name===pin.extra&&extra[0].type==='plain_text'&&typeof extra[0].text==='string')),'extra_binding_drift');
 const upload=version.map(x=>({name:x.name,type:'inherit',version_id:pin.previous}));
 if(pin.extra)upload.push({name:extra[0].name,type:'plain_text',text:extra[0].text});
 const expected=[...prior];
 if(pin.extra){const flag={name:FLAG,type:'plain_text',text:'false'};upload.push(flag);expected.push(flag);}
 return {upload,expected:bindingSet(expected),prior,rollbackUpload:upload.filter(x=>x.name!==FLAG)};
}
export function verifyResolved(expected,actual){need(equals(bindingSet(expected),bindingSet(actual)),'resolved_bindings_differ');}
// The resource version endpoint is traffic-authoritative only together with
// deployment readback; /scripts/settings reports latest uploaded bindings,
// even before traffic moves. Resume pins BOTH inert versions from run52429290849.
export function verifyLatestSettings(plan,actual,rollback=false){
 const got=bindingSet(actual);
 need(equals(plan.expected,got)||(rollback&&equals(plan.prior,got)),'latest_settings_drift');
}
export function verifySettingsStage(plan,actual,stage){
 need(stage==='pre-upload'||stage==='post-upload','settings_stage');
 if(stage==='pre-upload')verifyResolved(plan.prior,actual);
 else verifyLatestSettings(plan,actual);
}
export function verifyDBEvidence(run,jobs,e){
 need(String(run?.id)===e.ARRIVAL_DB_APPLY_RUN_ID&&run.head_sha===e.ARRIVAL_DB_APPLY_SOURCE_SHA
  &&run.head_branch==='release/private-crm-rc1769-backend-auth-arrival-apply'&&run.path===DB_WORKFLOW
  &&run.event==='workflow_dispatch'&&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1
  &&run.actor?.login===e.GITHUB_REPOSITORY_OWNER&&run.triggering_actor?.login===e.GITHUB_REPOSITORY_OWNER,'db_run_drift');
 const j=jobs?.jobs?.filter(x=>x.name==='Private CRM production database gate'&&x.conclusion==='success');
 const b=jobs?.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer'&&x.conclusion==='skipped');
 need(jobs.total_count===2&&j?.length===1&&b?.length===1&&['Verify production state before the ARRIVAL apply','Apply production migrations without seed','Read back the ARRIVAL apply'].every(n=>j[0].steps?.filter(x=>x.name===n&&x.conclusion==='success').length===1),'db_job_drift');
}
const approval=e=>`RESUME ARRIVAL WORKERS OFF after=52429290849 source=${e.GITHUB_SHA} database=${e.ARRIVAL_DB_APPLY_SOURCE_SHA} run=${e.ARRIVAL_DB_APPLY_RUN_ID}`;
export function verifyOwner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REF&&e.GITHUB_EVENT_NAME==='push'
  &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
  &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&hex40(e.ARRIVAL_DB_APPLY_SOURCE_SHA)&&/^[1-9][0-9]{0,19}$/.test(e.ARRIVAL_DB_APPLY_RUN_ID??'')
  &&e.ARRIVAL_WORKER_OFF_APPROVAL===approval(e),'owner_gate');
}
function gh(path){try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:8*1024*1024}));}catch{throw new GateError('github_readback');}}
export function verifySourceCI(runs,sha){
 const selected=runs?.filter(r=>r.head_sha===sha&&r.event==='pull_request');
 need(selected?.length>0&&selected.every(r=>r.status==='completed'&&r.conclusion==='success')
  &&['Static Validation','CRM and booking validation','Vishar skills integrity'].every(n=>selected.filter(r=>r.name===n).length===1),'operator_source_ci');
}
export function verifyPriorAttempt(run,jobs,owner){
 need(String(run?.id)===PRIOR_ATTEMPT.id&&run.head_sha===PRIOR_ATTEMPT.source&&run.path===PRIOR_ATTEMPT.workflow
  &&run.head_branch===REF&&run.event==='push'&&run.run_attempt===1&&run.status==='completed'&&run.conclusion==='failure'
  &&run.actor?.login===owner&&run.triggering_actor?.login===owner,'previous_attempt_drift');
 const j=jobs?.jobs?.filter(x=>x.id===PRIOR_ATTEMPT.job&&x.name==='Exact predecessor-only Booking and Telegram OFF'&&x.conclusion==='failure');
 need(jobs.total_count===1&&j?.length===1
  &&j[0].steps?.filter(x=>x.name==='Build exact predecessor-only bundles without credentials or deployment'&&x.conclusion==='success').length===1
  &&j[0].steps?.filter(x=>x.name==='Verify installed database and release exact isolated OFF versions'&&x.conclusion==='failure').length===1,'previous_job_drift');
}
function verifyOperatorCI(e){
 const r=gh(`repos/${e.GITHUB_REPOSITORY}/actions/runs?head_sha=${e.GITHUB_SHA}&event=pull_request&per_page=100`);
 verifySourceCI(r.workflow_runs,e.GITHUB_SHA);
 const prev='repos/'+e.GITHUB_REPOSITORY+'/actions/runs/'+PRIOR_ATTEMPT.id;
 verifyPriorAttempt(gh(prev),gh(prev+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
}
async function verifyDatabase(e){
 const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${e.ARRIVAL_DB_APPLY_RUN_ID}`;
 verifyDBEvidence(gh(root),gh(root+'/jobs?per_page=100'),e);
 const query=sql=>management('query',{method:'POST',body:JSON.stringify({query:sql,read_only:true})});
 const l=await query(LOGICAL_LEDGER_QUERY);
 need(l?.length===1&&l[0].ledger_count===487&&l[0].ledger_head==='20261228220000'
  &&l[0].ledger_sha256==='73e47c5c20c96cdb3465606806de80ac7b4bbd93c65d7b4d4bd3a86905d6aa0b','db_ledger_drift');
 const rows=await query('select (select count(*)::int from crm_private.private_arrival_settings) settings,(select count(*)::int from crm_private.private_arrival_admissions) admissions,(select count(*)::int from crm_private.private_arrival_capabilities) capabilities,(select count(*)::int from crm_private.private_arrival_capability_sessions) capability_sessions');
 need(rows?.length===1&&['settings','admissions','capabilities','capability_sessions'].every(k=>rows[0][k]===0),'arrival_not_dormant');
}
function cfFactory(e){
 need(/^[0-9a-f]{32}$/.test(e.CLOUDFLARE_ACCOUNT_ID??'')&&sha(e.CLOUDFLARE_ACCOUNT_ID)==='1d4cd1b25f7f387e085b8be8e9b2ae951e072c02f03dfcfad28c14eb61c4721c'&&e.CLOUDFLARE_API_TOKEN,'cf_auth_missing');
 const base='https://api.cloudflare.com/client/v4/accounts/'+e.CLOUDFLARE_ACCOUNT_ID+'/workers';
 return async (path,method='GET',body)=>{
  let r;try{r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN,
   ...(body instanceof FormData?{}:body?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(30000)});}
  catch{throw new GateError('cf_transport');}
  need(r.ok,'cf_http');let x;try{x=await r.json();}catch{throw new GateError('cf_response');}need(x.success===true,'cf_refusal');return x.result;
 };
}
async function snapshot(cf,p,version){
 const root='/scripts/'+p.name;
 const resource=await cf('/workers/'+p.workerId);need(resource.id===p.workerId&&resource.name===p.name,'worker_identity_drift');
 return {traffic:currentVersion(await cf(root+'/deployments')),settings:await cf(root+'/settings'),
  version:await cf(root+'/versions/'+version),cron:await cf(root+'/schedules'),subdomain:await cf(root+'/subdomain'),
  domain:await cf('/domains?hostname='+encodeURIComponent(p.host))};
}
function stableSettings(p,s){
 need(digest(scalarSettings(s.settings))===p.settings&&digest(s.cron)===p.cron
  &&digest(s.domain)===p.domain&&digest(s.subdomain)===SUBDOMAIN,'script_settings_drift');
}
function baseline(p,s,priorBindings=s.settings.bindings,stage='pre-upload'){
 stableSettings(p,s);need(s.traffic.deployment===p.deployment&&s.traffic.version===p.previous&&s.version.id===p.previous
  &&(s.version.annotations?.['workers/tag']??null)===p.tag,'prior_deployment_drift');
 need(digest(bindingSet(priorBindings))===p.bindings&&digest(bindingSet(s.version.resources.bindings))===p.versionBindings,'prior_binding_digest');
 const plan=planBindings(p,priorBindings,s.version.resources.bindings);
 verifySettingsStage(plan,s.settings.bindings,stage);
 return plan;
}
function verifyVersion(p,s,version,expected,oldRuntime){
 stableSettings(p,s);need(s.version.id===version&&s.version.annotations?.['workers/tag']===p.source
  &&equals(runtimeSettings(s.version.resources.script_runtime),runtimeSettings(oldRuntime)),'new_version_metadata');
 verifyResolved(expected,s.version.resources.bindings);
}
function exactModule(p,x,version,hash){
 need(x?.id===version&&x.main_module===p.file&&x.modules?.length===1
  &&x.modules[0].name===p.file&&x.modules[0].content_type==='application/javascript+module'
  &&sha(Buffer.from(x.modules[0].content_base64??'','base64'))===hash,'version_module_drift');
 return {name:p.file,content_type:'application/javascript+module',content_base64:x.modules[0].content_base64};
}
async function prepareRollback(cf,p,plan,old){
 const resource='/workers/'+p.workerId+'/versions';
 const raw=await cf(resource+'/'+p.previous+'?include=modules');
 const module=exactModule(p,raw,p.previous,p.oldBundle);
 verifyResolved(old.version.resources.bindings,raw.bindings);
 // Booking's prior version has exactly the live bindings. Telegram has one
 // additional live scalar missing from its previous version; create a rollback
 // version with byte-identical old module and ALL current live bindings first.
 if(!p.extra){verifyResolved(plan.prior,raw.bindings);return p.previous;}
 const runtime=runtimeSettings(old.version.resources.script_runtime);
 const tag='arrival-off-rollback:'+p.previous;
 // Telegram already has this exact inert rollback; reuse, do not re-upload.
 const x=p.resume?{id:p.resume.rollback}:await cf(resource+'?deploy=false','POST',{main_module:p.file,
  annotations:{'workers/tag':tag,'workers/message':'Exact prior code and live bindings rollback'},
  ...runtime,bindings:plan.rollbackUpload,modules:[module]});
 need(uuid(x?.id)&&x.id!==p.previous,'rollback_version_invalid');
 const exact=await cf(resource+'/'+x.id+'?include=modules');
 exactModule(p,exact,x.id,p.oldBundle);verifyResolved(plan.prior,exact.bindings);
 const snap=await snapshot(cf,p,x.id);
 stableSettings(p,snap);need(snap.traffic.version===p.previous&&snap.traffic.deployment===p.deployment
  &&snap.version.annotations?.['workers/tag']===tag
  &&equals(runtimeSettings(snap.version.resources.script_runtime),runtime),'rollback_version_drift');
 verifyResolved(plan.prior,snap.version.resources.bindings);
 if(p.resume)verifyLatestSettings(plan,snap.settings.bindings);else verifyResolved(plan.prior,snap.settings.bindings);
 return x.id;
}
async function upload(cf,p,plan,old,e){
 const bytes=readFileSync(join(e.RUNNER_TEMP,p.out,p.file));need(sha(bytes)===p.bundle,'bundle_hash_drift');
 const runtime=old.version.resources.script_runtime;
 // Explicit version inheritance is supported ONLY on the Workers resource
 // version endpoint, not the legacy script version upload endpoint.
 const resource='/workers/'+p.workerId+'/versions';
 const versions=await cf(resource);
 // No accidental third Telegram version, and no duplicate Booking upload
 // if an unexpected candidate already appeared since the observed baseline.
 const items=versions?.items??versions;
 need(Array.isArray(items)&&items.length>0,'version_inventory_shape');
 if(p.resume)need(items[0]?.id===p.resume.candidate&&items[1]?.id===p.resume.rollback,'resume_version_inventory_drift');
 else need(items[0]?.id===p.previous&&!items.some(v=>v.annotations?.['workers/tag']===p.source),'booking_version_inventory_drift');
 const x=p.resume?{id:p.resume.candidate}:await cf(resource+'?deploy=false','POST',{main_module:p.file,annotations:{'workers/tag':p.source,'workers/message':'Private arrival OFF exact source'},
  compatibility_date:runtime.compatibility_date,compatibility_flags:runtime.compatibility_flags??[],usage_model:runtime.usage_model,
  bindings:plan.upload,modules:[{name:p.file,content_type:'application/javascript+module',content_base64:bytes.toString('base64')}]});
 need(uuid(x?.id)&&x.id!==p.previous,'upload_version_invalid');
 const exact=await cf(resource+'/'+x.id+'?include=modules');
 exactModule(p,exact,x.id,p.bundle);
 verifyResolved(plan.expected,exact.bindings);
 const s=await snapshot(cf,p,x.id);
 need(s.traffic.version===p.previous&&s.traffic.deployment===p.deployment,'traffic_changed_on_upload');
 verifyVersion(p,s,x.id,plan.expected,runtime);
 verifyLatestSettings(plan,s.settings.bindings); // latest upload may appear in settings while prior traffic remains active
 return x.id;
}
async function unavailable(p){
 const url='https://'+p.host+'/appointments/arrival/'+'0'.repeat(64);
 let r;try{r=await fetch(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});}catch{throw new GateError('off_http_unavailable');}
 need(r.status===404&&/no-store/.test(r.headers.get('cache-control')??'')
  &&/noindex/.test(r.headers.get('x-robots-tag')??'')&&((await r.text()).includes('This link is unavailable')),'off_boundary_drift');
}
async function deploy(cf,p,version,rollbackVersion,plan,old){
 const baselineNow=await snapshot(cf,p,p.previous);baseline(p,baselineNow,plan.prior,'post-upload');
 const root='/scripts/'+p.name;
 const started=await cf(root+'/deployments','POST',{strategy:'percentage',versions:[{version_id:version,percentage:100}]});
 need(uuid(started?.id),'deployment_reply_invalid');
 try {
  const s=await snapshot(cf,p,version);need(s.traffic.version===version&&s.traffic.deployment===started.id,'new_traffic_drift');
  verifyVersion(p,s,version,plan.expected,old.version.resources.script_runtime);
  verifyResolved(plan.expected,s.settings.bindings);
  await unavailable(p);
 }catch(err){
  // One exact rollback only if the new version is known to hold all traffic.
  const live=currentVersion(await cf(root+'/deployments'));
  need(live.version===version&&live.deployment===started.id,'rollback_uncertain');
  const restored=await cf(root+'/deployments','POST',{strategy:'percentage',versions:[{version_id:rollbackVersion,percentage:100}]});
  const s=await snapshot(cf,p,rollbackVersion);need(s.traffic.version===rollbackVersion&&s.traffic.deployment===restored.id,'rollback_readback');
  stableSettings(p,s);verifyLatestSettings(plan,s.settings.bindings,true);verifyResolved(plan.prior,s.version.resources.bindings);
  const rollback=await cf('/workers/'+p.workerId+'/versions/'+rollbackVersion+'?include=modules');
  exactModule(p,rollback,rollbackVersion,p.oldBundle);
  throw new GateError('rolled_back_exact_prior_code_and_bindings');
 }
 console.log(p.name+' exact OFF version active');
}
async function main(){
 const e=process.env;verifyOwner(e);verifyOperatorCI(e);await verifyDatabase(e);
 const cf=cfFactory(e), prior=[], plans=[], versions=[], rollbacks=[];
 // Verify and prepare exact rollback versions, then BOTH candidate versions without traffic.
 // A prior failed attempt may have created inert versions but MUST NOT have
 // changed traffic. For Telegram obtain prior binding set from the exact
 // pinned rollback version; its digest is the original pre-attempt pin.
 for(const p of P){const old=await snapshot(cf,p,p.previous);prior.push(old);
  const priorBindings=p.resume?(await cf('/workers/'+p.workerId+'/versions/'+p.resume.rollback)).bindings:old.settings.bindings;
  plans.push(baseline(p,old,priorBindings,p.resume?'post-upload':'pre-upload'));}
 for(let i=0;i<P.length;i++)rollbacks.push(await prepareRollback(cf,P[i],plans[i],prior[i]));
 for(let i=0;i<P.length;i++)versions.push(await upload(cf,P[i],plans[i],prior[i],e));
 for(let i=0;i<P.length;i++){baseline(P[i],await snapshot(cf,P[i],P[i].previous),plans[i].prior,'post-upload');}
 // Telegram unavailable route first, then the fixed-origin Booking proxy.
 for(let i=0;i<P.length;i++)await deploy(cf,P[i],versions[i],rollbacks[i],plans[i],prior[i]);
 console.log('Both exact predecessor-only arrival Workers OFF; no activation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await main();}catch(e){console.error('Arrival Worker operator stopped: '+(e instanceof GateError?e.message:'unexpected_failure'));process.exitCode=1;}
}
