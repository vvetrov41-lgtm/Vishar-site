// Exact owner-approved Day21 protection. Read-only verification; only existing protected workflow performs migration.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import {LOGICAL_BACKUP,LOGICAL_LEDGER_QUERY,verifyMigratorPaths,management,VPS_BACKUP_SCRIPT_PATHS} from './private-image-apply-gate.mjs';
import {verifyBackup} from './private-checkin-release.mjs';
const DIR='supabase/migrations';
export const FILES=Object.freeze(["20261228100000_cover_up_guide_day21.sql"]);
export const SQL_SHA=Object.freeze(["2f39734903e001d9f8d0b81adead2af61a1abbb9caf6608b5220d286f68d772b"]);
export const TREE="7dc007c51b1294d1a825c81a7e9497ce2b91d80e";
export const MANIFEST="98b0809e022f40a937ea719dec5dfc4478578e0841f9c5d4f59c4a6721a1f2b6";
export const PREFIXES=Object.freeze([{ledger_count:481,ledger_head:"20261228060000",ledger_sha256:"239c086b9798e21949193fcacde558e9f6f725e3a951b716b3f4eec7c9e7bc2e"},{ledger_count:482,ledger_head:"20261228100000",ledger_sha256:"f44aab4ae5475970be281674b6a5f060c27c25271b6dc8c3ae9f1ef0179842b7"}].map(Object.freeze));
export const PRIOR=PREFIXES[0], AFTER=PREFIXES[1];
export const REFS=Object.freeze({dryRun:"release/private-crm-rc1758-backend-auth-day21-dry-run",apply:"release/private-crm-rc1758-backend-auth-day21-apply"});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-day21-release-dry-run.json';
const MANIFESTS=Object.freeze(["deb1f8e2f7e71f812303093e84d58406191bcd3b64e333a7a65153cd9de30ae2",MANIFEST]);
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-day21-release.mjs','scripts/private-checkin-release.mjs',
 'scripts/private-image-apply-gate.mjs','scripts/inject-historical-migration.mjs','scripts/verify-today-db-release.mjs',WORKFLOW,
 '.github/workflows/gmail-backend-production-redeploy.yml','workers/lib/lead-magnets/delivery.mjs','workers/lib/lead-magnets/sequence.json',
 ...Object.values(VPS_BACKUP_SCRIPT_PATHS)];
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{maxBuffer:16*1024*1024});
const version=f=>f.split('_',1)[0];
const hex40=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const query=text=>management('query',{method:'POST',body:JSON.stringify({query:text,read_only:true})});
const one=rows=>{need(Array.isArray(rows)&&rows.length===1,'Unexpected production metadata');return rows[0];};
const matches=(a,b)=>Object.keys(b).every(k=>a?.[k]===b[k]);
export const approvalText=source=>`APPLY DAY21 ${FILES.map((f,i)=>version(f)+":"+SQL_SHA[i]).join(",")} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.DAY21_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner DAY21 apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'DAY21 migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'DAY21 SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'DAY21 manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===482&&new Set(versions).size===482&&PREFIXES.every((pin,i)=>versions[pin.ledger_count-1]===pin.ledger_head&&sha(versions.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"DAY21 exact ledger source drift");
 return files;
}
function verifySource(){
 const expected=verifyPinnedSource();git('diff','--quiet','HEAD','--',DIR,'supabase/function-manifest.tsv');
 const actual=readdirSync(DIR).filter(f=>f.endsWith('.sql')).sort();
 need(JSON.stringify(expected)===JSON.stringify(actual)&&sha(readFileSync(DIR+'/'+CAPTION_HISTORY.file))===CAPTION_HISTORY.sha256,'Historical migration materialization drift');
 return expected;
}
export function validateLedger(listing,files){
 const local=files.map(version).sort(), rows=listing.replaceAll(String.fromCharCode(96),'').split(/\r?\n/).map(l=>/^\s*([0-9]*)\s*\|\s*([0-9]*)\s*\|/.exec(l)).filter(Boolean);
 need(local.length===482&&new Set(local).size===482&&rows.length===482&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<481?local[i]:""))&&PREFIXES.every(pin=>local[pin.ledger_count-1]===pin.ledger_head&&sha(local.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"Not exact 481 + one DAY21 ledger");
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===FILES.length&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Day21 batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact DAY21 dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'DAY21 dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','DAY21 protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact DAY21 migration ledger')==='success'&&step('Verify exact DAY21 migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove DAY21 dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(prefix){
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected production manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(sha(actual.join('\n')+'\n')===MANIFESTS[prefix],'Exact prefix function manifest changed; stop');
}
export function verifyQueueState(row,prefix){
 need(row.constraint_ok===true&&row.duplicate_jobs===0&&row.invalid_timing===0&&row.orphan_jobs===0,
      'Day21 queue or constraint invariant differs; stop');
 if(prefix===0)need(row.jobs===0,'Day21 jobs exist before activation');
}
async function verifyState(prefix){
 const row=one(await query(`select
   exists(select 1 from pg_constraint where conrelid='crm_private.lead_magnet_delivery_jobs'::regclass
     and conname='lead_magnet_delivery_jobs_step_check' and contype='c' and convalidated
     and (position('21' in pg_get_constraintdef(oid))>0)=${prefix===1?'true':'false'}) constraint_ok,
   (select count(*)::int from crm_private.lead_magnet_delivery_jobs where step=21) jobs,
   (select count(*)::int from (select enrolment_id,asset_version from crm_private.lead_magnet_delivery_jobs
     where step=21 group by enrolment_id,asset_version having count(*)>1) x) duplicate_jobs,
   (select count(*)::int from crm_private.lead_magnet_delivery_jobs j where j.step=21 and not exists(
     select 1 from crm_private.lead_magnet_delivery_jobs d where d.step=14 and d.status='sent'
       and d.enrolment_id=j.enrolment_id and d.asset_version=j.asset_version and d.artist_id=j.artist_id)) orphan_jobs,
   (select count(*)::int from crm_private.lead_magnet_delivery_jobs j join crm_private.lead_magnet_delivery_jobs d
     on d.step=14 and d.status='sent' and d.enrolment_id=j.enrolment_id and d.asset_version=j.asset_version and d.artist_id=j.artist_id
     where j.step=21 and j.due_at<d.sent_at+interval '7 days') invalid_timing`));
 verifyQueueState(row,prefix);
 await verifyManifest(prefix);
 console.log('Day21 aggregate queue jobs='+row.jobs+', duplicate=0, timing violations=0, orphan=0');
}
export function selectGmailRun(runs,e){
 const admitted=runs?.filter(r=>r.head_branch==='release/private-crm-rc1758-backend-auth-gmail-redeploy-day21'
   &&r.head_sha===e.GITHUB_SHA&&r.path==='.github/workflows/gmail-backend-production-redeploy.yml'
   &&r.event==='push'&&r.status==='completed'&&r.conclusion==='success'&&r.run_attempt===1
   &&r.actor?.login===e.GITHUB_REPOSITORY_OWNER&&r.triggering_actor?.login===e.GITHUB_REPOSITORY_OWNER);
 need(admitted?.length===1,'Exact successful Day21 Gmail redeploy proof missing or ambiguous');
 return admitted[0].id;
}
export function verifyGmailJob(jobs){
 const job=jobs.jobs?.filter(j=>j.name==='Redeploy Gmail backend at exact canonical SHA'&&j.conclusion==='success');
 need(jobs.total_count===1&&job?.length===1&&['Deploy only Gmail production Worker','Read back exact Gmail production state','Verify live Gmail HTTP boundary'].every(name=>job[0].steps?.filter(x=>x.name===name&&x.conclusion==='success').length===1),'Exact Gmail redeploy/readback evidence missing');
}
async function verifyLiveWorker(e){
 const runs=readRun(`repos/${e.GITHUB_REPOSITORY}/actions/runs?head_sha=${e.GITHUB_SHA}&event=push&per_page=100`).workflow_runs;
 const runId=selectGmailRun(runs,e);
 verifyGmailJob(readRun(`repos/${e.GITHUB_REPOSITORY}/actions/runs/${runId}/jobs?per_page=100`));
 need(/^[0-9a-f]{32}$/.test(e.CLOUDFLARE_ACCOUNT_ID??'')&&e.CLOUDFLARE_API_TOKEN,'Missing protected Gmail readback credentials');
 const base='https://api.cloudflare.com/client/v4/accounts/'+e.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/vishar-gmail-production';
 const cf=async suffix=>{const r=await fetch(base+suffix,{headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN}});
  need(r.ok,'Gmail production readback failed');const body=await r.json();need(body.success===true,'Gmail production readback failed');return body.result;};
 const d=await cf('/deployments');const latest=(Array.isArray(d)?d:d.deployments)?.[0];
 need(latest?.versions?.length===1&&latest.versions[0].percentage===100,'Gmail traffic version is not exact');
 const v=await cf('/versions/'+latest.versions[0].version_id);
 need(v.annotations?.['workers/tag']===e.GITHUB_SHA,'Exact Day21-capable canonical Gmail Worker must be live first');
 const settings=await cf('/settings');
 for(const flag of ['GMAIL_OAUTH_ENABLED','GMAIL_READ_ENABLED','GMAIL_DRAIN_ENABLED','GMAIL_VLADIMIR_ENABLED','GMAIL_KRISTINA_ENABLED','LEAD_MAGNET_DELIVERY_ENABLED','LEAD_MAGNET_PUBLIC_ENABLED','LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED','LEAD_MAGNET_PDF_TRACKING_ENABLED'])
  need(settings.bindings?.filter(x=>x.name===flag&&x.type==='plain_text'&&x.text==='true').length===1,'Gmail production flag drift');
 console.log('Exact Day21-capable Gmail Worker live, existing flags preserved');
}
export function classifyLedger(row){return PREFIXES.findIndex(pin=>matches(row,pin));}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 481 + one DAY21 migrations verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered DAY21 dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected DAY21 dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact DAY21 owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'DAY21 dry-run production ledger drift');
   await verifyState(0);console.log('DAY21 exact prior manifest and empty D21 queue verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(0);await verifyLiveWorker(e);
   console.log('DAY21 preflight exact ledger, fresh restored backup, live Gmail Worker');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Day21 outcome: '+(prefix===1?'committed':prefix===0?'absent':prefix>0?'partial_prefix_'+prefix:'inconsistent'));
   need(prefix>=0,'Unexpected Day21 ledger; no retry');await verifyState(prefix);
   need(prefix===1,'Day21 migration absent; no retry');
   console.log('Exact post-manifest and Day21 queue invariants verified');
   return;
 }
 throw Error('Invalid DAY21 gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
