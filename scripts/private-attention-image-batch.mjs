#!/usr/bin/env node
// One exact ordered production batch: two independent dormant AI stages, then
// only the two image EXECUTE grants. Never activates either AI gate or Worker.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CAPTION_HISTORY } from './verify-today-db-release.mjs';
import { LOGICAL_BACKUP, LOGICAL_LEDGER_QUERY, verifyMigratorPaths, management, VPS_BACKUP_SCRIPT_PATHS } from './private-image-apply-gate.mjs';
import { verifyBackup } from './private-checkin-release.mjs';
import { readinessSql } from './mcp-catalogue-delta.mjs';
const DIR='supabase/migrations';
export const FILES=Object.freeze([
  '20261225120000_conversation_ai_reply_evidence.sql',
  '20261227100000_inbound_attention_resolver.sql',
  '20261227100500_activate_mcp_private_image_read.sql',
]);
export const PRIOR=Object.freeze({ledger_count:470,ledger_head:'20261223102841',ledger_sha256:'0003f439a3b99aeef2783ec8f901243712eec7e8f3322900b260e4be7c914983'});
export const REFS=Object.freeze({dryRun:'release/private-crm-rc1639-backend-auth-attention-image-dry-run',apply:'release/private-crm-rc1639-backend-auth-attention-image-apply'});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const SOURCE_PIN='scripts/private-attention-image-batch-source.json';
export const DRY_PIN='scripts/private-attention-image-batch-dry-run.json';
export const UNCHANGED=Object.freeze([DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs','scripts/check-production-migration-ledger.mjs','scripts/private-attention-image-batch.mjs',SOURCE_PIN,'scripts/private-checkin-release.mjs','scripts/private-image-apply-gate.mjs','scripts/mcp-catalogue-delta.mjs','scripts/inject-historical-migration.mjs','scripts/verify-today-db-release.mjs',WORKFLOW,...Object.values(VPS_BACKUP_SCRIPT_PATHS)]);
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{maxBuffer:16*1024*1024});
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const hex40=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
const hex64=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const version=f=>f.split('_',1)[0];
const query=text=>management('query',{method:'POST',body:JSON.stringify({query:text,read_only:true})});
const one=rows=>{need(Array.isArray(rows)&&rows.length===1,'Unexpected production metadata answer');return rows[0];};
export function checkedSourcePin(pin){
  need(pin&&Object.keys(pin).sort().join(',')==='manifest_sha256,migrations_tree,sql_sha256'&&hex40(pin.migrations_tree)&&hex64(pin.manifest_sha256)&&Object.keys(pin.sql_sha256??{}).sort().join(',')===[...FILES].sort().join(',')&&Object.values(pin.sql_sha256).every(hex64),'Batch source is not pinned');
  return pin;
}
function sourcePin(){return checkedSourcePin(JSON.parse(readFileSync(SOURCE_PIN,'utf8')));}
export function approvalText(source,pin){return `APPLY ATTENTION IMAGE ONLY ${FILES.map(f=>version(f)+':'+pin.sql_sha256[f]).join(',')} source=${source}`;}
function verifyOwner(env){
  need(env.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&env.GITHUB_REF_NAME===REFS.apply&&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_RUN_ATTEMPT==='1'&&env.GITHUB_ACTOR===env.GITHUB_REPOSITORY_OWNER&&env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_REPOSITORY_OWNER&&env.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(env.GITHUB_SHA)&&env.ATTENTION_IMAGE_APPLY_APPROVAL===approvalText(env.GITHUB_SHA,sourcePin()),'Exact owner batch apply not approved');
}
function verifyPinnedSource(){
 const p=sourcePin();
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===p.migrations_tree,'Migration tree differs from exact reviewed batch');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===p.manifest_sha256,'Function manifest differs from exact reviewed batch');
 for(const f of FILES)need(sha(git('show',`HEAD:${DIR}/${f}`))===p.sql_sha256[f],'Batch migration bytes differ: '+f);
 return git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
}
export function verifySource(){
 const expected=verifyPinnedSource();
 git('diff','--quiet','HEAD','--',DIR,'supabase/function-manifest.tsv');
 const actual=readdirSync(DIR).filter(f=>f.endsWith('.sql')).sort();
 need(JSON.stringify(expected)===JSON.stringify(actual),'Materialized migration set differs');
 need(sha(readFileSync(`${DIR}/${CAPTION_HISTORY.file}`))===CAPTION_HISTORY.sha256,'Private history bytes differ');
 return actual;
}
export function validateLedger(listing,files){
 const local=files.map(version).sort();
 const pending=FILES.map(version);
 const rows=listing.replaceAll(String.fromCharCode(96),'').split(/\r?\n/).map(l=>/^\s*([0-9]*)\s*\|\s*([0-9]*)\s*\|/.exec(l)).filter(Boolean);
 need(local.length===PRIOR.ledger_count+FILES.length&&new Set(local).size===local.length&&rows.length===local.length&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<PRIOR.ledger_count?local[i]:''))&&JSON.stringify(local.slice(PRIOR.ledger_count))===JSON.stringify(pending)&&local[PRIOR.ledger_count-1]===PRIOR.ledger_head&&sha(local.slice(0,PRIOR.ledger_count).join(','))===PRIOR.ledger_sha256,'Not the exact ordered 470 + three-file ledger');
 return local;
}
export function verifyPreview(text){const actual=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];need(JSON.stringify(actual)===JSON.stringify(FILES),'Dry run is not exactly the three ordered files');}
export function verifyDryRunEvidence(pin,run,jobs,owner){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No protected batch dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'&&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===owner&&run.triggering_actor?.login===owner,'Pinned dry run is not the exact successful first-attempt owner dispatch');
 const matching=jobs.jobs.filter(j=>j.name==='Private CRM production database gate');need(matching.length===1&&matching[0].conclusion==='success','Pinned batch dry-run job missing');
 const step=name=>matching[0].steps.filter(s=>s.name===name).map(s=>s.conclusion).join();
 need(step('Verify exact attention image batch ledger')==='success'&&step('Verify exact attention image batch dry run')==='success'&&step('Apply production migrations without seed')==='skipped','Pinned run was not the exact batch dry run');
}
function readRun(path){try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Cannot read protected workflow metadata');}}
const imageFns="to_regprocedure('public.gpt_resolve_private_image(text,uuid,uuid)'),to_regprocedure('public.gpt_list_conversation_images(uuid,integer)')";
const hashExpr="encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\\n-- owner: '||pg_get_userbyid(p.proowner)||E'\\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex')";
const IMAGE_OFF={gpt_list_conversation_images:'8e66b3e8b0ad551d4b817385aa2af4bf0c0305fec613ee72f6b94c92ccdd7866',gpt_resolve_private_image:'1e5ea0fbcf463aa092746d71bd6b0d9de88e934ba79954772ac2c5656a6c2d8f'};
const IMAGE_ON={gpt_list_conversation_images:'d5fd98a95f023b7292f7b88201bc98c405dee1cf053db079ad706b486b1df5c3',gpt_resolve_private_image:'be95a859e921586456d77e92db5465d1df2db776fe977b8ca15898e87c26fdf0'};
const IMAGE_QUERY=`select p.proname name,${hashExpr} hash from pg_proc p where p.oid in (${imageFns}) order by p.proname`;
async function verifyImage(on){const rows=await query(IMAGE_QUERY);need(Array.isArray(rows)&&rows.length===2&&rows.every(r=>(on?IMAGE_ON:IMAGE_OFF)[r.name]===r.hash),'Exact image function ACL/body differs');}
const STATE_QUERY=`select
  (select count(*)::int from pg_class c where c.relnamespace='crm_private'::regnamespace and c.relkind='r' and c.relname in ('conversation_reply_evidence','conversation_reply_evidence_admission','conversation_reply_evidence_claim')) as evidence_tables,
  (select count(*)::int from pg_proc p where p.oid in (to_regprocedure('public.get_inbound_attention(uuid,integer)'),to_regprocedure('crm_private.resolve_conversation_attention(uuid)'))) as attention_functions,
  (select count(*)::int from pg_trigger t where (t.tgrelid='public.crm_agent_jobs'::regclass and t.tgname='bind_reply_evidence_claim' and t.tgfoid=to_regprocedure('crm_private.bind_reply_evidence_claim()') or t.tgrelid='public.communication_conversations'::regclass and t.tgname='serialize_reply_evidence_account_change' and t.tgfoid=to_regprocedure('crm_private.serialize_reply_evidence_account_change()')) and t.tgenabled='O') as evidence_triggers,
  (select count(*)::int from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where c.relnamespace='crm_private'::regnamespace and c.relkind='r' and c.relname in ('conversation_reply_evidence','conversation_reply_evidence_admission','conversation_reply_evidence_claim') and a.grantee<>c.relowner) as table_grants,
  (select count(*)::int from pg_class c cross join pg_roles r where c.relnamespace='crm_private'::regnamespace and c.relkind='r' and c.relname in ('conversation_reply_evidence','conversation_reply_evidence_admission','conversation_reply_evidence_claim') and r.rolname in ('anon','authenticated','service_role','authenticator') and has_table_privilege(r.oid,c.oid,'select,insert,update,delete,truncate,references,trigger')) as effective_table_grants,
  (select count(*)::int from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a left join pg_roles r on r.oid=a.grantee where d.defaclrole='postgres'::regrole and a.grantee<>d.defaclrole and ((d.defaclobjtype='f' and d.defaclnamespace in (0,'public'::regnamespace,'crm_private'::regnamespace)) or (d.defaclobjtype='r' and d.defaclnamespace in (0,'crm_private'::regnamespace))) and coalesce(r.rolname,'PUBLIC') not in ('PUBLIC','anon','authenticated','service_role')) as unexpected_defaults,
  (select count(*)::int from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and pg_has_role(r.oid,'postgres','member')) as owner_members`;
const AI_OFF={get_conversation_attention:'9e9fd619e8a8f02d0de203820cffd7ce957fc91edc20cb322dc596e0583b4cda',service_record_client_reply_state:'69d95c28a5a847b01100966ccc61a617fa88853bed8dce015cefddcce8e254be'};
const AI_QUERY=`select p.proname name,${hashExpr} hash from pg_proc p where p.oid in (to_regprocedure('public.get_conversation_attention(uuid)'),to_regprocedure('public.service_record_client_reply_state(uuid,text)')) order by p.proname`;
function manifestHash(name){const lines=git('show','HEAD:supabase/function-manifest.tsv').toString().split('\n').filter(l=>l.startsWith(name+'('));need(lines.length===1,'Missing exact manifest function '+name);return lines[0].split('\t')[1];}
async function verifyAiFunctions(prefix){const rows=await query(AI_QUERY);need(Array.isArray(rows)&&rows.length===2&&rows.every(r=>(prefix===0?AI_OFF[r.name]:manifestHash('public.'+r.name))===r.hash),'AI function body/ACL differs');}

async function verifyDormant(prefix){
 const state=one(await query(STATE_QUERY));
 need(state.evidence_tables===(prefix===0?0:3)&&state.attention_functions===(prefix<2?0:2)&&state.evidence_triggers===(prefix===0?0:2)&&state.table_grants===0&&state.effective_table_grants===0&&state.owner_members===0&&(prefix!==0||state.unexpected_defaults===0),'AI object/ACL prefix differs');
 await verifyAiFunctions(prefix);
 if(prefix>=2){
   const rows=await query(`select p.pronamespace::regnamespace::text||'.'||p.proname name,${hashExpr} hash from pg_proc p where p.oid in (to_regprocedure('public.get_inbound_attention(uuid,integer)'),to_regprocedure('crm_private.resolve_conversation_attention(uuid)'))`);
   need(Array.isArray(rows)&&rows.length===2&&rows.every(r=>manifestHash(r.name)===r.hash),'Attention function body/ACL differs');
 }
 if(prefix>=1){
   const functions=await query(`select p.pronamespace::regnamespace::text||'.'||p.proname name,${hashExpr} hash from pg_proc p where p.oid in (to_regprocedure('crm_private.bind_reply_evidence_claim()'),to_regprocedure('crm_private.serialize_reply_evidence_account_change()'))`);
   need(Array.isArray(functions)&&functions.length===2&&functions.every(r=>manifestHash(r.name)===r.hash),'AI trigger function body/ACL differs');
   const row=one(await query(`select count(*)::int as rows,coalesce(bool_and(writer_since is null and not consumer_enabled${prefix>=2?' and not attention_enabled':''}),false) as dormant from crm_private.conversation_reply_evidence_admission`));
   need(row.rows===1&&row.dormant===true,'AI admission is not dormant');
   const counts=one(await query(`select (select count(*)::int from crm_private.conversation_reply_evidence) as evidence,(select count(*)::int from crm_private.conversation_reply_evidence_claim) as claims`));
   need(counts.evidence===0&&counts.claims===0,'Dormant AI writer unexpectedly produced records');
 }
 await verifyImage(prefix===3);
 if(prefix===3)need(one(await query(readinessSql('private-image-read'))).available===true,'Image grant readiness differs');
}
export function classifyLedger(row,versions){
 for(let n=0;n<=FILES.length;n++){
   const prefix=versions.slice(0,PRIOR.ledger_count+n);
   if(row.ledger_count===prefix.length&&row.ledger_head===prefix.at(-1)&&row.ledger_sha256===sha(prefix.join(',')))return n;
 }
 return -1;
}
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact ordered 470 + three-file migration ledger verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact three-file batch preview verified');return;}
 if(mode==='--approval'&&args.length===1){console.log(approvalText(args[0],sourcePin()));return;}
 if(mode==='--evidence'&&args.length===0){
   verifyOwner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected dry run pinned');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);console.log('Exact owner approval and pinned batch dry run verified');return;
 }
 if(mode==='--preflight'&&args.length===0){
   verifyOwner(e);verifySource();need(e.IMAGE_BACKUP_MODE==='vps-logical','Exact VPS encrypted backup proof is mandatory');
   await verifyBackup(PRIOR);const linked='supabase/.temp/pooler-url';verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   const row=one(await query(LOGICAL_LEDGER_QUERY));need(JSON.stringify(row)===JSON.stringify(PRIOR)||Object.keys(PRIOR).every(k=>row[k]===PRIOR[k]),'Production no longer matches exact backup ledger');
   await verifyDormant(0);console.log('Batch preflight verified: exact ledger, fresh restored backup, AI absent, image grants OFF');return;
 }
 if(mode==='--readback'&&args.length===0){
   const versions=verifyPinnedSource().map(version).sort();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)),versions);
   console.log('Ordered batch outcome: '+(prefix===0?'absent':prefix===3?'committed':prefix<0?'inconsistent':`partial_prefix_${prefix}`));
   need(prefix>=0,'Unexpected production ledger; stop, no retry');await verifyDormant(prefix);need(prefix===3,'Partial or absent batch; stop without Worker activation or retry');
   console.log('Batch readback verified: 473, AI OFF, two exact image grants only');return;
 }
 throw Error('Invalid batch gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
