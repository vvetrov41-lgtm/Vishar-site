// Exact owner-approved Photo canary protection. Read-only verification; only existing protected workflow performs migration.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import {LOGICAL_BACKUP,LOGICAL_LEDGER_QUERY,verifyMigratorPaths,management,VPS_BACKUP_SCRIPT_PATHS} from './private-image-apply-gate.mjs';
import {verifyBackup} from './private-checkin-release.mjs';
import {readinessSql} from './mcp-catalogue-delta.mjs';
const DIR='supabase/migrations';
export const FILES=Object.freeze(["20261228230000_mcp_image_preview_canary.sql"]);
export const SQL_SHA=Object.freeze(["3fb2239f91221d205948f8795d972b83543bc8f9d6192b55b08a95c5170619d5"]);
export const TREE="360f812b793c0a82150061925950c411efa857e4";
export const MANIFEST="b35c7e69a1f13cfe6e4ddf0b3ece45d83cbbd9fff692fa46a3039e7ce3a443f2";
export const PREFIXES=Object.freeze([{ledger_count:487,ledger_head:"20261228220000",ledger_sha256:"73e47c5c20c96cdb3465606806de80ac7b4bbd93c65d7b4d4bd3a86905d6aa0b"},{ledger_count:488,ledger_head:"20261228230000",ledger_sha256:"b9bca673d032781670f7a0e6685d6c12a46b7eb5e1c92dbb170bdaeedd83bcfa"}].map(Object.freeze));
export const PRIOR=PREFIXES[0], AFTER=PREFIXES[1];
export const REFS=Object.freeze({dryRun:"release/private-crm-rc1779-backend-auth-photo-canary-dry-run",apply:"release/private-crm-rc1779-backend-auth-photo-canary-apply"});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-photo-canary-release-dry-run.json';
const MANIFESTS=Object.freeze(["d14d15e2c13e88c9f84627f3fa0f077277c8fe4b17257c03a47482273fa873a1",MANIFEST]);
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-photo-canary-release.mjs','scripts/private-checkin-release.mjs',
 'scripts/private-image-apply-gate.mjs','scripts/inject-historical-migration.mjs','scripts/verify-today-db-release.mjs',WORKFLOW,
 'workers/lib/mcp-plugin-server.js','workers/lib/mcp-private-image-read.js','scripts/mcp-catalogue-delta.mjs',
 'scripts/private-photo-canary-operator.mjs','.github/workflows/private-photo-canary-operator.yml',
 ...Object.values(VPS_BACKUP_SCRIPT_PATHS)];
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{maxBuffer:16*1024*1024});
const version=f=>f.split('_',1)[0];
const hex40=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const query=text=>management('query',{method:'POST',body:JSON.stringify({query:text,read_only:true})});
const one=rows=>{need(Array.isArray(rows)&&rows.length===1,'Unexpected production metadata');return rows[0];};
const matches=(a,b)=>Object.keys(b).every(k=>a?.[k]===b[k]);
export const approvalText=source=>`APPLY PHOTO_CANARY ${FILES.map((f,i)=>version(f)+":"+SQL_SHA[i]).join(",")} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.PHOTO_CANARY_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner PHOTO_CANARY apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'PHOTO_CANARY migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'PHOTO_CANARY SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'PHOTO_CANARY manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===488&&new Set(versions).size===488&&PREFIXES.every((pin,i)=>versions[pin.ledger_count-1]===pin.ledger_head&&sha(versions.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"PHOTO_CANARY exact ledger source drift");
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
 need(local.length===488&&new Set(local).size===488&&rows.length===488&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<487?local[i]:""))&&PREFIXES.every(pin=>local[pin.ledger_count-1]===pin.ledger_head&&sha(local.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"Not exact 487 + one PHOTO_CANARY ledger");
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===FILES.length&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Photo canary batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact PHOTO_CANARY dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'PHOTO_CANARY dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','PHOTO_CANARY protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact PHOTO_CANARY migration ledger')==='success'&&step('Verify exact PHOTO_CANARY migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove PHOTO_CANARY dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(prefix){
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected production manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(sha(actual.join('\n')+'\n')===MANIFESTS[prefix],'Exact prefix function manifest changed; stop');
}
// Prior release actually succeeded with both dormant Worker versions; a mere
// earlier source approval is not a valid predecessor for this migration.
export function verifyArrivalReleaseEvidence(run,jobs,actor){
 need(String(run?.id)==='52498480845'&&run.head_sha==='ed2a142e064a794d9c9d653a821f0ca449d2e83e'
  &&run.head_branch==='release/private-crm-rc1769-arrival-workers-off'&&run.path==='.github/workflows/private-arrival-workers-off.yml'
  &&run.event==='push'&&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1
  &&run.actor?.login===actor&&run.triggering_actor?.login===actor,'Arrival OFF release evidence differs');
 const j=jobs.jobs?.filter(x=>x.id===162414026430&&x.name==='Exact predecessor-only Booking and Telegram OFF'&&x.conclusion==='success');
 need(jobs.total_count===1&&j?.length===1&&j[0].steps?.filter(x=>x.name==='Verify installed database and promote only existing OFF versions'&&x.conclusion==='success').length===1,'Arrival OFF release proof differs');
}
function verifyArrivalRelease(e){
 const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/52498480845`;
 verifyArrivalReleaseEvidence(readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
}
export function verifyPhotoCanaryState(row,prefix){
 const installed=prefix===1;
 need(row.arrival_dormant===true&&row.owner_members===0,'Arrival no longer dormant or API role inherits postgres');
 need(row.tables===(installed?3:0)&&row.functions===(installed?6:0)&&row.rls===row.tables&&row.table_owners===row.tables&&row.table_grants===0&&row.table_policies===0,'Photo canary table/function/ACL drift');
}
async function verifyState(prefix){
 const row=one(await query(`with tables as (
 select c.* from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='crm_private' and c.relkind='r' and c.relname in ('mcp_image_preview_canary_gate','mcp_image_preview_canary_permit','mcp_image_preview_canary_event')
 ), funcs as (
 select p.* from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where (n.nspname='crm_private' and p.proname='guard_image_preview_canary') or (n.nspname='public' and p.proname in ('gpt_consume_image_preview_permit','service_admit_image_preview_canary','service_read_image_preview_canary','service_stop_image_preview_canary','service_verify_image_preview_canary'))
 ) select
 (select count(*)::int from tables) tables,
 (select count(*)::int from tables where relrowsecurity) rls,
 (select count(*)::int from tables where relowner='postgres'::regrole) table_owners,
 (select count(*)::int from tables c where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
 or exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and (has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger') or has_any_column_privilege(r.oid,c.oid,'select,insert,update,references')))) table_grants,
 (select count(*)::int from pg_policy where polrelid in (select oid from tables)) table_policies,
 (select count(*)::int from funcs) functions,
 (select count(*)::int from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and pg_has_role(r.oid,'postgres','member')) owner_members,
 not exists(select 1 from crm_private.private_arrival_settings)
 and not exists(select 1 from crm_private.private_arrival_admissions)
 and not exists(select 1 from crm_private.private_arrival_capabilities)
 and not exists(select 1 from crm_private.private_arrival_capability_sessions) arrival_dormant`));
 verifyPhotoCanaryState(row,prefix);
 if(prefix===1)need(one(await query(readinessSql('photo-canary-dormant'))).available===true,'Photo gate not CLOSED, exact function/ACL/guard proof refused');
 await verifyManifest(prefix);
}
export function classifyLedger(row){return PREFIXES.findIndex(pin=>matches(row,pin));}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 487 + one PHOTO_CANARY migrations verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered PHOTO_CANARY dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected PHOTO_CANARY dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact PHOTO_CANARY owner dry run required');
   verifySource();verifyArrivalRelease(e);need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'PHOTO_CANARY dry-run production ledger drift');
   await verifyState(0);console.log('PHOTO_CANARY exact prior manifest and photo canary objects absent verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();verifyArrivalRelease(e);need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(0);
   console.log('PHOTO_CANARY preflight exact ledger, fresh restored backup, dormant photo canary scope');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Photo canary outcome: '+(prefix===1?'committed':prefix===0?'absent':prefix>0?'partial_prefix_'+prefix:'inconsistent'));
   need(prefix>=0,'Unexpected Photo canary ledger; no retry');await verifyState(prefix);
   need(prefix===1,'Photo canary migration absent; no retry');
   console.log('Exact post-manifest and dormant photo canary scope verified');
   return;
 }
 throw Error('Invalid PHOTO_CANARY gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
