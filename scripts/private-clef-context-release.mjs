// Release gate for 20261228240000, Clef reply context. Additive schema only, with
// the shadow and its consumed pilot staying OFF. Checks are read-only; the
// existing database workflow applies.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import {LOGICAL_BACKUP,LOGICAL_LEDGER_QUERY,verifyMigratorPaths,management,VPS_BACKUP_SCRIPT_PATHS} from './private-image-apply-gate.mjs';
import {verifyBackup} from './private-checkin-release.mjs';
import {readinessSql} from './mcp-catalogue-delta.mjs';
const DIR='supabase/migrations';
export const FILES=Object.freeze(["20261228240000_clef_reply_context.sql"]);
export const SQL_SHA=Object.freeze(["5e4ed6fafdb5ace3744e0fdc5a7a6340f02752c6a8c809cda22cf5094e53266d"]);
export const TREE="a51d620096fce899de4a4a40f98df8ec0b617ef3";
export const MANIFEST="dffe25968f07206b78fbbca08b9dc0c924a55d96db0e281784ba237dc36d1ece";
export const PREFIXES=Object.freeze([{ledger_count:488,ledger_head:"20261228230000",ledger_sha256:"b9bca673d032781670f7a0e6685d6c12a46b7eb5e1c92dbb170bdaeedd83bcfa"},{ledger_count:489,ledger_head:"20261228240000",ledger_sha256:"a1530ce4da6a91320d71290583ad819d1cec9fc0f32d248c2c4436e4bc85b0ec"}].map(Object.freeze));
export const PRIOR=PREFIXES[0], AFTER=PREFIXES[1];
// The backup receipt and restore proof must carry this signed stage, so a proof
// taken for an earlier release cannot be replayed here, nor this one there.
export const BACKUP_PIN=Object.freeze({...PRIOR,stage:'clef_context'});
export const REFS=Object.freeze({dryRun:"release/private-crm-rc1787-backend-auth-clef-context-dry-run",apply:"release/private-crm-rc1787-backend-auth-clef-context-apply"});
export const WORKFLOW='.github/workflows/deploy-private-production-database.yml';
export const DRY_PIN='scripts/private-clef-context-release-dry-run.json';
export const STATE_SQL='scripts/private-clef-context-state.sql';
const MANIFESTS=Object.freeze(["b35c7e69a1f13cfe6e4ddf0b3ece45d83cbbd9fff692fa46a3039e7ce3a443f2",MANIFEST]);
// Pilot reservations already spent, all of them.
const RESERVATIONS=6;
const UNCHANGED=[DIR,'supabase/function-manifest.tsv','scripts/function-manifest.sql','scripts/check-function-manifest.mjs',
 'scripts/check-production-migration-ledger.mjs','scripts/private-clef-context-release.mjs',STATE_SQL,'scripts/private-checkin-release.mjs',
 'scripts/private-image-apply-gate.mjs','scripts/inject-historical-migration.mjs','scripts/verify-today-db-release.mjs',WORKFLOW,
 'scripts/mcp-catalogue-delta.mjs',...Object.values(VPS_BACKUP_SCRIPT_PATHS)];
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{maxBuffer:16*1024*1024});
const version=f=>f.split('_',1)[0];
const hex40=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const query=text=>management('query',{method:'POST',body:JSON.stringify({query:text,read_only:true})});
const one=rows=>{need(Array.isArray(rows)&&rows.length===1,'Unexpected production metadata');return rows[0];};
const matches=(a,b)=>Object.keys(b).every(k=>a?.[k]===b[k]);
export const approvalText=source=>`APPLY CLEF_CONTEXT ${FILES.map((f,i)=>version(f)+":"+SQL_SHA[i]).join(",")} ONLY source=${source}`;
function owner(e){
 need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.apply&&e.GITHUB_EVENT_NAME==='workflow_dispatch'
 &&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
 &&e.PROJECT_REF===LOGICAL_BACKUP.project&&hex40(e.GITHUB_SHA)&&e.CLEF_CONTEXT_APPLY_APPROVAL===approvalText(e.GITHUB_SHA),'Exact owner CLEF_CONTEXT apply not approved');
}
function verifyPinnedSource(){
 need(git('rev-parse','HEAD:'+DIR).toString().trim()===TREE,'CLEF_CONTEXT migration tree drift');
 for(let i=0;i<FILES.length;i++)need(sha(git('show','HEAD:'+DIR+'/'+FILES[i]))===SQL_SHA[i],'CLEF_CONTEXT SQL hash drift');
 need(sha(git('show','HEAD:supabase/function-manifest.tsv'))===MANIFEST,'CLEF_CONTEXT manifest drift');
 const files=git('ls-tree','--name-only','HEAD:'+DIR).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
 const versions=files.map(version);
 need(versions.length===489&&new Set(versions).size===489&&PREFIXES.every((pin,i)=>versions[pin.ledger_count-1]===pin.ledger_head&&sha(versions.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"CLEF_CONTEXT exact ledger source drift");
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
 need(local.length===489&&new Set(local).size===489&&rows.length===489&&rows.every((r,i)=>r[1]===local[i]&&r[2]===(i<488?local[i]:""))&&PREFIXES.every(pin=>local[pin.ledger_count-1]===pin.ledger_head&&sha(local.slice(0,pin.ledger_count).join(","))===pin.ledger_sha256),"Not exact 488 + one CLEF_CONTEXT ledger");
 return local;
}
export function verifyPreview(text){
 const seen=[...new Set(text.match(/[0-9]{14}_[A-Za-z0-9_.-]+\.sql/g)??[])];
 need(seen.length===FILES.length&&seen.every((f,i)=>f===FILES[i]),'Preview is not exactly the ordered Clef context batch');
}
export function verifyDryRunEvidence(pin,run,jobs,actor){
 need(/^[1-9][0-9]{0,19}$/.test(pin?.id??'')&&hex40(pin?.sha),'No exact CLEF_CONTEXT dry run pinned');
 need(String(run.id)===pin.id&&run.head_sha===pin.sha&&run.head_branch===REFS.dryRun&&run.path===WORKFLOW&&run.event==='workflow_dispatch'
 &&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&run.actor?.login===actor&&run.triggering_actor?.login===actor,'CLEF_CONTEXT dry run not exact successful owner dispatch');
 const j=jobs.jobs?.filter(x=>x.name==='Private CRM production database gate')??[];
 const backup=jobs.jobs?.filter(x=>x.name==='Private CRM encrypted backup transfer')??[];
 need(jobs.total_count===2&&jobs.jobs.length===2&&j.length===1&&j[0].conclusion==='success'&&backup.length===1&&backup[0].conclusion==='skipped','CLEF_CONTEXT protected dry-run job scope differs');
 const step=name=>j[0].steps.filter(x=>x.name===name).map(x=>x.conclusion).join();
 need(step('Verify exact CLEF_CONTEXT migration ledger')==='success'&&step('Verify exact CLEF_CONTEXT migration dry run')==='success'
 &&step('Apply production migrations without seed')==='skipped','Pinned run did not prove CLEF_CONTEXT dry-run only');
}
const readRun=path=>{try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',maxBuffer:1048576,stdio:['ignore','pipe','ignore']}));}catch{throw Error('Missing exact dry-run evidence');}};
async function verifyManifest(prefix){
 const rows=await query(readFileSync('scripts/function-manifest.sql','utf8'));
 need(Array.isArray(rows),'Unexpected production manifest response');
 const actual=rows.map(r=>{const v=Object.values(r);need(v.length===1&&typeof v[0]==='string','Unexpected function manifest row');return v[0];});
 need(sha(actual.join('\n')+'\n')===MANIFESTS[prefix],'Exact prefix function manifest changed; stop');
}
// The predecessor is the photo canary schema release that actually succeeded,
// not a source approval of it.
export function verifyPredecessorEvidence(run,jobs,actor){
 need(String(run?.id)==='52536249995'&&run.head_sha==='afa7e7b1466ccd47fc58b17834932939bae68045'
  &&run.head_branch==='release/private-crm-rc1779-backend-auth-photo-canary-apply'&&run.path===WORKFLOW
  &&run.event==='workflow_dispatch'&&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1
  &&run.actor?.login===actor&&run.triggering_actor?.login===actor,'Photo canary release evidence differs');
 const j=jobs.jobs?.filter(x=>x.id===162542228849&&x.name==='Private CRM production database gate'&&x.conclusion==='success');
 need(jobs.total_count===2&&j?.length===1&&['Apply production migrations without seed','Read back the PHOTO_CANARY apply','Verify production function definitions match the released manifest']
  .every(name=>j[0].steps?.filter(x=>x.name===name&&x.conclusion==='success').length===1),'Photo canary release proof differs');
}
function verifyPredecessor(e){
 const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/52536249995`;
 verifyPredecessorEvidence(readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
}
export function verifyContextState(row,prefix){
 const n=v=>prefix===1?v:0;
 need(row.pilot_off===true&&row.reservations===RESERVATIONS&&row.owner_members===0&&/^[0-9a-f]{64}$/.test(row.controls_sha256??''),
  'Clef pilot not disabled and spent, or an API role inherits postgres');
 need(row.tables===n(2)&&row.rls===n(2)&&row.table_owners===n(2)&&row.table_grants===0&&row.table_policies===0
  &&row.private_functions===n(5)&&row.private_grants===0&&row.wrappers===n(3)&&row.service_only_wrappers===n(3)
  &&row.triggers===n(2),'Clef context table/function/ACL drift');
}
async function verifyState(prefix){
 const row=JSON.parse(one(await query(readFileSync(STATE_SQL,'utf8'))).state);
 verifyContextState(row,prefix);
 need(one(await query(readinessSql('photo-canary-dormant'))).available===true,'Photo gate not CLOSED, exact function/ACL/guard proof refused');
 need(one(await query(`select (select count(*) from crm_private.mcp_image_preview_canary_permit)::int
  +(select count(*) from crm_private.mcp_image_preview_canary_event)::int as rows`)).rows===0,'Photo gate holds a permit or event');
 await verifyManifest(prefix);
 return row;
}
export function classifyLedger(row){return PREFIXES.findIndex(pin=>matches(row,pin));}
// Admissions and switches as the preflight saw them, for the readback.
const controlsFile=e=>{need(Boolean(e.RUNNER_TEMP),'Runner scratch directory required');return e.RUNNER_TEMP+'/clef-context-controls';};
async function main([mode,...args]){
 const e=process.env;
 if(mode==='--stage'&&args.length===1){validateLedger(readFileSync(args[0],'utf8'),verifySource());console.log('Exact 488 + one CLEF_CONTEXT migrations verified');return;}
 if(mode==='--preview'&&args.length===1){verifyPreview(readFileSync(args[0],'utf8'));console.log('Exact ordered CLEF_CONTEXT dry-run preview verified');return;}
 if(mode==='--approval'&&args.length===1&&hex40(args[0])){console.log(approvalText(args[0]));return;}
 if(mode==='--evidence'&&args.length===0){
   owner(e);const p=JSON.parse(readFileSync(DRY_PIN,'utf8'));need(/^[1-9][0-9]{0,19}$/.test(p?.id??'')&&hex40(p?.sha),'No protected CLEF_CONTEXT dry-run pin');
   const root=`repos/${e.GITHUB_REPOSITORY}/actions/runs/${p.id}`;
   verifyDryRunEvidence(p,readRun(root),readRun(root+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
   git('merge-base','--is-ancestor',p.sha,'HEAD');git('diff','--quiet',p.sha,'HEAD','--',...UNCHANGED);
   console.log('Exact owner and dry-run evidence verified');return;
 }
 if(mode==='--dry-state'&&args.length===0){
   need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_REF_NAME===REFS.dryRun
     &&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER
     &&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.PROJECT_REF===LOGICAL_BACKUP.project,'Exact CLEF_CONTEXT owner dry run required');
   verifySource();verifyPredecessor(e);need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'CLEF_CONTEXT dry-run production ledger drift');
   await verifyState(0);console.log('CLEF_CONTEXT exact prior manifest, new objects absent, photo CLOSED and pilot OFF');return;
 }
 if(mode==='--preflight'&&args.length===0){
   owner(e);verifySource();verifyPredecessor(e);need(e.IMAGE_BACKUP_MODE==='vps-logical','Fresh exact VPS restored backup proof required');
   await verifyBackup(BACKUP_PIN);
   const linked='supabase/.temp/pooler-url';
   verifyMigratorPaths(existsSync(linked)?readFileSync(linked,'utf8'):null,await management('pooler',{method:'GET'},'config/database'),e.PROJECT_REF);
   need(matches(one(await query(LOGICAL_LEDGER_QUERY)),PRIOR),'Production moved from backup ledger');const state=await verifyState(0);
   writeFileSync(controlsFile(e),state.controls_sha256,{flag:'wx'});
   console.log('CLEF_CONTEXT preflight exact ledger, fresh restored backup of this stage, OFF controls');return;
 }
 if(mode==='--readback'&&args.length===0){
   owner(e);verifyPinnedSource();const prefix=classifyLedger(one(await query(LOGICAL_LEDGER_QUERY)));
   console.log('Clef context outcome: '+(prefix===1?'committed':prefix===0?'absent':'inconsistent'));
   need(prefix>=0,'Unexpected Clef context ledger; no retry');const state=await verifyState(prefix);
   need(prefix===1,'Clef context migration absent; no retry');
   need(state.controls_sha256===readFileSync(controlsFile(e),'utf8'),'An admission or switch changed during the release');
   // Only the account-aware wrappers write this, and no Worker calls them yet.
   need(one(await query('select count(*)::int as rows from crm_private.communication_account_evidence')).rows===0,'Account evidence exists before the Worker release');
   console.log('Exact 489 ledger, post-manifest, private objects and service-only wrappers; admissions unchanged, pilot OFF');
   return;
 }
 throw Error('Invalid CLEF_CONTEXT gate operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.argv.slice(2));
