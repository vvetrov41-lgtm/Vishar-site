// Exact two-file protected Calendar/T09 schema release. No registry seed, Worker,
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
export const FILES=Object.freeze(['20261227130000_calendar_oauth_reconnect_recovery.sql','20261227140000_conversation_dialogue_reply_parity.sql']);
export const SQL_SHA=Object.freeze(['d1fd367929a81f5b476a066064e30df33ce425ab0698ae388349f2c5dfd6f544','63653e546a5e9a531b1ab632d4ee04c4be9bf32f8dd7694fcff40dc7b7e9abd4']);
export const TREE='8a412020bcb898c614c12df4fbf62fe83c4ec62c';
export const MANIFEST='5b855b1c22fc657b47a404f5b3cd6ae533b6a3693950c5299174bae78fbed544';
export const PRIOR=Object.freeze({ledger_count:475,ledger_head:'20261227120000',ledger_sha256:'b2912b9b37d590f471a5bc02b0d57b1e4518a1a2303832a3a16117347c073cbc'});
export const MID=Object.freeze({ledger_count:476,ledger_head:'20261227130000',ledger_sha256:'437867587fa72dfc84ce2592b7bc6ac8c966f75a53913df2f7e5ccefc5958103'});
export const AFTER=Object.freeze({ledger_count:477,ledger_head:'20261227140000',ledger_sha256:'8f0c949cfc44331bbc9eea858abe1d11e6b9631cebd4e5aea173e30805dadda6'});
export const REFS=Object.freeze({dryRun:'release/private-crm-rc1668-backend-auth-calendar-t09-dry-run',apply:'release/private-crm-rc1668-backend-auth-calendar-t09-apply'});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-calendar-t09-release-dry-run.json';
const PRIOR_SOURCE='28409c6308b16af348d620ef0d5db9c300c05bc7';
const PRIOR_MANIFEST='496dfeaaa68318ae2e755240e5400f60fc8840a0a65182a792e6a1f346941f36';
const MID_SOURCE='56c5fa925e48017d75c0b25ef4b4a96dbdd6175d';
const MID_MANIFEST='170a9e2d63f22588af5e49abc230ec3a73b3bb30565ff0114c2adf82faf75a2b';
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-calendar-t09-release.mjs','scripts/private-checkin-release.mjs',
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
export const approvalText=source=>`APPLY CALENDAR_T09 20261227130000:${SQL_SHA[0]},20261227140000:${SQL_SHA[1]} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.CALENDAR_T09_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner CALENDAR_T09 apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'CALENDAR_T09 migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'CALENDAR_T09 SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'CALENDAR_T09 manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===477&&new Set(versions).size===477&&versions.at(-1)===AFTER.ledger_head&&versions.at(-2)===MID.ledger_head
 &&sha(versions.join(','))===AFTER.ledger_sha256&&sha(versions.slice(0,-1).join(','))===MID.ledger_sha256&&sha(versions.slice(0,-2).join(','))===PRIOR.ledger_sha256,'CALENDAR_T09 exact ledger source drift');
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
 need(local.length===477&&new Set(local).size===477&&rows.length===477&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<475?local[i]:''))
 &&local.at(-1)===AFTER.ledger_head&&local.at(-2)===MID.ledger_head&&local.at(-3)===PRIOR.ledger_head&&sha(local.slice(0,-2).join(','))===PRIOR.ledger_sha256&&sha(local.slice(0,-1).join(','))===MID.ledger_sha256
 &&sha(local.join(','))===AFTER.ledger_sha256,'Not exact 475 + two CALENDAR_T09 ledger');
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===2&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Calendar/T09 batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact CALENDAR_T09 dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'CALENDAR_T09 dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','CALENDAR_T09 protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact CALENDAR_T09 migration ledger')==='success'&&step('Verify exact CALENDAR_T09 migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove CALENDAR_T09 dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(prefix){
 const source=[PRIOR_SOURCE,MID_SOURCE,'HEAD'][prefix], expectedSha=[PRIOR_MANIFEST,MID_MANIFEST,MANIFEST][prefix];
 const bytes=git('show',source+':supabase/function-manifest.tsv');
 need(sha(bytes)===expectedSha,'Pinned prefix manifest changed');
 const expected=bytes.toString().trimEnd().split('\n');
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected production manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(actual.length===expected.length&&actual.every((v,i)=>v===expected[i]),'Function manifest drift; stop');
}
export function verifyAdmissionState(row){
 need(row.rows===1&&row.writer_only===true&&row.objects===3&&row.rls===3&&row.api_grants===0&&row.nonowner_grants===0&&row.owner_objects===3,'AI writer-only admission or private ACL changed');
}
export function verifyCalendarState(row,prefix){
 const present=prefix>0;
 need(row.tables===(present?3:0)&&row.rls===(present?3:0)&&row.view_count===(present?1:0)
 &&row.owner_objects===(present?4:0)&&row.api_grants===0&&row.nonowner_grants===0&&row.column_count===(present?1:0)
 &&row.triggers===(present?2:0)&&row.owner_members===0&&row.unexpected_defaults===0,'Calendar schema, default ACL or owner membership differs; stop');
 if(present)need(row.receipts===0&&row.proofs===0&&row.bound_jobs===0,'Calendar recovery activity unexpected before Worker release');
}
async function verifyState(prefix){
 const row=one(await query(`select
 (select count(*)::int from crm_private.conversation_reply_evidence_admission) rows,
 (select coalesce(bool_and(writer_since='2026-12-27 18:50:40.329514+00'::timestamptz and writer_admitted_at='2026-12-27 18:50:40.341925+00'::timestamptz and not consumer_enabled and not attention_enabled and not reminder_today_enabled),false) from crm_private.conversation_reply_evidence_admission) writer_only,
 count(*)::int objects,count(*) filter(where c.relrowsecurity)::int rls,
 count(*) filter(where c.relowner=(select oid from pg_roles where rolname='postgres'))::int owner_objects,
 count(*) filter(where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner))::int nonowner_grants,
 count(*) filter(where exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger')))::int api_grants
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relkind='r' and c.relname in ('conversation_reply_evidence','conversation_reply_evidence_claim','conversation_reply_evidence_admission')`));
 verifyAdmissionState(row);
 const calendar=one(await query(`select count(*) filter(where c.relkind='r')::int tables,count(*) filter(where c.relkind='r' and c.relrowsecurity)::int rls,
 count(*) filter(where c.relkind='v')::int view_count,
 count(*) filter(where c.relowner=(select oid from pg_roles where rolname='postgres'))::int owner_objects,
 count(*) filter(where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner))::int nonowner_grants,
 count(*) filter(where exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger')))::int api_grants,
 (select count(*)::int from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a left join pg_roles r on r.oid=a.grantee
 where d.defaclrole='postgres'::regrole and a.grantee<>d.defaclrole
 and ((d.defaclobjtype='f' and d.defaclnamespace in (0,'public'::regnamespace,'crm_private'::regnamespace))
 or (d.defaclobjtype='r' and d.defaclnamespace in (0,'crm_private'::regnamespace)))
 and coalesce(r.rolname,'PUBLIC') not in ('PUBLIC','anon','authenticated','service_role')) unexpected_defaults,
 (select count(*)::int from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and pg_has_role(r.oid,'postgres','member')) owner_members,
 (select count(*)::int from pg_attribute where attrelid='public.integration_outbox'::regclass and not attisdropped and attname='calendar_recovery_receipt_id' and atttypid='uuid'::regtype and not attnotnull) column_count,
 (select count(*)::int from pg_trigger t join pg_class x on x.oid=t.tgrelid join pg_namespace y on y.oid=x.relnamespace where not t.tgisinternal and t.tgenabled='O' and ((y.nspname='crm_private' and x.relname='calendar_attempt_receipts' and t.tgname='calendar_attempt_receipts_immutable') or (y.nspname='public' and x.relname='integration_outbox' and t.tgname='integration_outbox_calendar_oauth_dead_proof'))) triggers
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relname in ('calendar_attempt_receipts','calendar_oauth_dead_proofs','calendar_oauth_recovery_sweeps','calendar_oauth_recoverable')`));
 if(prefix>0)Object.assign(calendar,one(await query(`select (select count(*)::int from crm_private.calendar_attempt_receipts) receipts,(select count(*)::int from crm_private.calendar_oauth_dead_proofs) proofs,(select count(*)::int from public.integration_outbox where calendar_recovery_receipt_id is not null) bound_jobs`)));
 verifyCalendarState(calendar,prefix);
 await verifyManifest(prefix);
}
export function classifyLedger(row){return [PRIOR,MID,AFTER].findIndex(pin=>matches(row,pin));}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 475 + two CALENDAR_T09 migration verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered CALENDAR_T09 dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected CALENDAR_T09 dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact CALENDAR_T09 owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'CALENDAR_T09 dry-run production ledger drift');
   await verifyState(0);console.log('CALENDAR_T09 exact prior manifest and schema absence verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(0);
   console.log('CALENDAR_T09 preflight exact ledger, fresh restored backup, AI writer only, consumers OFF');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Calendar/T09 outcome: '+(prefix===2?'committed':prefix===0?'absent':prefix===1?'partial_calendar_only':'inconsistent'));
   need(prefix>=0,'Unexpected Calendar/T09 ledger; no retry');await verifyState(prefix);
   need(prefix===2,'Batch partial or absent; no retry or Worker/consumer activation');
   console.log('Exact post-manifest, calendar ACL, AI writer-only preserved');
   return;
 }
 throw Error('Invalid CALENDAR_T09 gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
