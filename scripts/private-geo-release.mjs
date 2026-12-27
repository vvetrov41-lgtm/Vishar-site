// Exact one-file protected GEO schema release. No registry seed, Worker,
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
export const FILE='20261227113000_marketing_geo_aggregate_hub.sql';
export const SQL_SHA='eeefbea2c80ca41de2fac308a2aa1b24223e22081c53b1624e750fc1fce6149c';
export const TREE='fb7dca88cb129be49bdcd930c6421032b77361e1';
export const MANIFEST='632d2cfa072ddbea57a63cbe1183fb87dafc4c304f0b9dc66cdfea5d76ea8147';
export const PRIOR=Object.freeze({ledger_count:473,ledger_head:'20261227100500',ledger_sha256:'bae8ca5d68556790ca50a5b53eaa5c000d8cd040ed1225337d9bf3136cd72d4b'});
export const AFTER=Object.freeze({ledger_count:474,ledger_head:'20261227113000',ledger_sha256:'8b52bcbb5e3c69154e039210923607e7059163423fdb6e75c3d7a1cb48f21bec'});
export const REFS=Object.freeze({dryRun:'release/private-crm-rc1738-backend-auth-geo-dry-run',apply:'release/private-crm-rc1738-backend-auth-geo-apply'});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-geo-release-dry-run.json';
const FUNCTIONS=new Set(['crm_private.marketing_geo_admit_property_candidate','crm_private.marketing_geo_commit_candidate',
 'crm_private.marketing_geo_list_candidate','crm_private.marketing_geo_owner_candidate','crm_private.marketing_geo_read_candidate',
 'crm_private.marketing_geo_snapshot_candidate','public.marketing_geo_list_candidate','public.marketing_geo_read_candidate',
 'public.service_marketing_geo_commit_candidate','public.service_marketing_geo_snapshot_candidate']);
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-geo-release.mjs','scripts/private-checkin-release.mjs',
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
export const approvalText=source=>`APPLY GEO 20261227113000 ONLY sha256=${SQL_SHA} source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.GEO_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner GEO apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'GEO migration tree drift');
 need(sha(git('show','HEAD:'+DIR+'/'+FILE))===SQL_SHA,'GEO SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'GEO manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===474&&new Set(versions).size===474&&versions.at(-1)===AFTER.ledger_head
 &&sha(versions.join(','))===AFTER.ledger_sha256&&sha(versions.slice(0,-1).join(','))===PRIOR.ledger_sha256,'GEO exact ledger source drift');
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
 need(local.length===474&&new Set(local).size===474&&rows.length===474&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<473?local[i]:''))
 &&local.at(-1)===AFTER.ledger_head&&local.at(-2)===PRIOR.ledger_head&&sha(local.slice(0,-1).join(','))===PRIOR.ledger_sha256
 &&sha(local.join(','))===AFTER.ledger_sha256,'Not exact 473 + one GEO ledger');
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===1&&seen[0]===FILE,'Preview is not exactly one GEO migration');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact GEO dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'GEO dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 need(j.length===1&&j[0].conclusion==='success','GEO protected dry-run job missing');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact GEO migration ledger')==='success'&&step('Verify exact GEO migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove GEO dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(after){
 const all=git('show','HEAD:supabase/function-manifest.tsv').toString().trimEnd().split('\n');
 const selected=all.filter(l=>FUNCTIONS.has(l.split('(')[0]));
 need(all.length===1230&&selected.length===10,'Incorrect GEO manifest scope');
 const expected=after?all:all.filter(l=>!FUNCTIONS.has(l.split('(')[0]));
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected function manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(actual.length===expected.length&&actual.every((v,i)=>v===expected[i]),'Function manifest drift; stop');
}
const tables=['marketing_geo_property_candidate','marketing_geo_evidence_candidate','marketing_geo_record_candidate'];
export function verifyPrivateTableState(row,after){
 need(row.owner_roles===1&&row.default_unexpected===0,'Unexpected GEO table owner/default ACL; stop');
 need(row.objects===(after?3:0)&&row.rls===(after?3:0)&&row.role_grants===0
 &&row.owned_by_postgres===(after?3:0)&&row.direct_nonowner_grants===0,'GEO private table ACL/RLS differs');
}
async function verifyState(after){
 const row=one(await query(`select count(*)::int objects,
 count(*) filter(where relrowsecurity)::int rls,
 count(*) filter(where c.relowner=(select oid from pg_roles where rolname='postgres'))::int owned_by_postgres,
 count(*) filter(where exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
 where a.grantee<>c.relowner))::int direct_nonowner_grants,
 (select count(*)::int from pg_roles where rolname='postgres') owner_roles,
 (select count(*)::int from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
 where d.defaclrole=(select oid from pg_roles where rolname='postgres') and d.defaclobjtype='r'
 and (d.defaclnamespace=0 or d.defaclnamespace=(select oid from pg_namespace where nspname='crm_private'))
 and a.grantee<>d.defaclrole and a.grantee<>0
 and not exists(select 1 from pg_roles r where r.oid=a.grantee and r.rolname in ('anon','authenticated','service_role'))) default_unexpected,
 count(*) filter(where exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator')
 and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger')))::int role_grants
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='crm_private' and c.relkind='r' and c.relname in (${tables.map(v=>"'"+v+"'").join(',')})`));
 verifyPrivateTableState(row,after);
 if(after){
   const counts=one(await query('select '+tables.map((t,i)=>`(select count(*)::int from crm_private.${t}) as c${i}`).join(',')));
   need(Object.values(counts).length===3&&Object.values(counts).every(v=>v===0),'GEO registry/measurements must remain empty');
 }
 await verifyManifest(after);
}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 473 + one GEO migration verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact one GEO dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected GEO dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact GEO owner dry run required');
   verifySource();need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'GEO dry-run production ledger drift');
   await verifyState(false);console.log('GEO exact prior manifest and schema absence verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(PRIOR);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');await verifyState(false);
   console.log('GEO preflight exact ledger, fresh restored backup, no GEO schema');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const row=one(await query(LOGICAL_LEDGER_QUERY));const after=matches(row,AFTER);
   const absent=matches(row,PRIOR);
   console.log('GEO outcome: '+(after?'committed':absent?'absent':'inconsistent'));
   need(after||absent,'Unexpected GEO ledger; no retry');await verifyState(after);need(after,'GEO apply not confirmed; no retry or activation');
   console.log('GEO exact post-manifest, empty private registry/RLS/ACL verified');return;
 }
 throw Error('Invalid GEO gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
