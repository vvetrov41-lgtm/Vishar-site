// Exact one-file protected T07 schema release. No registry seed, Worker,
// activation, provider, scheduler or client data. All queries read-only;
// the existing protected workflow alone executes the approved db push.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import {LOGICAL_BACKUP,LOGICAL_LEDGER_QUERY,verifyMigratorPaths,management,VPS_BACKUP_SCRIPT_PATHS} from './private-image-apply-gate.mjs';
import {verifyBackup} from './private-checkin-release.mjs';
const DIR='supabase/migrations';
export const FILE='20261227120000_today_reminder_reply_admission.sql';
export const SQL_SHA='95b03edb669e377cbad5b18ab59e26ad282c6fd6e4153c08486ba30e1d906f1c';
export const TREE='8fc067fa62ccde5695669ca47374dfef47e0a2c7';
export const MANIFEST='496dfeaaa68318ae2e755240e5400f60fc8840a0a65182a792e6a1f346941f36';
export const PRIOR=Object.freeze({ledger_count:474,ledger_head:'20261227113000',ledger_sha256:'8b52bcbb5e3c69154e039210923607e7059163423fdb6e75c3d7a1cb48f21bec'});
export const AFTER=Object.freeze({ledger_count:475,ledger_head:'20261227120000',ledger_sha256:'b2912b9b37d590f471a5bc02b0d57b1e4518a1a2303832a3a16117347c073cbc'});
export const REFS=Object.freeze({dryRun:'release/private-crm-rc1639-backend-auth-t07-dry-run',apply:'release/private-crm-rc1639-backend-auth-t07-apply'});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-t07-release-dry-run.json';
const PRIOR_SOURCE='ded6dbc4b214df9b279033e9139b1cfd82774d69';
const PRIOR_MANIFEST='632d2cfa072ddbea57a63cbe1183fb87dafc4c304f0b9dc66cdfea5d76ea8147';
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-t07-release.mjs','scripts/private-checkin-release.mjs',
 'scripts/private-image-apply-gate.mjs','scripts/inject-historical-migration.mjs','scripts/verify-today-db-release.mjs',WORKFLOW,
 ...Object.values(VPS_BACKUP_SCRIPT_PATHS)];
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{maxBuffer:16*1024*1024});
const version=f=>f.split('_',1)[0];
const hex40=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const query=text=>management('query',{method:'POST',body:JSON.stringify({query:text,read_only:true})});
const one=rows=>{need(Array.isArray(rows)&&rows.length===1,'Unexpected production metadata');return rows[0];};
const matches=(a,b)=>Object.keys(b).every(k=>a?.[k]===b[k]);
export const approvalText=source=>`APPLY T07 20261227120000 ONLY sha256=${SQL_SHA} source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.T07_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner T07 apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'T07 migration tree drift');
 need(sha(git('show','HEAD:'+DIR+'/'+FILE))===SQL_SHA,'T07 SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'T07 manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===475&&new Set(versions).size===475&&versions.at(-1)===AFTER.ledger_head
 &&sha(versions.join(','))===AFTER.ledger_sha256&&sha(versions.slice(0,-1).join(','))===PRIOR.ledger_sha256,'T07 exact ledger source drift');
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
 need(local.length===475&&new Set(local).size===475&&rows.length===475&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<474?local[i]:''))
 &&local.at(-1)===AFTER.ledger_head&&local.at(-2)===PRIOR.ledger_head&&sha(local.slice(0,-1).join(','))===PRIOR.ledger_sha256
 &&sha(local.join(','))===AFTER.ledger_sha256,'Not exact 474 + one T07 ledger');
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===1&&seen[0]===FILE,'Preview is not exactly one T07 migration');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact T07 dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'T07 dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 need(j.length===1&&j[0].conclusion==='success','T07 protected dry-run job missing');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact T07 migration ledger')==='success'&&step('Verify exact T07 migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove T07 dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(after){
 const bytes=git('show',(after?'HEAD':PRIOR_SOURCE)+':supabase/function-manifest.tsv');
 need(sha(bytes)===(after?MANIFEST:PRIOR_MANIFEST),'Pinned manifest changed');
 const expected=bytes.toString().trimEnd().split('\n');
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected function manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(actual.length===expected.length&&actual.every((v,i)=>v===expected[i]),'Function manifest drift; stop');
}
export function verifyAdmissionState(row,after){
 need(row.rows===1&&row.dormant===true&&row.evidence===0&&row.claims===0,'AI admission is not dormant');
 need(row.objects===3&&row.rls===3&&row.api_grants===0&&row.nonowner_grants===0&&row.owner_objects===3,'AI private ACL/RLS differs');
 need(row.columns===(after?2:0)&&row.stamp_trigger===(after?1:0),'Unexpected T07 admission structure');
}
async function verifyState(after){
 const row=one(await query(`select
 (select count(*)::int from crm_private.conversation_reply_evidence_admission) rows,
 (select coalesce(bool_and(writer_since is null and not consumer_enabled and not attention_enabled${after?' and not reminder_today_enabled and writer_admitted_at is null':''}),false) from crm_private.conversation_reply_evidence_admission) dormant,
 (select count(*)::int from crm_private.conversation_reply_evidence) evidence,
 (select count(*)::int from crm_private.conversation_reply_evidence_claim) claims,
 count(*)::int objects,count(*) filter(where c.relrowsecurity)::int rls,
 count(*) filter(where c.relowner=(select oid from pg_roles where rolname='postgres'))::int owner_objects,
 count(*) filter(where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner))::int nonowner_grants,
 count(*) filter(where exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger')))::int api_grants,
 (select count(*)::int from pg_attribute where attrelid='crm_private.conversation_reply_evidence_admission'::regclass and not attisdropped and attname in ('writer_admitted_at','reminder_today_enabled')) columns,
 (select count(*)::int from pg_trigger where tgrelid='crm_private.conversation_reply_evidence_admission'::regclass and not tgisinternal and tgname='stamp_reply_writer_admission' and tgenabled='O') stamp_trigger
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relkind='r' and c.relname in ('conversation_reply_evidence','conversation_reply_evidence_claim','conversation_reply_evidence_admission')`));
 verifyAdmissionState(row,after);
 await verifyManifest(after);
}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 474 + one T07 migration verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact one T07 dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected T07 dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact T07 owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'T07 dry-run production ledger drift');
   await verifyState(false);console.log('T07 exact prior manifest and schema absence verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(false);
   console.log('T07 preflight exact ledger, fresh restored backup, AI fully OFF');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const row=one(await query(LOGICAL_LEDGER_QUERY));const after=matches(row,AFTER);
   const absent=matches(row,PRIOR);
   console.log('T07 outcome: '+(after?'committed':absent?'absent':'inconsistent'));
   need(after||absent,'Unexpected T07 ledger; no retry');await verifyState(after);need(after,'T07 apply not confirmed; no retry or activation');
   console.log('T07 exact post-manifest, AI fully OFF/RLS/ACL verified');return;
 }
 throw Error('Invalid T07 gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
