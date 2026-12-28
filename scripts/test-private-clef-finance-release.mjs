// Focused pure boundary fixture for the exact one-file protected CLEF_FINANCE gate.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import * as gate from './private-clef-finance-release.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const version=f=>f.split('_',1)[0];
const pin=JSON.parse(readFileSync(gate.DRY_PIN,'utf8'));
assert.ok((pin.id===null&&pin.sha===null)||(/^[1-9][0-9]{0,19}$/.test(pin.id??'')&&/^[0-9a-f]{40}$/.test(pin.sha??'')));
const basis=pin.sha??'HEAD';
if(basis!=='HEAD'){assert.match(basis,/^[0-9a-f]{40}$/);execFileSync('git',['merge-base','--is-ancestor',basis,'HEAD']);}
const files=execFileSync('git',['ls-tree','--name-only',basis+':supabase/migrations'],{encoding:'utf8'}).trim().split('\n').concat(CAPTION_HISTORY.file).sort();
const versions=files.map(version);
const ledger=n=>versions.map((v,i)=>`${v} | ${i<n?v:''} | t`).join('\n');
assert.deepEqual(gate.validateLedger(ledger(477),files),versions);
for(const n of [476,478,479,480,481])assert.throws(()=>gate.validateLedger(ledger(n),files));
assert.throws(()=>gate.validateLedger(ledger(477),[...files,'20261228031500_unrelated.sql']));
assert.equal(sha(versions.join(',')),gate.AFTER.ledger_sha256);
for(const p of gate.PREFIXES)assert.equal(sha(versions.slice(0,p.ledger_count).join(',')),p.ledger_sha256);
assert.equal(execFileSync('git',['rev-parse',basis+':supabase/migrations'],{encoding:'utf8'}).trim(),gate.TREE);
for(let i=0;i<gate.FILES.length;i++)assert.equal(sha(execFileSync('git',['show',basis+':supabase/migrations/'+gate.FILES[i]])),gate.SQL_SHA[i]);
assert.equal(sha(execFileSync('git',['show',basis+':supabase/function-manifest.tsv'])),gate.MANIFEST);
const writer={rows:1,writer_only:true,objects:3,rls:3,api_grants:0,nonowner_grants:0,owner_objects:3};
gate.verifyAdmissionState(writer);
for(const change of [{writer_only:false},{api_grants:1},{nonowner_grants:1}])assert.throws(()=>gate.verifyAdmissionState({...writer,...change}));
const before={tables:0,rls:0,sequences:0,owner_objects:0,api_grants:0,nonowner_grants:0,owner_members:0,unexpected_defaults:0};
for(const [prefix,n] of [0,2,4,5,9].entries()){
 const row={...before,tables:n,rls:n,sequences:prefix===4?1:0,owner_objects:n+(prefix===4?1:0),clef_admission_rows:1,clef_off:true,clef_evidence:0,clef_pilot_off:true,clef_budget:0,provenance_columns:4,provenance_triggers:2,finance_empty:true};
 gate.verifyScopeState(row,prefix);
 for(const change of [{unexpected_defaults:1},{owner_members:1},{api_grants:1},{nonowner_grants:1},{tables:n+1}]) assert.throws(()=>gate.verifyScopeState({...row,...change},prefix));
 if(prefix>=2)assert.throws(()=>gate.verifyScopeState({...row,clef_off:false},prefix));
 if(prefix>=3)assert.throws(()=>gate.verifyScopeState({...row,clef_pilot_off:false},prefix));
 if(prefix===4)assert.throws(()=>gate.verifyScopeState({...row,finance_empty:false},prefix));
 assert.equal(gate.classifyLedger(gate.PREFIXES[prefix]),prefix);
}
assert.equal(gate.classifyLedger({...gate.AFTER,ledger_count:482}),-1);
// No DB is used by this CLI control-flow assertion: successful readback must
// explicitly exit its branch rather than fall into the invalid-command guard.
const cliSource=readFileSync('scripts/private-clef-finance-release.mjs','utf8');
assert.match(cliSource,/console\.log\('Exact post-manifest, scope ACL, AI writer-only preserved; Clef OFF; finance empty'\);\s*return;\s*}\s*throw Error\('Invalid CLEF_FINANCE gate operation'\)/);
gate.verifyPreview(gate.FILES.join('\n'));
for(const list of ['',gate.FILES[0],gate.FILES[1],gate.FILES.slice().reverse().join('\n'),gate.FILES.join('\n')+'\n20261228031500_unrelated.sql'])assert.throws(()=>gate.verifyPreview(list));
const source='a'.repeat(40),p={id:'9',sha:source};
const run={id:9,head_sha:source,head_branch:gate.REFS.dryRun,path:gate.WORKFLOW,event:'workflow_dispatch',status:'completed',conclusion:'success',run_attempt:1,actor:{login:'owner'},triggering_actor:{login:'owner'}};
const jobs=apply=>({total_count:2,jobs:[{name:'Private CRM production database gate',conclusion:'success',steps:[{name:'Verify exact CLEF_FINANCE migration ledger',conclusion:'success'},{name:'Verify exact CLEF_FINANCE migration dry run',conclusion:'success'},{name:'Apply production migrations without seed',conclusion:apply}]},{name:'Private CRM encrypted backup transfer',conclusion:'skipped'}]});
gate.verifyDryRunEvidence(p,run,jobs('skipped'),'owner');
assert.throws(()=>gate.verifyDryRunEvidence({id:null,sha:null},run,jobs('skipped'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(p,{...run,run_attempt:2},jobs('skipped'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(p,run,jobs('success'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(p,run,{...jobs('skipped'),total_count:1},'owner'));
const workflow=readFileSync(gate.WORKFLOW,'utf8');
const guard=workflow.split('\n        run: |\n')[1].split('\n      - name: ')[0].replace(/^ {10}/gm,'');
const env={GITHUB_REF_NAME:gate.REFS.dryRun,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_REPOSITORY_OWNER:'owner',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:source,APPROVED_SHA:source,DEPLOY_REQUESTED:'false',DEPLOY_ENABLED:'true',APPROVAL_PHRASE:'',IMAGE_SNAPSHOT_ONLY:'false',CHECKIN_SNAPSHOT_ONLY:'false',ATTENTION_IMAGE_ONLY:'false',CLEF_FINANCE_ONLY:'true',DAY21_ONLY:'false',CALENDAR_T09_ONLY:'false',CLEF_FINANCE_APPLY_APPROVAL:'',T07_ONLY:'false',GEO_ONLY:'false',CHECKIN_APPLY_APPROVAL:'',ATTENTION_IMAGE_APPLY_APPROVAL:'',IMAGE_APPLY_APPROVED_SHA:''};
const passes=change=>spawnSync('bash',['-c',guard],{env:{...process.env,...env,...change}}).status===0;
assert.ok(passes({}));
for(const change of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_TRIGGERING_ACTOR:'other'},{DEPLOY_REQUESTED:'true'},
 {IMAGE_SNAPSHOT_ONLY:'true'},{CHECKIN_SNAPSHOT_ONLY:'true'},{ATTENTION_IMAGE_ONLY:'true'},{CLEF_FINANCE_ONLY:'false'},{GEO_ONLY:'true'},{T07_ONLY:'true'},{CALENDAR_T09_ONLY:'true'},{DAY21_ONLY:'true'}])assert.ok(!passes(change),JSON.stringify(change));
const apply={GITHUB_REF_NAME:gate.REFS.apply,DEPLOY_REQUESTED:'true',APPROVAL_PHRASE:'APPLY_CLEF_FINANCE_ORDERED_ONLY',CLEF_FINANCE_APPLY_APPROVAL:gate.approvalText(source)};
assert.ok(passes(apply));assert.ok(!passes({...apply,CLEF_FINANCE_APPLY_APPROVAL:''}));
console.log('Exact CLEF_FINANCE protected ledger/preview/owner dry-run and apply source gate PASS');
