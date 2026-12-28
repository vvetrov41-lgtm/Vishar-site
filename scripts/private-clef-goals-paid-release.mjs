// Exact three-migration protected release: dormant Clef residual pilot, shared goals schema default off, paid-state function correction. No provider, historical receipt, actual access admission or payment mutation. Read-only checks; existing workflow applies.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import {LOGICAL_BACKUP,LOGICAL_LEDGER_QUERY,verifyMigratorPaths,management,VPS_BACKUP_SCRIPT_PATHS} from './private-image-apply-gate.mjs';
import {verifyBackup} from './private-checkin-release.mjs';
const DIR='supabase/migrations';
export const FILES=Object.freeze(["20261228120000_clef_reply_bounded_pilot.sql","20261228140000_shared_finance_goals.sql","20261228180000_session_paid_direct_receipts.sql"]);
export const SQL_SHA=Object.freeze(["d8186d7db67e1ec761fb15ce2f9e7cd0dcc43467841bb35d9f87602d913460ee","30f010cfe518dd748a401b6323ba34cca6a01a626be60f8344faae0c79c8e46e","25e49e369311a192723437dcacb118e6d7c3a75e642fd8de81ef11d1dc8c6b54"]);
export const TREE="97e80256734447648740d8b36b3d7e948ec7f464";
export const MANIFEST="b775f511f2c4a6cb73d8b6f490db1af1406ce5abdf049e3569aba35fcae2282f";
export const PREFIXES=Object.freeze([{ledger_count:482,ledger_head:"20261228100000",ledger_sha256:"f44aab4ae5475970be281674b6a5f060c27c25271b6dc8c3ae9f1ef0179842b7"},{ledger_count:483,ledger_head:"20261228120000",ledger_sha256:"0d51925bfa81d146eaa1df32651c78eac73d0d4ae430ea5700e42bae31895f9a"},{ledger_count:484,ledger_head:"20261228140000",ledger_sha256:"872dad8f43243070fe9bcaaefcced8a16cd7a2e8bd9a393fada196884f56bc5c"},{ledger_count:485,ledger_head:"20261228180000",ledger_sha256:"8225a60c7692b243d8b2ffc42dc009f41ef48ea05ef86fe89db22f16fe25c30a"}].map(Object.freeze));
export const PRIOR=PREFIXES[0], AFTER=PREFIXES[3];
export const REFS=Object.freeze({dryRun:"release/private-crm-rc1770-backend-auth-clef-goals-paid-dry-run",apply:"release/private-crm-rc1770-backend-auth-clef-goals-paid-apply"});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-clef-goals-paid-release-dry-run.json';
const MANIFESTS=Object.freeze(["98b0809e022f40a937ea719dec5dfc4478578e0841f9c5d4f59c4a6721a1f2b6","8a2319f065c565c266a881379cb1727270eb7244b2f88bb771927d4a362ffe62","b40156e5b32deee76ad12a05379c23ca110af4fdf9757c206f37ea893ed965f8",MANIFEST]);
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-clef-goals-paid-release.mjs','scripts/private-checkin-release.mjs',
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
export const approvalText=source=>`APPLY CLEF_GOALS_PAID ${FILES.map((f,i)=>version(f)+":"+SQL_SHA[i]).join(",")} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.CLEF_GOALS_PAID_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner CLEF_GOALS_PAID apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'CLEF_GOALS_PAID migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'CLEF_GOALS_PAID SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'CLEF_GOALS_PAID manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===485&&new Set(versions).size===485&&PREFIXES.every((pin,i)=>versions[pin.ledger_count-1]===pin.ledger_head&&sha(versions.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"CLEF_GOALS_PAID exact ledger source drift");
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
 need(local.length===485&&new Set(local).size===485&&rows.length===485&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<482?local[i]:""))&&PREFIXES.every(pin=>local[pin.ledger_count-1]===pin.ledger_head&&sha(local.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"Not exact 482 + three CLEF_GOALS_PAID ledger");
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===FILES.length&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Clef/goals/paid batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact CLEF_GOALS_PAID dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'CLEF_GOALS_PAID dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','CLEF_GOALS_PAID protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact CLEF_GOALS_PAID migration ledger')==='success'&&step('Verify exact CLEF_GOALS_PAID migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove CLEF_GOALS_PAID dry-run only');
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
 need(row.clef_rows===1&&row.clef_off===true&&row.clef_evidence===0&&row.clef_budget===0,
      'Existing Clef shadow no longer dormant; stop');
 need(row.legacy_tables===9&&row.legacy_rls===9&&row.legacy_sequences===1&&row.legacy_owner_objects===10
      &&row.legacy_nonowner_grants===0&&row.legacy_api_grants===0,
      'Existing reaction, Clef/provenance and finance private scope ACL differs; stop');
 need(row.finance_access_tables===1&&row.finance_rls===1&&row.finance_owner===1&&row.finance_grants===0
      &&row.unexpected_defaults===0&&row.owner_members===0,'Finance private ACL or default grants differ; stop');
 need(row.residual_tables===(prefix>=1?1:0)&&row.residual_rls===row.residual_tables&&row.residual_owner===row.residual_tables&&row.residual_grants===0,'Residual pilot private ACL differs; stop');
 if(prefix>=1)need(row.residual_rows===1&&row.residual_off===true&&row.residual_triggers===2,'Residual Clef pilot is not dormant');
 need(row.shared_columns===(prefix>=2?2:0),'Shared goals migration prefix differs; stop');
 if(prefix>=2)need(row.shared_enabled===0&&row.shared_rpc_roles===true,'Shared goals access not default OFF or ACL drift');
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
 const scope=one(await query(`select
 (select count(*)::int from crm_private.clef_reply_shadow_admission) clef_rows,
 (select coalesce(bool_and(daily_call_limit=0 and daily_neuron_limit=0 and monthly_call_limit=0 and monthly_neuron_limit=0 and admitted_at is null and budget_identity is null and expires_at is null),false) from crm_private.clef_reply_shadow_admission) clef_off,
 (select count(*)::int from crm_private.clef_reply_shadow_evidence) clef_evidence,
 (select count(*)::int from crm_private.clef_reply_shadow_budget_ledger) clef_budget,
 count(*) filter(where c.relname='finance_goal_access')::int finance_access_tables,
 count(*) filter(where c.relname='finance_goal_access' and c.relrowsecurity)::int finance_rls,
 count(*) filter(where c.relname='finance_goal_access' and c.relowner='postgres'::regrole)::int finance_owner,
 count(*) filter(where c.relname='finance_goal_access' and (exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
   or exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger'))))::int finance_grants,
 count(*) filter(where c.relname='clef_reply_shadow_residual_admission')::int residual_tables,
 count(*) filter(where c.relname='clef_reply_shadow_residual_admission' and c.relrowsecurity)::int residual_rls,
 count(*) filter(where c.relname='clef_reply_shadow_residual_admission' and c.relowner='postgres'::regrole)::int residual_owner,
 count(*) filter(where c.relname='clef_reply_shadow_residual_admission' and (exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
   or exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger'))))::int residual_grants,
 (select count(*)::int from pg_attribute where attrelid='crm_private.finance_goal_access'::regclass and not attisdropped and ((attname='shared_goals' and atttypid='boolean'::regtype) or (attname='admission' and atttypid='uuid'::regtype))) shared_columns,
 (select count(*)::int from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a left join pg_roles r on r.oid=a.grantee
 where d.defaclrole='postgres'::regrole and a.grantee<>d.defaclrole
 and ((d.defaclobjtype='f' and d.defaclnamespace in (0,'public'::regnamespace,'crm_private'::regnamespace))
 or (d.defaclobjtype in ('r','S') and d.defaclnamespace in (0,'crm_private'::regnamespace)))
 and coalesce(r.rolname,'PUBLIC') not in ('PUBLIC','anon','authenticated','service_role')) unexpected_defaults,
 (select count(*)::int from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and pg_has_role(r.oid,'postgres','member')) owner_members
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relkind='r' and c.relname in ('finance_goal_access','clef_reply_shadow_residual_admission')`));
 // Use the exact already released private scope, including immutable source
 // provenance and the non-cascading Clef budget. Finance may now be configured;
 // verify its access boundary, not its row contents or emptiness.
 Object.assign(scope,one(await query(`select
 count(*) filter(where c.relkind='r')::int legacy_tables,
 count(*) filter(where c.relkind='r' and c.relrowsecurity)::int legacy_rls,
 count(*) filter(where c.relkind='S')::int legacy_sequences,
 count(*) filter(where c.relowner='postgres'::regrole)::int legacy_owner_objects,
 count(*) filter(where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault(case when c.relkind='S' then 's'::"char" else 'r'::"char" end,c.relowner))) a where a.grantee<>c.relowner))::int legacy_nonowner_grants,
 count(*) filter(where exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and
   (case when c.relkind='S' then has_sequence_privilege(r.oid,c.oid,'usage,select,update') else has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger') end)))::int legacy_api_grants
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relname in
 ('communication_reaction_targets','communication_message_accounts','clef_reply_shadow_admission','clef_reply_shadow_evidence','clef_reply_shadow_budget_ledger','finance_goal_groups','finance_goal_targets','finance_goal_access','rent_reserve_events','rent_reserve_events_id_seq')`)));
 if(prefix>=1)Object.assign(scope,one(await query(`select (select count(*)::int from crm_private.clef_reply_shadow_residual_admission) residual_rows,
 (select coalesce(bool_and(not enabled and first_enabled_at is null and expires_at is null and artist_id is null and integration_key is null and channel is null),false) from crm_private.clef_reply_shadow_residual_admission) residual_off,
 (select count(*)::int from pg_trigger where tgrelid='crm_private.clef_reply_shadow_residual_admission'::regclass and not tgisinternal and tgenabled='O' and tgname in ('stamp_clef_reply_shadow_residual_admission','keep_clef_reply_shadow_residual_admission')) residual_triggers`)));
 if(prefix>=2)Object.assign(scope,one(await query(`select (select count(*)::int from crm_private.finance_goal_access where shared_goals) shared_enabled,
 has_function_privilege('authenticated','public.get_shared_finance_goals(date)','execute') and not has_function_privilege('anon','public.get_shared_finance_goals(date)','execute') and not has_function_privilege('service_role','public.get_shared_finance_goals(date)','execute') shared_rpc_roles`)));
 verifyScopeState(scope,prefix);
 await verifyManifest(prefix);
}
export function classifyLedger(row){return PREFIXES.findIndex(pin=>matches(row,pin));}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 482 + three CLEF_GOALS_PAID migrations verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered CLEF_GOALS_PAID dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected CLEF_GOALS_PAID dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact CLEF_GOALS_PAID owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'CLEF_GOALS_PAID dry-run production ledger drift');
   await verifyState(0);console.log('CLEF_GOALS_PAID exact prior manifest and schema absence verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(0);
   console.log('CLEF_GOALS_PAID preflight exact ledger, fresh restored backup, AI writer only, consumers OFF, no shared goals admission');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Clef/goals/paid outcome: '+(prefix===3?'committed':prefix===0?'absent':prefix>0?'partial_prefix_'+prefix:'inconsistent'));
   need(prefix>=0,'Unexpected Clef/goals/paid ledger; no retry');await verifyState(prefix);
   need(prefix===3,'Batch partial or absent; no retry or activation');
   console.log('Exact post-manifest, scope ACL, AI writer-only preserved; Clef and shared goals OFF; no historical payment mutation');
   return;
 }
 throw Error('Invalid CLEF_GOALS_PAID gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
