// Focused pure boundary fixture for the exact one-file protected ARRIVAL gate.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import * as gate from './private-arrival-release.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const version=f=>f.split('_',1)[0];
const pin=JSON.parse(readFileSync(gate.DRY_PIN,'utf8'));
assert.ok((pin.id===null&&pin.sha===null)||(/^[1-9][0-9]{0,19}$/.test(pin.id??'')&&/^[0-9a-f]{40}$/.test(pin.sha??'')));
const basis=pin.sha??'HEAD';
if(basis!=='HEAD'){assert.match(basis,/^[0-9a-f]{40}$/);execFileSync('git',['merge-base','--is-ancestor',basis,'HEAD']);}
const files=execFileSync('git',['ls-tree','--name-only',basis+':supabase/migrations'],{encoding:'utf8'}).trim().split('\n').concat(CAPTION_HISTORY.file).sort();
const versions=files.map(version);
const ledger=n=>versions.map((v,i)=>`${v} | ${i<n?v:''} | t`).join('\n');
assert.deepEqual(gate.validateLedger(ledger(486),files),versions);
for(const n of [485,487])assert.throws(()=>gate.validateLedger(ledger(n),files));
assert.throws(()=>gate.validateLedger(ledger(486),[...files,'20261228031500_unrelated.sql']));
assert.equal(sha(versions.join(',')),gate.AFTER.ledger_sha256);
for(const p of gate.PREFIXES)assert.equal(sha(versions.slice(0,p.ledger_count).join(',')),p.ledger_sha256);
assert.equal(execFileSync('git',['rev-parse',basis+':supabase/migrations'],{encoding:'utf8'}).trim(),gate.TREE);
for(let i=0;i<gate.FILES.length;i++)assert.equal(sha(execFileSync('git',['show',basis+':supabase/migrations/'+gate.FILES[i]])),gate.SQL_SHA[i]);
assert.equal(sha(execFileSync('git',['show',basis+':supabase/function-manifest.tsv'])),gate.MANIFEST);
const before={unexpected_defaults:0,owner_members:0,tables:0,rls:0,table_owners:0,table_grants:0,table_policies:0,functions:0,function_owners:0,function_grants:0,resolver:0,resolver_grant:0,triggers:0,good_triggers:0};
const after={...before,tables:4,rls:4,table_owners:4,functions:14,function_owners:14,resolver:1,resolver_grant:1,triggers:8,good_triggers:8,settings:0,admissions:0,capabilities:0,capability_sessions:0,default_off:true};
gate.verifyArrivalState(before,0);gate.verifyArrivalState(after,1);
for(const change of [{unexpected_defaults:1},{owner_members:1},{table_grants:1},{table_policies:1},{function_grants:1},{tables:1}])
 assert.throws(()=>gate.verifyArrivalState({...before,...change},0));
for(const change of [{rls:3},{table_owners:3},{function_owners:13},{resolver_grant:0},{good_triggers:7},{settings:1},{admissions:1},{capabilities:1},{capability_sessions:1},{default_off:false}])
 assert.throws(()=>gate.verifyArrivalState({...after,...change},1));
assert.equal(gate.classifyLedger(gate.PRIOR),0);
assert.equal(gate.classifyLedger(gate.AFTER),1);
assert.equal(gate.classifyLedger({...gate.AFTER,ledger_count:488}),-1);
gate.verifyPreview(gate.FILES.join('\n'));
for(const list of ['',gate.FILES.join('\n')+'\n20261228031500_unrelated.sql'])assert.throws(()=>gate.verifyPreview(list));
const source='a'.repeat(40),p={id:'9',sha:source};
const run={id:9,head_sha:source,head_branch:gate.REFS.dryRun,path:gate.WORKFLOW,event:'workflow_dispatch',status:'completed',conclusion:'success',run_attempt:1,actor:{login:'owner'},triggering_actor:{login:'owner'}};
const jobs=apply=>({total_count:2,jobs:[{name:'Private CRM production database gate',conclusion:'success',steps:[{name:'Verify exact ARRIVAL migration ledger',conclusion:'success'},{name:'Verify exact ARRIVAL migration dry run',conclusion:'success'},{name:'Apply production migrations without seed',conclusion:apply}]},{name:'Private CRM encrypted backup transfer',conclusion:'skipped'}]});
gate.verifyDryRunEvidence(p,run,jobs('skipped'),'owner');
assert.throws(()=>gate.verifyDryRunEvidence({id:null,sha:null},run,jobs('skipped'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(p,{...run,run_attempt:2},jobs('skipped'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(p,run,jobs('success'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(p,run,{...jobs('skipped'),total_count:1},'owner'));
const workflow=readFileSync(gate.WORKFLOW,'utf8');
const guard=workflow.split('\n        run: |\n')[1].split('\n      - name: ')[0].replace(/^ {10}/gm,'');
const env={GITHUB_REF_NAME:gate.REFS.dryRun,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_REPOSITORY_OWNER:'owner',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:source,APPROVED_SHA:source,DEPLOY_REQUESTED:'false',DEPLOY_ENABLED:'true',APPROVAL_PHRASE:'',IMAGE_SNAPSHOT_ONLY:'false',CHECKIN_SNAPSHOT_ONLY:'false',ATTENTION_IMAGE_ONLY:'false',ARRIVAL_ONLY:'true',DAY30_ONLY:'false',DAY21_ONLY:'false',CLEF_GOALS_PAID_ONLY:'false',CLEF_FINANCE_ONLY:'false',CALENDAR_T09_ONLY:'false',ARRIVAL_APPLY_APPROVAL:'',T07_ONLY:'false',GEO_ONLY:'false',CHECKIN_APPLY_APPROVAL:'',ATTENTION_IMAGE_APPLY_APPROVAL:'',IMAGE_APPLY_APPROVED_SHA:''};
const passes=change=>spawnSync('bash',['-c',guard],{env:{...process.env,...env,...change}}).status===0;
assert.ok(passes({}));
for(const change of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_TRIGGERING_ACTOR:'other'},{DEPLOY_REQUESTED:'true'},
 {IMAGE_SNAPSHOT_ONLY:'true'},{CHECKIN_SNAPSHOT_ONLY:'true'},{ATTENTION_IMAGE_ONLY:'true'},{ARRIVAL_ONLY:'false'},{DAY30_ONLY:'true'},{DAY21_ONLY:'true'},{GEO_ONLY:'true'},{T07_ONLY:'true'},{CALENDAR_T09_ONLY:'true'},{CLEF_FINANCE_ONLY:'true'},{CLEF_GOALS_PAID_ONLY:'true'}])assert.ok(!passes(change),JSON.stringify(change));
const apply={GITHUB_REF_NAME:gate.REFS.apply,DEPLOY_REQUESTED:'true',APPROVAL_PHRASE:'APPLY_ARRIVAL_ONLY',ARRIVAL_APPLY_APPROVAL:gate.approvalText(source)};
assert.ok(passes(apply));assert.ok(!passes({...apply,ARRIVAL_APPLY_APPROVAL:''}));
console.log('Exact ARRIVAL protected ledger/preview/owner dry-run and apply source gate PASS');
