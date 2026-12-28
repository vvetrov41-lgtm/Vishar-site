// Exact owner-approved Day30 protection. Read-only verification; only existing protected workflow performs migration.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import {LOGICAL_BACKUP,LOGICAL_LEDGER_QUERY,verifyMigratorPaths,management,VPS_BACKUP_SCRIPT_PATHS} from './private-image-apply-gate.mjs';
import {verifyBackup} from './private-checkin-release.mjs';
const DIR='supabase/migrations';
export const FILES=Object.freeze(["20261228210000_cover_up_guide_day30.sql"]);
export const SQL_SHA=Object.freeze(["2c7ed6ee9a64727ba07712891961b5f76f27a1ecfad9928283edd20bab4e5511"]);
export const TREE="3d5819fc0d9fcf14fbf31fdfce7fd2a84fa53070";
export const MANIFEST="fbc58c9d62171b5ee7d7855b7f46a5daddab56038796a285f15a5e14538bfeb8";
export const PREFIXES=Object.freeze([{ledger_count:485,ledger_head:"20261228180000",ledger_sha256:"8225a60c7692b243d8b2ffc42dc009f41ef48ea05ef86fe89db22f16fe25c30a"},{ledger_count:486,ledger_head:"20261228210000",ledger_sha256:"5b8b7b167cfcb853a2db7dfe09d0a0b63e1eb14a9dd3fd545055310845d3d120"}].map(Object.freeze));
export const PRIOR=PREFIXES[0], AFTER=PREFIXES[1];
export const REFS=Object.freeze({dryRun:"release/private-crm-rc1772-backend-auth-day30-dry-run",apply:"release/private-crm-rc1772-backend-auth-day30-apply"});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-day30-release-dry-run.json';
const MANIFESTS=Object.freeze(["b775f511f2c4a6cb73d8b6f490db1af1406ce5abdf049e3569aba35fcae2282f",MANIFEST]);
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-day30-release.mjs','scripts/private-checkin-release.mjs',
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
export const approvalText=source=>`APPLY DAY30 ${FILES.map((f,i)=>version(f)+":"+SQL_SHA[i]).join(",")} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.DAY30_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner DAY30 apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'DAY30 migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'DAY30 SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'DAY30 manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===486&&new Set(versions).size===486&&PREFIXES.every((pin,i)=>versions[pin.ledger_count-1]===pin.ledger_head&&sha(versions.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"DAY30 exact ledger source drift");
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
 need(local.length===486&&new Set(local).size===486&&rows.length===486&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<485?local[i]:""))&&PREFIXES.every(pin=>local[pin.ledger_count-1]===pin.ledger_head&&sha(local.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"Not exact 485 + one DAY30 ledger");
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===FILES.length&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Day30 batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact DAY30 dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'DAY30 dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','DAY30 protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact DAY30 migration ledger')==='success'&&step('Verify exact DAY30 migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove DAY30 dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(prefix){
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected production manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(sha(actual.join('\n')+'\n')===MANIFESTS[prefix],'Exact prefix function manifest changed; stop');
}
export function verifyQueueState(row,prefix){
 need(row.constraint_ok===true&&row.duplicate_jobs===0&&row.invalid_timing===0&&row.orphan_jobs===0&&row.ineligible_pending===0,
      'Day30 queue or constraint invariant differs; stop');
 if(prefix===0)need(row.jobs===0,'Day30 jobs exist before activation');
}
async function verifyState(prefix){
 const row=one(await query(`select
   exists(select 1 from pg_constraint where conrelid='crm_private.lead_magnet_delivery_jobs'::regclass
     and conname='lead_magnet_delivery_jobs_step_check' and contype='c' and convalidated
     and (position('30' in pg_get_constraintdef(oid))>0)=${prefix===1?'true':'false'}) constraint_ok,
   (select count(*)::int from crm_private.lead_magnet_delivery_jobs where step=30) jobs,
   (select count(*)::int from (select enrolment_id,asset_version from crm_private.lead_magnet_delivery_jobs
     where step=30 group by enrolment_id,asset_version having count(*)>1) x) duplicate_jobs,
   (select count(*)::int from crm_private.lead_magnet_delivery_jobs j where j.step=30 and not exists(
     select 1 from crm_private.lead_magnet_delivery_jobs d where d.step=21 and d.status='sent' and d.provider_message_id ~ '^[A-Za-z0-9_-]{1,200}$'
       and d.enrolment_id=j.enrolment_id and d.asset_version=j.asset_version and d.artist_id=j.artist_id)) orphan_jobs,
   (select count(*)::int from crm_private.lead_magnet_delivery_jobs j join crm_private.lead_magnet_delivery_jobs d
     on d.step=21 and d.status='sent' and d.provider_message_id ~ '^[A-Za-z0-9_-]{1,200}$' and d.enrolment_id=j.enrolment_id and d.asset_version=j.asset_version and d.artist_id=j.artist_id
     where j.step=30 and j.due_at<d.sent_at+interval '9 days') invalid_timing,
   (select count(*)::int from crm_private.lead_magnet_delivery_jobs j
     join crm_private.lead_magnet_enrolments e on e.id=j.enrolment_id and e.artist_id=j.artist_id
     join crm_private.lead_magnet_contacts c on c.id=e.contact_id and c.artist_id=e.artist_id
     join crm_private.lead_magnets m on m.id=e.magnet_id and m.artist_id=e.artist_id
     join public.artists a on a.id=m.artist_id
     where j.step=30 and j.status in ('pending','failed','leased')
       and not (a.is_active and m.active and m.slug='cover-up-guide' and m.nurture_enabled
         and j.asset_version=m.asset_version and e.marketing_enabled and e.converted_at is null and c.marketing_suppressed_at is null)) ineligible_pending`));
 verifyQueueState(row,prefix);
 await verifyManifest(prefix);
 console.log('Day30 aggregate queue jobs='+row.jobs+', duplicate=0, timing violations=0, orphan=0');
}
export function selectGmailRun(runs,e){
 const admitted=runs?.filter(r=>r.head_branch==='release/private-crm-rc1772-backend-auth-gmail-redeploy-day30'
   &&r.head_sha===e.GITHUB_SHA&&r.path==='.github/workflows/gmail-backend-production-redeploy.yml'
   &&r.event==='push'&&r.status==='completed'&&r.conclusion==='success'&&r.run_attempt===1
   &&r.actor?.login===e.GITHUB_REPOSITORY_OWNER&&r.triggering_actor?.login===e.GITHUB_REPOSITORY_OWNER);
 need(admitted?.length===1,'Exact successful Day30 Gmail redeploy proof missing or ambiguous');
 return admitted[0].id;
}
export function verifyGmailJob(jobs){
 const job=jobs.jobs?.filter(j=>j.name==='Redeploy Gmail backend at exact canonical SHA'&&j.conclusion==='success');
 need(jobs.total_count===1&&job?.length===1&&['Deploy only Gmail production Worker','Read back exact Gmail production state','Verify live Gmail HTTP boundary'].every(name=>job[0].steps?.filter(x=>x.name===name&&x.conclusion==='success').length===1),'Exact Gmail redeploy/readback evidence missing');
}
export const ASSETS=Object.freeze({"https://vishartattoo.com/assets/lead-magnets/cover-up-email-day30-alien-full-before.jpg":"50e61d9ef24ecb6cfbecbbe633f28d55ac0797d7dc9f5ffa10b9f208bb7a1960","https://vishartattoo.com/assets/lead-magnets/cover-up-email-day30-alien-full-healed.jpg":"b2d159b2ef1a4f85a9f8944f5569b47b13b4d9ee9cc0a41746c23eb4ae7b5066","https://vishartattoo.com/assets/lead-magnets/cover-up-email-day30-alien-upper-before.jpg":"becb371e87d8d43fa83a4a57a9f1891c17d605026f30e902d8b629dc0ae3bffc","https://vishartattoo.com/assets/lead-magnets/cover-up-email-day30-alien-upper-healed.jpg":"dcd1a4921c471c42f43702778564086b4bf540ebbcb3f7aa9cf3d74025098487","https://vishartattoo.com/assets/lead-magnets/cover-up-email-day30-alien-forearm-before.jpg":"8532da9a7a9b817eaf34f9d4ee4a60b89f7c15735e02f925336def32b1f7af97","https://vishartattoo.com/assets/lead-magnets/cover-up-email-day30-alien-forearm-healed.jpg":"725324865fc1676af4ff3de2f867b4b39bc51e7d49d6901cfdee4b2773c002f8"});
async function verifyPublicAssets(){
 const sequence=JSON.parse(readFileSync('workers/lib/lead-magnets/sequence.json','utf8'));
 const entry=sequence.schedule?.filter(s=>s.step===30);
 need(entry?.length===1&&entry[0].category==='marketing_opt_in_only'&&entry[0].subject==='Will my old tattoo show through again?','Day30 template missing');
 const sources=[...entry[0].html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
 need(JSON.stringify(sources)===JSON.stringify(Object.keys(ASSETS)),'Day30 exact image order drift');
 for(const [url,pin] of Object.entries(ASSETS)){
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  need(response.status===200&&response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='image/jpeg','Day30 public asset unavailable');
  const bytes=Buffer.from(await response.arrayBuffer());
  need(bytes.length>0&&bytes.length<1024*1024&&sha(bytes)===pin,'Day30 public image hash mismatch');
 }
 console.log('All six exact Day30 production JPEGs verified');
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
 need(v.annotations?.['workers/tag']===e.GITHUB_SHA,'Exact Day30-capable canonical Gmail Worker must be live first');
 const settings=await cf('/settings');
 for(const flag of ['GMAIL_OAUTH_ENABLED','GMAIL_READ_ENABLED','GMAIL_DRAIN_ENABLED','GMAIL_VLADIMIR_ENABLED','GMAIL_KRISTINA_ENABLED','LEAD_MAGNET_DELIVERY_ENABLED','LEAD_MAGNET_PUBLIC_ENABLED','LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED','LEAD_MAGNET_PDF_TRACKING_ENABLED'])
  need(settings.bindings?.filter(x=>x.name===flag&&x.type==='plain_text'&&x.text==='true').length===1,'Gmail production flag drift');
 console.log('Exact Day30-capable Gmail Worker live, existing flags preserved');
}
export function classifyLedger(row){return PREFIXES.findIndex(pin=>matches(row,pin));}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 485 + one DAY30 migrations verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered DAY30 dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected DAY30 dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact DAY30 owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'DAY30 dry-run production ledger drift');
   await verifyState(0);console.log('DAY30 exact prior manifest and empty D30 queue verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(0);await verifyLiveWorker(e);await verifyPublicAssets();
   console.log('DAY30 preflight exact ledger, fresh restored backup, live Gmail Worker');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Day30 outcome: '+(prefix===1?'committed':prefix===0?'absent':prefix>0?'partial_prefix_'+prefix:'inconsistent'));
   need(prefix>=0,'Unexpected Day30 ledger; no retry');await verifyState(prefix);
   need(prefix===1,'Day30 migration absent; no retry');
   console.log('Exact post-manifest and Day30 queue invariants verified');
   return;
 }
 throw Error('Invalid DAY30 gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
