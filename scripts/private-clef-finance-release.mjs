// Exact four-file protected reaction/Clef/finance schema release. No finance configuration, Worker,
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
export const FILES=Object.freeze(["20261227150000_reaction_exact_target.sql", "20261227160000_clef_reply_shadow.sql", "20261227170000_clef_reply_preactivation.sql", "20261228060000_finance_goal_rings.sql"]);
export const SQL_SHA=Object.freeze(["12984581ce742bb19a0a87b8ff3d1871cec558033f7ae39d8c375569ef3281fe", "583cd4f0211821a8e882028b6096b0a3aee43f9bc70affad3aaa5d490713d9b7", "18824fd045f8087fa81031a7046c4188a070321d242749d8131227a47040a340", "0e12b00658843a271cc449240118b431bac0825677514e844fb9ef19626ed3f4"]);
export const TREE="92ab227925e9b972d37ac28613853bef49c46816";
export const MANIFEST="deb1f8e2f7e71f812303093e84d58406191bcd3b64e333a7a65153cd9de30ae2";
export const PREFIXES=Object.freeze([{"ledger_count": 477, "ledger_head": "20261227140000", "ledger_sha256": "8f0c949cfc44331bbc9eea858abe1d11e6b9631cebd4e5aea173e30805dadda6"}, {"ledger_count": 478, "ledger_head": "20261227150000", "ledger_sha256": "0e64cb1fbb2fa0a6f3158cc536f113ecc5d9ce1fe297b687c024066e328fb5d9"}, {"ledger_count": 479, "ledger_head": "20261227160000", "ledger_sha256": "e5ae94a23b4dc57ab02c270baa8db2e64ec697e47748ae25084395e374c9f17c"}, {"ledger_count": 480, "ledger_head": "20261227170000", "ledger_sha256": "4062420ae65c035870872af345222b49622f7a6d82d652af425eb2a54039d3af"}, {"ledger_count": 481, "ledger_head": "20261228060000", "ledger_sha256": "239c086b9798e21949193fcacde558e9f6f725e3a951b716b3f4eec7c9e7bc2e"}].map(Object.freeze));
export const PRIOR=PREFIXES[0], AFTER=PREFIXES[4];
export const REFS=Object.freeze({dryRun:"release/private-crm-rc1756-backend-auth-clef-finance-dry-run",apply:"release/private-crm-rc1756-backend-auth-clef-finance-apply"});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-clef-finance-release-dry-run.json';
const MANIFESTS=Object.freeze(["5b855b1c22fc657b47a404f5b3cd6ae533b6a3693950c5299174bae78fbed544","9837f137a7bf0b3636f1cd4b07eaff03e84238a5827656d9ba16e9d11b475b97","750c8ed56f09f6e0413f9c244e0c72b03844f03e6a0396ed0498cf07f16c4833","a505f2052c38cdc4a103f3b6fd3d1863bfb926c41ce7809008c7c5f9434d2dfa",MANIFEST]);
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-clef-finance-release.mjs','scripts/private-checkin-release.mjs',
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
export const approvalText=source=>`APPLY CLEF_FINANCE ${FILES.map((f,i)=>version(f)+":"+SQL_SHA[i]).join(",")} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.CLEF_FINANCE_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner CLEF_FINANCE apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'CLEF_FINANCE migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'CLEF_FINANCE SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'CLEF_FINANCE manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===481&&new Set(versions).size===481&&PREFIXES.every((pin,i)=>versions[pin.ledger_count-1]===pin.ledger_head&&sha(versions.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"CLEF_FINANCE exact ledger source drift");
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
 need(local.length===481&&new Set(local).size===481&&rows.length===481&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<477?local[i]:""))&&PREFIXES.every(pin=>local[pin.ledger_count-1]===pin.ledger_head&&sha(local.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"Not exact 477 + four CLEF_FINANCE ledger");
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===FILES.length&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Clef/finance batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact CLEF_FINANCE dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'CLEF_FINANCE dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','CLEF_FINANCE protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact CLEF_FINANCE migration ledger')==='success'&&step('Verify exact CLEF_FINANCE migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove CLEF_FINANCE dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(prefix){
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected production manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(sha(actual.join('\n')+'\n')===MANIFESTS[prefix],'Exact prefix function manifest changed; stop');
}
export function verifyAdmissionState(row){
 need(row.rows===1&&row.writer_only===true&&row.objects===3&&row.rls===3&&row.api_grants===0&&row.nonowner_grants===0&&row.owner_objects===3,'AI writer-only admission or private ACL changed');
}
export function verifyScopeState(row,prefix){
 const tables=[0,2,4,5,9][prefix], sequences=prefix===4?1:0;
 need(row.tables===tables&&row.rls===tables&&row.sequences===sequences&&row.owner_objects===tables+sequences
 &&row.api_grants===0&&row.nonowner_grants===0&&row.owner_members===0&&row.unexpected_defaults===0,'CLEF_FINANCE schema or ACL differs; stop');
 if(prefix>=2)need(row.clef_admission_rows===1&&row.clef_off===true&&row.clef_evidence===0,'Clef shadow not dormant');
 if(prefix>=3)need(row.clef_pilot_off===true&&row.clef_budget===0&&row.provenance_columns===4&&row.provenance_triggers===2,'Clef preactivation differs');
 if(prefix===4)need(row.finance_empty===true,'Finance tables are not empty');
}
async function verifyState(prefix){
 const row=one(await query(`select
 (select count(*)::int from crm_private.conversation_reply_evidence_admission) rows,
 (select coalesce(bool_and(writer_since='2026-12-27 18:50:40.329514+00'::timestamptz and writer_admitted_at='2026-12-27 18:50:40.341925+00'::timestamptz and not consumer_enabled and not attention_enabled and not reminder_today_enabled),false) from crm_private.conversation_reply_evidence_admission) writer_only,
 count(*)::int objects,count(*) filter(where c.relrowsecurity)::int rls,
 count(*) filter(where c.relowner='postgres'::regrole)::int owner_objects,
 count(*) filter(where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner))::int nonowner_grants,
 count(*) filter(where exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger')))::int api_grants
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relkind='r' and c.relname in ('conversation_reply_evidence','conversation_reply_evidence_claim','conversation_reply_evidence_admission')`));
 verifyAdmissionState(row);
 const scope=one(await query(`select count(*) filter(where c.relkind='r')::int tables,count(*) filter(where c.relkind='r' and c.relrowsecurity)::int rls,
 count(*) filter(where c.relkind='S')::int sequences,count(*) filter(where c.relowner='postgres'::regrole)::int owner_objects,
 count(*) filter(where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault(case when c.relkind='S' then 's'::"char" else 'r'::"char" end,c.relowner))) a where a.grantee<>c.relowner))::int nonowner_grants,
 count(*) filter(where exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and
 (case when c.relkind='S' then has_sequence_privilege(r.oid,c.oid,'usage,select,update') else has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger') end)))::int api_grants,
 (select count(*)::int from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a left join pg_roles r on r.oid=a.grantee
 where d.defaclrole='postgres'::regrole and a.grantee<>d.defaclrole
 and ((d.defaclobjtype='f' and d.defaclnamespace in (0,'public'::regnamespace,'crm_private'::regnamespace))
 or (d.defaclobjtype in ('r','S') and d.defaclnamespace in (0,'crm_private'::regnamespace)))
 and coalesce(r.rolname,'PUBLIC') not in ('PUBLIC','anon','authenticated','service_role')) unexpected_defaults,
 (select count(*)::int from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and pg_has_role(r.oid,'postgres','member')) owner_members
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relname in
 ('communication_reaction_targets','communication_message_accounts','clef_reply_shadow_admission','clef_reply_shadow_evidence','clef_reply_shadow_budget_ledger','finance_goal_groups','finance_goal_targets','finance_goal_access','rent_reserve_events','rent_reserve_events_id_seq')`));
 if(prefix>=2)Object.assign(scope,one(await query(`select (select count(*)::int from crm_private.clef_reply_shadow_admission) clef_admission_rows,
 (select coalesce(bool_and(daily_call_limit=0 and admitted_at is null),false) from crm_private.clef_reply_shadow_admission) clef_off,
 (select count(*)::int from crm_private.clef_reply_shadow_evidence) clef_evidence`)));
 if(prefix>=3)Object.assign(scope,one(await query(`select (select coalesce(bool_and(daily_neuron_limit=0 and monthly_call_limit=0 and monthly_neuron_limit=0 and budget_identity is null and expires_at is null),false) from crm_private.clef_reply_shadow_admission) clef_pilot_off,
 (select count(*)::int from crm_private.clef_reply_shadow_budget_ledger) clef_budget,
 (select count(*)::int from pg_attribute where attrelid='crm_private.communication_message_accounts'::regclass and not attisdropped and ((attname in ('client_id','artist_id','conversation_id') and atttypid='uuid'::regtype) or (attname='channel' and atttypid='text'::regtype))) provenance_columns,
 (select count(*)::int from pg_trigger where tgrelid='crm_private.communication_message_accounts'::regclass and not tgisinternal and tgenabled='O' and tgname in ('stamp_communication_message_client','keep_communication_message_account')) provenance_triggers`)));
 if(prefix===4)Object.assign(scope,one(await query(`select not exists(select 1 from crm_private.finance_goal_groups) and not exists(select 1 from crm_private.finance_goal_targets) and not exists(select 1 from crm_private.finance_goal_access) and not exists(select 1 from crm_private.rent_reserve_events) finance_empty`)));
 verifyScopeState(scope,prefix);
 await verifyManifest(prefix);
}
export function classifyLedger(row){return PREFIXES.findIndex(pin=>matches(row,pin));}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 477 + four CLEF_FINANCE migrations verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered CLEF_FINANCE dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected CLEF_FINANCE dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact CLEF_FINANCE owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'CLEF_FINANCE dry-run production ledger drift');
   await verifyState(0);console.log('CLEF_FINANCE exact prior manifest and schema absence verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(0);
   console.log('CLEF_FINANCE preflight exact ledger, fresh restored backup, AI writer only, consumers OFF');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Clef/finance outcome: '+(prefix===4?'committed':prefix===0?'absent':prefix>0?'partial_prefix_'+prefix:'inconsistent'));
   need(prefix>=0,'Unexpected Clef/finance ledger; no retry');await verifyState(prefix);
   need(prefix===4,'Batch partial or absent; no retry or Worker/consumer activation');
   console.log('Exact post-manifest, scope ACL, AI writer-only preserved; Clef OFF; finance empty');
   return;
 }
 throw Error('Invalid CLEF_FINANCE gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
