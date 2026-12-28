// Exact owner-approved Arrival protection. Read-only verification; only existing protected workflow performs migration.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import {LOGICAL_BACKUP,LOGICAL_LEDGER_QUERY,verifyMigratorPaths,management,VPS_BACKUP_SCRIPT_PATHS} from './private-image-apply-gate.mjs';
import {verifyBackup} from './private-checkin-release.mjs';
const DIR='supabase/migrations';
export const FILES=Object.freeze(["20261228220000_private_arrival_guides.sql"]);
export const SQL_SHA=Object.freeze(["73c31313666c6198ea081e3d608b96a8d49e53c041b047beed029effd10ceafe"]);
export const TREE="2a6619393bd49c23412c4a5900cf87849e0aa19a";
export const MANIFEST="d14d15e2c13e88c9f84627f3fa0f077277c8fe4b17257c03a47482273fa873a1";
export const PREFIXES=Object.freeze([{ledger_count:486,ledger_head:"20261228210000",ledger_sha256:"5b8b7b167cfcb853a2db7dfe09d0a0b63e1eb14a9dd3fd545055310845d3d120"},{ledger_count:487,ledger_head:"20261228220000",ledger_sha256:"73e47c5c20c96cdb3465606806de80ac7b4bbd93c65d7b4d4bd3a86905d6aa0b"}].map(Object.freeze));
export const PRIOR=PREFIXES[0], AFTER=PREFIXES[1];
export const REFS=Object.freeze({dryRun:"release/private-crm-rc1769-backend-auth-arrival-dry-run",apply:"release/private-crm-rc1769-backend-auth-arrival-apply"});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-arrival-release-dry-run.json';
const MANIFESTS=Object.freeze(["fbc58c9d62171b5ee7d7855b7f46a5daddab56038796a285f15a5e14538bfeb8",MANIFEST]);
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-arrival-release.mjs','scripts/private-checkin-release.mjs',
 'scripts/private-image-apply-gate.mjs','scripts/inject-historical-migration.mjs','scripts/verify-today-db-release.mjs',WORKFLOW,
 'workers/routes/private-arrival-guide.js','workers/booking-host-production.js','workers/telegram-drain-worker.js','wrangler.telegram-drain.production.toml',
 ...Object.values(VPS_BACKUP_SCRIPT_PATHS)];
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{maxBuffer:16*1024*1024});
const version=f=>f.split('_',1)[0];
const hex40=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const query=text=>management('query',{method:'POST',body:JSON.stringify({query:text,read_only:true})});
const one=rows=>{need(Array.isArray(rows)&&rows.length===1,'Unexpected production metadata');return rows[0];};
const matches=(a,b)=>Object.keys(b).every(k=>a?.[k]===b[k]);
export const approvalText=source=>`APPLY ARRIVAL ${FILES.map((f,i)=>version(f)+":"+SQL_SHA[i]).join(",")} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.ARRIVAL_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner ARRIVAL apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'ARRIVAL migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'ARRIVAL SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'ARRIVAL manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===487&&new Set(versions).size===487&&PREFIXES.every((pin,i)=>versions[pin.ledger_count-1]===pin.ledger_head&&sha(versions.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"ARRIVAL exact ledger source drift");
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
 need(local.length===487&&new Set(local).size===487&&rows.length===487&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<486?local[i]:""))&&PREFIXES.every(pin=>local[pin.ledger_count-1]===pin.ledger_head&&sha(local.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"Not exact 486 + one ARRIVAL ledger");
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===FILES.length&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Arrival batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact ARRIVAL dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'ARRIVAL dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','ARRIVAL protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact ARRIVAL migration ledger')==='success'&&step('Verify exact ARRIVAL migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove ARRIVAL dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(prefix){
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected production manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(sha(actual.join('\n')+'\n')===MANIFESTS[prefix],'Exact prefix function manifest changed; stop');
}
const ARRIVAL_TABLES="('private_arrival_settings','private_arrival_admissions','private_arrival_capabilities','private_arrival_capability_sessions')";
const ARRIVAL_FUNCTIONS="('guard_private_arrival_settings','bump_private_arrival_config','admit_private_arrival_booking','private_arrival_cohort','private_arrival_message_sessions','issue_private_arrival_link','arrival_link_for_message','apply_private_arrival_link_to_email','whatsapp_template_has_no_shared_arrival','lifecycle_whatsapp_arrival_blocked','guard_whatsapp_shared_arrival','revoke_private_arrival_links','private_arrival_preflight')";
const EXPECTED_TRIGGERS=[
 ['crm_private','private_arrival_settings','private_arrival_settings_guard','guard_private_arrival_settings'],
 ['crm_private','booking_card_artist_settings','booking_card_settings_private_arrival_venue','bump_private_arrival_config'],
 ['public','sessions','sessions_admit_private_arrival','admit_private_arrival_booking'],
 ['public','email_messages','email_messages_z_private_arrival_link','apply_private_arrival_link_to_email'],
 ['crm_private','booking_card_whatsapp_payloads','booking_card_whatsapp_shared_arrival_guard','guard_whatsapp_shared_arrival'],
 ['crm_private','lifecycle_whatsapp_payloads','lifecycle_whatsapp_shared_arrival_guard','guard_whatsapp_shared_arrival'],
 ['public','sessions','sessions_private_arrival_revoke','revoke_private_arrival_links'],
 ['public','sessions','sessions_private_arrival_delete','revoke_private_arrival_links'],
];
export function verifyArrivalState(row,prefix){
 const installed=prefix===1;
 need(row.unexpected_defaults===0&&row.owner_members===0,'Arrival default ACL or owner membership differs');
 need(row.tables===(installed?4:0)&&row.rls===row.tables&&row.table_owners===row.tables&&row.table_grants===0&&row.table_policies===0,'Arrival private table ACL, owner or RLS drift');
 need(row.functions===(installed?14:0)&&row.function_owners===row.functions&&row.function_grants===0,'Arrival function owner or ACL drift');
 need(row.resolver===(installed?1:0)&&row.resolver_grant===(installed?1:0)&&row.triggers===(installed?8:0)&&row.good_triggers===row.triggers,'Arrival resolver/trigger drift');
 if(installed)need(row.settings===0&&row.admissions===0&&row.capabilities===0&&row.capability_sessions===0&&row.default_off===true,'Arrival scope is not dormant');
}
async function verifyState(prefix){
 const triggers=EXPECTED_TRIGGERS.map(x=>"('"+x.join("','")+"')").join(',');
 const row=one(await query(`with tables as (
 select c.* from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='crm_private' and c.relkind='r' and c.relname in ${ARRIVAL_TABLES}
 ), funcs as (
 select p.*,n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where (n.nspname='crm_private' and p.proname in ${ARRIVAL_FUNCTIONS}) or (n.nspname='public' and p.proname='service_resolve_private_arrival_guide')
 ), expected(ns,rel,trg,fn) as (values ${triggers}), actual as (
 select n.nspname::text ns,c.relname::text rel,t.tgname::text trg,p.proname::text fn,pn.nspname::text fnns,t.tgenabled
 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
 join pg_proc p on p.oid=t.tgfoid join pg_namespace pn on pn.oid=p.pronamespace
 where not t.tgisinternal and t.tgname in (select trg from expected)
 )
 select
 (select count(*)::int from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a left join pg_roles r on r.oid=a.grantee
 where d.defaclrole='postgres'::regrole and a.grantee<>d.defaclrole
 and ((d.defaclobjtype='f' and d.defaclnamespace in (0,'public'::regnamespace,'crm_private'::regnamespace))
 or (d.defaclobjtype in ('r','S') and d.defaclnamespace in (0,'crm_private'::regnamespace)))
 and coalesce(r.rolname,'PUBLIC') not in ('PUBLIC','anon','authenticated','service_role')) unexpected_defaults,
 (select count(*)::int from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and pg_has_role(r.oid,'postgres','member')) owner_members,
 (select count(*)::int from tables) tables,
 (select count(*)::int from tables where relrowsecurity) rls,
 (select count(*)::int from tables where relowner='postgres'::regrole) table_owners,
 (select count(*)::int from tables c where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
 or exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger'))) table_grants,
 (select count(*)::int from pg_policy where polrelid in (select oid from tables)) table_policies,
 (select count(*)::int from funcs) functions,
 (select count(*)::int from funcs where proowner='postgres'::regrole) function_owners,
 (select count(*)::int from funcs p where exists(
 select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 where a.grantee<>p.proowner and not(p.nspname='public' and a.grantee='service_role'::regrole and a.privilege_type='EXECUTE' and not a.is_grantable))
 or exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator')
 and not(p.nspname='public' and r.rolname='service_role') and has_function_privilege(r.oid,p.oid,'execute'))) function_grants,
 (select count(*)::int from funcs where nspname='public') resolver,
 (select count(*)::int from funcs p where nspname='public' and pg_get_function_identity_arguments(p.oid)='p_token text, p_image integer'
 and has_function_privilege('service_role',p.oid,'execute')) resolver_grant,
 (select count(*)::int from actual) triggers,
 (select count(*)::int from actual a join expected e using(ns,rel,trg,fn) where a.fnns='crm_private' and a.tgenabled='O') good_triggers`));
 if(prefix===1)Object.assign(row,one(await query(`select
 (select count(*)::int from crm_private.private_arrival_settings) settings,
 (select count(*)::int from crm_private.private_arrival_admissions) admissions,
 (select count(*)::int from crm_private.private_arrival_capabilities) capabilities,
 (select count(*)::int from crm_private.private_arrival_capability_sessions) capability_sessions,
 exists(select 1 from pg_attribute a join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
 where a.attrelid='crm_private.private_arrival_settings'::regclass and a.attname='enabled'
 and a.attnotnull and pg_get_expr(d.adbin,d.adrelid)='false') default_off`)));
 verifyArrivalState(row,prefix);
 await verifyManifest(prefix);
}
export function classifyLedger(row){return PREFIXES.findIndex(pin=>matches(row,pin));}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 486 + one ARRIVAL migrations verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered ARRIVAL dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected ARRIVAL dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact ARRIVAL owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'ARRIVAL dry-run production ledger drift');
   await verifyState(0);console.log('ARRIVAL exact prior manifest and arrival objects absent verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(0);
   console.log('ARRIVAL preflight exact ledger, fresh restored backup, dormant arrival scope');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Arrival outcome: '+(prefix===1?'committed':prefix===0?'absent':prefix>0?'partial_prefix_'+prefix:'inconsistent'));
   need(prefix>=0,'Unexpected Arrival ledger; no retry');await verifyState(prefix);
   need(prefix===1,'Arrival migration absent; no retry');
   console.log('Exact post-manifest and dormant arrival scope verified');
   return;
 }
 throw Error('Invalid ARRIVAL gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
