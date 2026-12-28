// One focused offline gate fixture. No real credentials, database or provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CAPTION_HISTORY } from './verify-today-db-release.mjs';
import * as gate from './private-attention-image-batch.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const version=f=>f.split('_',1)[0];
// The approved batch is immutable history. Once its dry-run source is pinned,
// exercise that exact archived tree instead of mistaking later migrations for
// pending members of the old three-file release. Actual gate still rejects them.
const frozen=JSON.parse(readFileSync(gate.DRY_PIN,'utf8')).sha;
const basis=frozen??'HEAD';
assert.ok(basis==='HEAD'||/^[0-9a-f]{40}$/.test(basis));
if(basis!=='HEAD')execFileSync('git',['merge-base','--is-ancestor',basis,'HEAD']);
const names=ref=>execFileSync('git',['ls-tree','--name-only',ref+':supabase/migrations'],{encoding:'utf8'}).trim().split('\n').concat(CAPTION_HISTORY.file).sort();
const files=names(basis), current=names('HEAD');
assert.deepEqual(current.filter(f=>version(f)<=version(gate.FILES.at(-1))),files);
const versions=files.map(version);
const ledger=(n)=>versions.map((v,i)=>`${v} | ${i<n?v:''} | t`).join('\n');
assert.deepEqual(gate.validateLedger(ledger(470),files),versions);
if(current.length!==files.length)assert.throws(()=>gate.validateLedger(ledger(470),current));
for(const n of [469,471,472,473])assert.throws(()=>gate.validateLedger(ledger(n),files));
assert.throws(()=>gate.validateLedger(ledger(470),[...files,'20261227110000_unrelated.sql']));
const row=n=>({ledger_count:n,ledger_head:versions[n-1],ledger_sha256:sha(versions.slice(0,n).join(','))});
for(let n=470;n<=473;n++)assert.equal(gate.classifyLedger(row(n),versions),n-470);
assert.equal(gate.classifyLedger({...row(472),ledger_sha256:'0'.repeat(64)},versions),-1);
gate.verifyPreview(gate.FILES.join('\n'));
for(const invalid of [gate.FILES.slice(0,-1),[...gate.FILES,'20261227110000_unrelated.sql'],[...gate.FILES].reverse()])assert.throws(()=>gate.verifyPreview(invalid.join('\n')));
assert.throws(()=>gate.checkedSourcePin({migrations_tree:null,manifest_sha256:null,sql_sha256:{}}));
const source=gate.checkedSourcePin(JSON.parse(readFileSync(gate.SOURCE_PIN,'utf8')));
assert.equal(source.migrations_tree,execFileSync('git',['rev-parse',basis+':supabase/migrations'],{encoding:'utf8'}).trim());
assert.equal(source.manifest_sha256,sha(execFileSync('git',['show',basis+':supabase/function-manifest.tsv'])));
for(const f of gate.FILES){
 assert.equal(source.sql_sha256[f],sha(execFileSync('git',['show',basis+':supabase/migrations/'+f])));
 assert.equal(source.sql_sha256[f],sha(execFileSync('git',['show','HEAD:supabase/migrations/'+f])));
}
for(const f of ['scripts/private-crm-encrypted-backup.py','scripts/private-crm-local-restore.py']){
 const code=execFileSync('git',['show',basis+':'+f],{encoding:'utf8'});for(const v of Object.values(gate.PRIOR))assert.ok(code.includes(String(v)),f);
}
const sourceSha='a'.repeat(40), pin={id:'9',sha:sourceSha};
const run={id:9,head_sha:sourceSha,head_branch:gate.REFS.dryRun,path:gate.WORKFLOW,event:'workflow_dispatch',status:'completed',conclusion:'success',run_attempt:1,actor:{login:'owner'},triggering_actor:{login:'owner'}};
const jobs=apply=>({jobs:[{name:'Private CRM production database gate',conclusion:'success',steps:[{name:'Verify exact attention image batch ledger',conclusion:'success'},{name:'Verify exact attention image batch dry run',conclusion:'success'},{name:'Apply production migrations without seed',conclusion:apply}]}]});
gate.verifyDryRunEvidence(pin,run,jobs('skipped'),'owner');
assert.throws(()=>gate.verifyDryRunEvidence({id:null,sha:null},run,jobs('skipped'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(pin,{...run,run_attempt:2},jobs('skipped'),'owner'));
assert.throws(()=>gate.verifyDryRunEvidence(pin,run,jobs('success'),'owner'));
const workflow=readFileSync(gate.WORKFLOW,'utf8');
const guard=workflow.split('\n        run: |\n')[1].split('\n      - name: ')[0].replace(/^ {10}/gm,'');
const env={GITHUB_REF_NAME:gate.REFS.dryRun,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_REPOSITORY_OWNER:'owner',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sourceSha,APPROVED_SHA:sourceSha,DEPLOY_REQUESTED:'false',DEPLOY_ENABLED:'true',APPROVAL_PHRASE:'',IMAGE_SNAPSHOT_ONLY:'false',CHECKIN_SNAPSHOT_ONLY:'false',ATTENTION_IMAGE_ONLY:'true',CHECKIN_APPLY_APPROVAL:'',ATTENTION_IMAGE_APPLY_APPROVAL:'',IMAGE_APPLY_APPROVED_SHA:''};
const passes=change=>spawnSync('bash',['-c',guard],{env:{...process.env,...env,...change}}).status===0;
assert.ok(passes({}));
for(const change of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_TRIGGERING_ACTOR:'other'},{DEPLOY_REQUESTED:'true'},{IMAGE_SNAPSHOT_ONLY:'true'},{CHECKIN_SNAPSHOT_ONLY:'true'},{ATTENTION_IMAGE_ONLY:'false'}])assert.ok(!passes(change),JSON.stringify(change));
const apply={GITHUB_REF_NAME:gate.REFS.apply,DEPLOY_REQUESTED:'true',APPROVAL_PHRASE:'APPLY_ATTENTION_IMAGE_ORDERED_BATCH_ONLY',ATTENTION_IMAGE_APPLY_APPROVAL:gate.approvalText(sourceSha,source)};
assert.ok(passes(apply));assert.ok(!passes({...apply,ATTENTION_IMAGE_APPLY_APPROVAL:''}));
console.log('Exact ordered attention/image batch source, prefix, backup, dry-run and owner gate PASS');
