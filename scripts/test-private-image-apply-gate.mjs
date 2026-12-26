import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DRY_RUN, UNCHANGED, STATE_QUERY, verifyDryRunEvidence, verifyUnchanged, verifyState,
  classify, verifyRecentBackup, verifyMigratorPaths, LOGICAL_BACKUP, LOCAL_BACKUP_SCRIPT_PATHS, canonicalBackupJson, verifyLogicalBackupEvidence, LOGICAL_LEDGER_QUERY, verifyBackupSource, verifySelectedBackup, VPS_BACKUP, VPS_BACKUP_SCRIPT_PATHS, verifyVpsBackupSource, verifyVpsBackupEvidence }
  from './private-image-apply-gate.mjs';

// Synthetic run metadata; no network, git history or Supabase.
const run = { id: Number(DRY_RUN.id), head_sha: DRY_RUN.sha, head_branch: DRY_RUN.ref, path: DRY_RUN.workflow,
  event: 'workflow_dispatch', status: 'completed', conclusion: 'success', actor: { login: 'owner' } };
const jobs = (dry = 'success', apply = 'skipped', conclusion = 'success') => ({ jobs: [{ name: DRY_RUN.job, conclusion,
  steps: [{ name: 'Dry-run production migrations without seed', conclusion: dry },
    { name: 'Apply production migrations without seed', conclusion: apply }] }] });
verifyDryRunEvidence(run, jobs(), 'owner');
for (const change of [{ id: 1 }, { head_sha: 'a'.repeat(40) }, { head_branch: 'x' }, { path: 'x' },
  { event: 'push' }, { status: 'in_progress' }, { conclusion: 'failure' }, { actor: { login: 'someone' } }]) {
  assert.throws(() => verifyDryRunEvidence({ ...run, ...change }, jobs(), 'owner'), /owner dispatch/);
}
assert.throws(() => verifyDryRunEvidence(run, jobs('failure'), 'owner'), /not a dry run/);
assert.throws(() => verifyDryRunEvidence(run, jobs('success', 'success'), 'owner'), /not a dry run/);
assert.throws(() => verifyDryRunEvidence(run, jobs('success', 'skipped', 'failure'), 'owner'), /gate job/);

const calls = [];
verifyUnchanged((...args) => calls.push(args));
assert.deepEqual(calls[1], ['diff', '--quiet', DRY_RUN.sha, 'HEAD', '--', ...UNCHANGED]);
assert.ok(UNCHANGED.includes('supabase/migrations') && UNCHANGED.includes('supabase/function-manifest.tsv'));

const clean = { grantees: [], effective: [], default_grantees: [], members: [], gpt_owners: ['postgres'] };
const before = { applied: 468, head: '20261221083000', recorded: false, functions: 0, image_owners: [], ...clean };
const after = { applied: 469, head: '20261223084100', recorded: true, functions: 2, image_owners: ['postgres'], ...clean };
verifyState('preflight', [before]);
verifyState('readback', [after]);
assert.throws(() => verifyState('preflight', [after]), /applied/);
assert.throws(() => verifyState('readback', []), /Unexpected/);
for (const [phase, row, change] of [
  ['preflight', before, { functions: 1 }], ['preflight', before, { recorded: true }],
  ['preflight', before, { default_grantees: ['dashboard_user'] }], ['preflight', before, { members: ['authenticator'] }],
  ['preflight', before, { gpt_owners: ['supabase_admin'] }], ['readback', after, { applied: 470 }],
  ['readback', after, { grantees: ['PUBLIC'] }], ['readback', after, { effective: ['authenticated'] }],
  ['readback', after, { image_owners: ['supabase_admin'] }],
]) assert.throws(() => verifyState(phase, [{ ...row, ...change }]), new RegExp(Object.keys(change)[0]));

assert.equal(classify([before]), 'absent');
assert.equal(classify([after]), 'committed');
for (const row of [{ ...before, functions: 2 }, { ...before, head: '20261223102841' }, { ...before, head: null },
  { ...after, recorded: false }, { ...after, functions: 0 }, { ...after, effective: ['anon'] },
  { ...after, members: ['authenticator'] }, { ...after, gpt_owners: ['supabase_admin'] },
  { ...after, image_owners: ['postgres', 'other'] }, { ...after, grantees: undefined }, {}]) {
  assert.equal(classify([row]), 'inconsistent', JSON.stringify(row));
}
for (const rows of [undefined, null, [], [before, before], { message: 'x' }]) {
  assert.equal(classify(rows), 'inconsistent');
}

const ref = 'a'.repeat(20);
const url = user => `postgresql://${user}:[YOUR-PASSWORD]@aws-0-eu-west-2.pooler.supabase.com:5432/postgres`;
const pooler = user => [{ database_type: 'PRIMARY', connection_string: url(user) }];
verifyMigratorPaths(url(`postgres.${ref}`), pooler(`postgres.${ref}`), ref);
verifyMigratorPaths(null, pooler('postgres'), ref);
for (const user of [`cli_login_postgres.${ref}`, `postgres.${'b'.repeat(20)}`, `postgres_x.${ref}`, '']) {
  assert.throws(() => verifyMigratorPaths(url(user), pooler(`postgres.${ref}`), ref), /not the postgres role/);
  assert.throws(() => verifyMigratorPaths(null, pooler(user), ref), /not the postgres role/);
}
assert.throws(() => verifyMigratorPaths('not a url secret', pooler('postgres'), ref),
  error => !error.message.includes('secret'));
for (const body of [[], {}, [{ database_type: 'READ_REPLICA', connection_string: url('postgres') }]]) {
  assert.throws(() => verifyMigratorPaths(null, body, ref), /pooler/);
}

const now = Date.parse('2026-01-10T12:00:00Z');
const backup = (status, inserted_at) => ({ pitr_enabled: false, backups: [{ status, inserted_at }] });
verifyRecentBackup(backup('COMPLETED', '2026-01-10T01:00:00Z'), now);
verifyRecentBackup({ pitr_enabled: true, backups: [],
  physical_backup_data: { latest_physical_backup_date_unix: now / 1000 - 3600 } }, now);
for (const body of [backup('FAILED', '2026-01-10T01:00:00Z'), backup('COMPLETED', '2026-01-08T01:00:00Z'),
  backup('COMPLETED', '2026-01-11T01:00:00Z'), { backups: [] }, {},
  { pitr_enabled: false, physical_backup_data: { latest_physical_backup_date_unix: now / 1000 } }]) {
  assert.throws(() => verifyRecentBackup(body, now), /backup/);
}
assert.doesNotMatch(STATE_QUERY, /\b(insert|update|delete|alter|drop|create|grant|revoke)\s/i);
// One targeted local logical-backup regression, both real ephemeral SSH signatures.
// No production credentials, files, remote calls, or database access.
{
  const cfg = LOGICAL_BACKUP, localRunId = 'a'.repeat(32), source = 'a'.repeat(40);
  const temp = mkdtempSync(join(tmpdir(), 'vishar-test-local-restore-'));
  try {
    const key = join(temp, 'test-key');
    execFileSync('/usr/bin/ssh-keygen', ['-q','-t','ed25519','-N','','-f',key], { stdio: 'ignore' });
    const restoreKey = readFileSync(key + '.pub','utf8').trim().split(' ').slice(0,2).join(' ');
    const hash = b => createHash('sha256').update(b).digest('hex');
    const ledger = { ledger_count:cfg.ledger_count, ledger_head:cfg.ledger_head, ledger_sha256:cfg.ledger_sha256 };
    const scriptHashes = Object.fromEntries(Object.entries(LOCAL_BACKUP_SCRIPT_PATHS).map(([k,v]) => [k,hash(Buffer.from(v))]));
    const git = (...args) => args[0] === 'rev-parse' ? Buffer.from(source+'\n') : args[0] === 'show'
      ? Buffer.from(args[1].slice(source.length+1)) : Buffer.alloc(0);
    assert.deepEqual(verifyBackupSource(source,source,git),scriptHashes);
    assert.throws(() => verifyBackupSource('b'.repeat(40),source,git),/same approved canonical/);
    const receipt = { version:1, project_ref:cfg.project, source_sha:source, local_run_id:localRunId,
      ...ledger, created_at:'2026-01-10T08:00:00Z', encrypted_sha256:'b'.repeat(64),
      encrypted_bytes:100, recipient_sha256:'a'.repeat(64), backup_kind:cfg.kind,
      schema_manifest_sha256:'c'.repeat(64), aggregate_sha256:'d'.repeat(64), platform_sha256:'e'.repeat(64),
      pg_dump_version:'pg_dump (PostgreSQL) 17.7', age_version:cfg.ageVersion, ...scriptHashes };
    const receiptBytes = canonicalBackupJson(receipt), receiptSha = hash(receiptBytes);
    const proof = { version:1, backup_receipt_sha256:receiptSha, project_ref:cfg.project, source_sha:source,
      local_run_id:localRunId, encrypted_sha256:receipt.encrypted_sha256, ...ledger, schema_manifest_sha256:receipt.schema_manifest_sha256,
      aggregate_sha256:receipt.aggregate_sha256, platform_sha256:receipt.platform_sha256, completed_at:'2026-01-10T10:00:00Z',
      restore_exit_code:0, isolated:true, pg_restore_version:'pg_restore (PostgreSQL) 17.6',
      restore_image:cfg.restoreImage, backup_script_sha256:scriptHashes.backup_script_sha256, restore_script_sha256:scriptHashes.restore_script_sha256 };
    const proofBytes = canonicalBackupJson(proof);
    const sign = (file, bytes) => {
      writeFileSync(file,bytes,{mode:0o600});
      execFileSync('/usr/bin/ssh-keygen',['-Y','sign','-f',key,'-n','vishar-crm-backup-v1',file],{stdio:'ignore'});
      return readFileSync(file+'.sig').toString('base64');
    };
    const receiptSignature = sign(join(temp,'receipt'),receiptBytes), restoreSignature = sign(join(temp,'proof'),proofBytes);
    const args = {selected:{run:localRunId,source,receipt:receiptSha},project:cfg.project,scriptHashes,ledger:[ledger],
      receipt:receiptBytes.toString('base64'),receiptSignature,restoreProof:proofBytes.toString('base64'),
      restoreSignature,restoreKey,now:Date.parse('2026-01-10T12:00:00Z')};
    verifyLogicalBackupEvidence(args);
    for (const changed of [
      {selected:{...args.selected,source:'0'.repeat(40)}}, {selected:{...args.selected,run:'b'.repeat(32)}},
      {selected:{...args.selected,receipt:'0'.repeat(64)}},
      {scriptHashes:{...scriptHashes,backup_script_sha256:'0'.repeat(64)}}, {receiptSignature:restoreSignature},
      {restoreProof:canonicalBackupJson({...proof,completed_at:'2026-01-10T10:01:00Z'}).toString('base64')},
      {restoreProof:canonicalBackupJson({...proof,restore_exit_code:1}).toString('base64')},
      {restoreSignature:receiptSignature}, {ledger:[{...ledger,ledger_sha256:'0'.repeat(64)}]},
      {now:Date.parse('2026-01-12T12:00:00Z')}
    ]) assert.throws(() => verifyLogicalBackupEvidence({...args,...changed}));

    // VPS successor of the same fixture: use the SAME ephemeral owner key,
    // exact protected run/receiver fingerprints and independent receipt hashes.
    const vpsScripts = Object.fromEntries(Object.entries(VPS_BACKUP_SCRIPT_PATHS).map(([k,v]) => [k,hash(Buffer.from(v))]));
    assert.deepEqual(verifyVpsBackupSource(source,source,git),vpsScripts);
    const workflowRun = '123', hostKey = '1'.repeat(64), uploadKey = '2'.repeat(64);
    const vpsReceipt = {...receipt,...vpsScripts,backup_kind:VPS_BACKUP.kind,transfer_nonce:localRunId,
      backup_workflow_run_id:workflowRun,backup_workflow_run_attempt:1,backup_workflow_ref:'refs/heads/'+VPS_BACKUP.ref,
      backup_workflow_path:VPS_BACKUP.workflow,backup_workflow_head_sha:source,upload_key_fingerprint_sha256:uploadKey,
      vps_host_key_sha256:hostKey,received_at:'2026-01-10T08:10:00Z'};
    const sidecarKeys = ['version','transfer_nonce','encrypted_sha256','encrypted_bytes','received_at','receiver_script_sha256',
      'upload_key_fingerprint_sha256','vps_host_key_sha256'];
    vpsReceipt.receiver_receipt_sha256 = hash(canonicalBackupJson(Object.fromEntries(sidecarKeys.map(k=>[k,vpsReceipt[k]]))));
    const runnerExcluded = new Set(['encrypted_sha256','encrypted_bytes','received_at','receiver_receipt_sha256','runner_receipt_sha256']);
    vpsReceipt.runner_receipt_sha256 = hash(canonicalBackupJson(Object.fromEntries(Object.entries(vpsReceipt).filter(([k])=>!runnerExcluded.has(k)))));
    const vpsBytes=canonicalBackupJson(vpsReceipt), vpsHash=hash(vpsBytes);
    const vpsProof={...proof,backup_receipt_sha256:vpsHash,transfer_nonce:localRunId,backup_workflow_run_id:workflowRun,
      receiver_receipt_sha256:vpsReceipt.receiver_receipt_sha256,runner_receipt_sha256:vpsReceipt.runner_receipt_sha256,
      receiver_script_sha256:vpsScripts.receiver_script_sha256,runner_script_sha256:vpsScripts.runner_script_sha256};
    const vpsProofBytes=canonicalBackupJson(vpsProof);
    const repo='vvetrov41-lgtm/Vishar-site';
    const run={id:123,run_attempt:1,head_sha:source,head_branch:VPS_BACKUP.ref,path:VPS_BACKUP.workflow,event:'workflow_dispatch',
      status:'completed',conclusion:'success',actor:{login:'owner'},triggering_actor:{login:'owner'},repository:{full_name:repo},
      head_repository:{full_name:repo},run_started_at:'2026-01-10T07:55:00Z',updated_at:'2026-01-10T08:15:00Z'};
    const jobs={total_count:2,jobs:[{name:DRY_RUN.job,status:'completed',conclusion:'skipped'},
      {name:VPS_BACKUP.job,status:'completed',conclusion:'success',run_id:123,head_sha:source,steps:[{name:VPS_BACKUP.step,conclusion:'success'}]}]};
    const vpsArgs={...args,selected:{run:localRunId,source,receipt:vpsHash,workflowRun,hostKey,uploadKey},scriptHashes:vpsScripts,
      receipt:vpsBytes.toString('base64'),receiptSignature:sign(join(temp,'vps-receipt'),vpsBytes),
      restoreProof:vpsProofBytes.toString('base64'),restoreSignature:sign(join(temp,'vps-proof'),vpsProofBytes),
      run,jobs,artifacts:{total_count:0,artifacts:[]},owner:'owner',repository:repo};
    verifyVpsBackupEvidence(vpsArgs);
    for(const changed of [
      {run:{...run,run_attempt:2}},{run:{...run,head_sha:'b'.repeat(40)}},{run:{...run,conclusion:'failure'}},
      {jobs:{...jobs,jobs:[{...jobs.jobs[0],conclusion:'success'},jobs.jobs[1]]}},
      {jobs:{...jobs,jobs:[jobs.jobs[0],{...jobs.jobs[1],steps:[{name:VPS_BACKUP.step,conclusion:'failure'}]}]}},
      {artifacts:{total_count:1,artifacts:[{}]}},
      {selected:{...vpsArgs.selected,uploadKey:'0'.repeat(64)}},{selected:{...vpsArgs.selected,hostKey:'0'.repeat(64)}},
      {scriptHashes:{...vpsScripts,receiver_script_sha256:'0'.repeat(64)}},
      {restoreSignature:vpsArgs.receiptSignature},{ledger:[{...ledger,ledger_sha256:'0'.repeat(64)}]},
      {now:Date.parse('2026-01-12T12:00:00Z')}
    ]) assert.throws(()=>verifyVpsBackupEvidence({...vpsArgs,...changed}));
    // Even an owner-signed receipt that substitutes the receiver sidecar digest
    // cannot satisfy the canonical transport binding.
    const wrongReceipt=canonicalBackupJson({...vpsReceipt,receiver_receipt_sha256:'0'.repeat(64)});
    assert.throws(()=>verifyVpsBackupEvidence({...vpsArgs,selected:{...vpsArgs.selected,receipt:hash(wrongReceipt)},
      receipt:wrongReceipt.toString('base64'),receiptSignature:sign(join(temp,'wrong-receipt'),wrongReceipt)}),/receiver or encrypted runner receipt/);
    assert.doesNotMatch(LOGICAL_LEDGER_QUERY, /\b(insert|update|delete|alter|drop|create|grant|revoke)\s/i);
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
// Exercise the actual CLI preflight branch without any credentials or network.
// Unknown and local modes must fail before the managed API path; a local error
// must never trigger the managed fallback.
{
  const calls = [];
  const managed = async () => { calls.push('managed'); };
  const local = async () => { calls.push('local'); throw new Error('local failure'); };
  const vps = async () => { calls.push('vps'); throw new Error('vps failure'); };
  for (const mode of [undefined, '', 'managed']) await verifySelectedBackup(mode, managed, local, vps);
  await assert.rejects(verifySelectedBackup('local-logical', managed, local, vps), /local failure/);
  await assert.rejects(verifySelectedBackup('vps-logical', managed, local, vps), /vps failure/);
  await assert.rejects(verifySelectedBackup('logical', managed, local, vps), /Unknown protected/);
  assert.deepEqual(calls, ['managed','managed','managed','local','vps']);
  const entry = fileURLToPath(new URL('./private-image-apply-gate.mjs', import.meta.url));
  for (const [mode, error] of [
    ['logical', /Unknown protected image backup mode/],
    ['local-logical', /Local logical backup is only admitted/],
    ['vps-logical', /VPS logical backup is only admitted/]
  ]) {
    const result = spawnSync(process.execPath, [entry, '--preflight'], {
      env: { IMAGE_BACKUP_MODE: mode }, encoding: 'utf8', timeout: 5000
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
    assert.doesNotMatch(result.stderr, /SUPABASE_ACCESS_TOKEN and PROJECT_REF are required/);
  }
}
console.log('Private image apply gate checks passed');
