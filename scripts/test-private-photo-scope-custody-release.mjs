// Synthetic fixture for the PHOTO_SCOPE_CUSTODY stage: wrong ledger, mixed selector and
// a backup proof from another stage must all refuse. No network or database.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CAPTION_HISTORY} from './verify-today-db-release.mjs';
import * as gate from './private-photo-scope-custody-release.mjs';
import {LOGICAL_BACKUP,VPS_BACKUP,VPS_BACKUP_SCRIPT_PATHS,canonicalBackupJson,verifyVpsBackupEvidence} from './private-image-apply-gate.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const source='a'.repeat(40);

// Pin stays empty until a successful read-only run is reviewed.
const pin=JSON.parse(readFileSync(gate.DRY_PIN,'utf8'));
assert.ok((pin.id===null&&pin.sha===null)||(/^[1-9][0-9]{0,19}$/.test(pin.id)&&/^[0-9a-f]{40}$/.test(pin.sha)));
assert.throws(()=>gate.verifyDryRunEvidence({id:null,sha:null},{},{jobs:[]},'owner'),/No exact/);

// Exact 489 applied plus the one pending migration.
const basis=pin.sha??'HEAD';
const files=execFileSync('git',['ls-tree','--name-only',basis+':supabase/migrations']).toString().trim().split('\n').concat(CAPTION_HISTORY.file).sort();
assert.equal(sha(execFileSync('git',['show',basis+':supabase/migrations/'+gate.FILES[0]])),gate.SQL_SHA[0]);
const versions=files.map(f=>f.split('_',1)[0]);
for(const prefix of gate.PREFIXES)assert.equal(sha(versions.slice(0,prefix.ledger_count).join(',')),prefix.ledger_sha256);
const listing=applied=>versions.map((v,i)=>`${v} | ${i<applied?v:''} | x`).join('\n');
assert.equal(gate.validateLedger(listing(489),files).length,490);
for(const applied of [488,490])assert.throws(()=>gate.validateLedger(listing(applied),files),/Not exact/);
assert.equal(gate.classifyLedger(gate.PRIOR),0);
assert.equal(gate.classifyLedger({...gate.PRIOR,ledger_count:488}),-1);
assert.doesNotThrow(()=>gate.verifyPreview('Would push these migrations:\n • '+gate.FILES[0]));
assert.throws(()=>gate.verifyPreview(gate.FILES[0]+'\n20261228250000_other.sql'));

// The workflow guard: the exact stage passes, anything mixed refuses.
const workflow=readFileSync(gate.WORKFLOW,'utf8');
const guard=workflow.split('\n        run: |\n')[1].split('\n      - name: ')[0];
const base={GITHUB_SHA:source,GITHUB_REF_NAME:gate.REFS.apply,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',
  GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_REPOSITORY_OWNER:'owner',APPROVED_SHA:source,DEPLOY_REQUESTED:'true',
  APPROVAL_PHRASE:'APPLY_PHOTO_SCOPE_CUSTODY_ONLY',DEPLOY_ENABLED:'true',IMAGE_SNAPSHOT_ONLY:'false',PHOTO_SCOPE_CUSTODY_ONLY:'true',
  PHOTO_SCOPE_CUSTODY_APPLY_APPROVAL:gate.approvalText(source)};
const run=extra=>spawnSync('bash',['-c',guard],{env:{PATH:process.env.PATH,...base,...extra}}).status;
assert.equal(run({}),0,'exact apply');
assert.equal(run({GITHUB_REF_NAME:gate.REFS.dryRun,DEPLOY_REQUESTED:'false',APPROVAL_PHRASE:''}),0,'exact dry run');
for(const selector of ['CLEF_CONTEXT_ONLY','PHOTO_CANARY_ONLY','ARRIVAL_ONLY','DAY30_ONLY','DAY21_ONLY','CLEF_GOALS_PAID_ONLY','CLEF_FINANCE_ONLY',
  'CALENDAR_T09_ONLY','T07_ONLY','GEO_ONLY','ATTENTION_IMAGE_ONLY','CHECKIN_SNAPSHOT_ONLY','IMAGE_SNAPSHOT_ONLY'])
  assert.notEqual(run({[selector]:'true'}),0,selector+' mixed in');
for(const [name,extra] of Object.entries({'stage without its ref':{GITHUB_REF_NAME:'release/private-crm-rc1-backend-auth'},
  'ref without its stage':{PHOTO_SCOPE_CUSTODY_ONLY:'false'},'rerun':{GITHUB_RUN_ATTEMPT:'2'},'stale approval':{PHOTO_SCOPE_CUSTODY_APPLY_APPROVAL:gate.approvalText('b'.repeat(40))}}))
  assert.notEqual(run(extra),0,name);

// OFF controls: a re-enabled pilot, a new reservation or a stray grant refuse.
const state=n=>({pilot_off:true,reservations:6,owner_members:0,controls_sha256:'c'.repeat(64),tables:n,rls:n,table_owners:n,photo_closed:true,photo_permits:0,photo_events:0,
  table_grants:0,table_policies:0,private_functions:5*n,private_grants:0,wrappers:4*n,service_only_wrappers:4*n,triggers:2*n,all_triggers:2*n});
for(const prefix of [0,1])assert.doesNotThrow(()=>gate.verifyCustodyState(state(prefix),prefix));
for(const change of [{pilot_off:false},{reservations:7},{photo_closed:false},{photo_permits:1},{photo_events:1},{table_grants:1},{service_only_wrappers:2},{private_grants:1},{all_triggers:3}])
  assert.throws(()=>gate.verifyCustodyState({...state(1),...change},1));

// Signed backup proof: only this stage's receipt and proof are accepted.
const dir=mkdtempSync(join(tmpdir(),'photo-custody-backup-'));
try{
  const key=join(dir,'key');
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',key]);
  const publicKey=readFileSync(key+'.pub','utf8').trim().split(' ').slice(0,2).join(' ');
  const sign=bytes=>{const f=join(dir,'m');writeFileSync(f,bytes);rmSync(f+'.sig',{force:true});
    execFileSync('ssh-keygen',['-Y','sign','-f',key,'-n','vishar-crm-backup-v1',f],{stdio:'ignore'});return readFileSync(f+'.sig').toString('base64');};
  const scriptHashes=Object.fromEntries(Object.entries(VPS_BACKUP_SCRIPT_PATHS).map(([k,v])=>[k,sha(v)]));
  const runId='d'.repeat(32), workflowRun='123', digest='e'.repeat(64), now=new Date(Date.now()-60000).toISOString().replace(/\.\d+Z$/,'Z');
  const receiver=['version','transfer_nonce','encrypted_sha256','encrypted_bytes','received_at','receiver_script_sha256','upload_key_fingerprint_sha256','vps_host_key_sha256'];
  const proofFor=(ledger,stage)=>{
    const receipt={version:1,project_ref:LOGICAL_BACKUP.project,source_sha:source,local_run_id:runId,transfer_nonce:runId,
      backup_kind:VPS_BACKUP.kind,ledger_count:ledger.ledger_count,ledger_head:ledger.ledger_head,ledger_sha256:ledger.ledger_sha256,
      created_at:now,received_at:now,encrypted_sha256:digest,encrypted_bytes:2048,recipient_sha256:digest,schema_manifest_sha256:digest,
      aggregate_sha256:digest,platform_sha256:digest,...scriptHashes,backup_workflow_run_id:workflowRun,backup_workflow_run_attempt:1,
      backup_workflow_ref:'refs/heads/'+VPS_BACKUP.ref,backup_workflow_path:VPS_BACKUP.workflow,backup_workflow_head_sha:source,
      upload_key_fingerprint_sha256:digest,vps_host_key_sha256:digest,pg_dump_version:'pg_dump (PostgreSQL) 17.6',
      age_version:LOGICAL_BACKUP.ageVersion,...(stage?{stage}:{})};
    const side=Object.fromEntries(receiver.map(k=>[k,k==='version'?1:receipt[k]]));
    const inside=Object.fromEntries(Object.entries(receipt).filter(([k])=>!['encrypted_sha256','encrypted_bytes','received_at'].includes(k)));
    receipt.receiver_receipt_sha256=sha(canonicalBackupJson(side));receipt.runner_receipt_sha256=sha(canonicalBackupJson(inside));
    const bytes=canonicalBackupJson(receipt);
    const proof={version:1,backup_receipt_sha256:sha(bytes),completed_at:now,restore_exit_code:0,isolated:true,
      pg_restore_version:'pg_restore (PostgreSQL) 17.6',restore_image:LOGICAL_BACKUP.restoreImage,...(stage?{stage}:{})};
    for(const k of ['project_ref','source_sha','local_run_id','encrypted_sha256','ledger_count','ledger_head','ledger_sha256',
      'schema_manifest_sha256','aggregate_sha256','platform_sha256','backup_script_sha256','restore_script_sha256',
      'transfer_nonce','backup_workflow_run_id','receiver_receipt_sha256','runner_receipt_sha256','receiver_script_sha256','runner_script_sha256'])proof[k]=receipt[k];
    const proofBytes=canonicalBackupJson(proof);
    return {selected:{run:runId,workflowRun,source,receipt:sha(bytes),uploadKey:digest,hostKey:digest},project:LOGICAL_BACKUP.project,
      scriptHashes,receipt:bytes.toString('base64'),receiptSignature:sign(bytes),restoreProof:proofBytes.toString('base64'),
      restoreSignature:sign(proofBytes),restoreKey:publicKey,owner:'owner',repository:'vvetrov41-lgtm/Vishar-site',ledger:[{...ledger}],
      run:{id:123,head_sha:source,head_branch:VPS_BACKUP.ref,path:VPS_BACKUP.workflow,event:'workflow_dispatch',status:'completed',conclusion:'success',
        run_attempt:1,actor:{login:'owner'},triggering_actor:{login:'owner'},repository:{full_name:'vvetrov41-lgtm/Vishar-site'},
        head_repository:{full_name:'vvetrov41-lgtm/Vishar-site'},run_started_at:now,updated_at:now},
      jobs:{total_count:2,jobs:[{name:VPS_BACKUP.job,status:'completed',conclusion:'success',run_id:123,head_sha:source,steps:[{name:VPS_BACKUP.step,conclusion:'success'}]},
        {name:'Private CRM production database gate',status:'completed',conclusion:'skipped',steps:[]}]},artifacts:{total_count:0,artifacts:[]}};
  };
  const exact=proofFor(gate.PRIOR,'photo_scope_custody');
  assert.doesNotThrow(()=>verifyVpsBackupEvidence({...exact,pin:gate.BACKUP_PIN}),'fresh proof of this stage');
  assert.throws(()=>verifyVpsBackupEvidence({...proofFor(gate.PRIOR),pin:gate.BACKUP_PIN}),'proof without the stage');
  assert.throws(()=>verifyVpsBackupEvidence({...exact,pin:gate.PRIOR}),'stage proof offered to an unnamed release');
  const earlier={ledger_count:488,ledger_head:'20261228230000',ledger_sha256:'b9bca673d032781670f7a0e6685d6c12a46b7eb5e1c92dbb170bdaeedd83bcfa'};
  assert.throws(()=>verifyVpsBackupEvidence({...proofFor(earlier,'clef_context'),pin:gate.BACKUP_PIN}),'earlier ledger');
  assert.throws(()=>verifyVpsBackupEvidence({...exact,pin:gate.BACKUP_PIN,now:Date.now()+40*3600*1000}),'expired proof');
}finally{rmSync(dir,{recursive:true,force:true});}
console.log('PHOTO_SCOPE_CUSTODY gate: ledger, selector, OFF controls and stage-bound backup proof verified');
