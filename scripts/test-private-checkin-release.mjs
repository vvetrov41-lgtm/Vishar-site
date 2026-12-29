// Synthetic only: no network, no database, no git history, no real keys.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gate from './private-checkin-release.mjs';
import { LOGICAL_BACKUP, LOCAL_BACKUP_SCRIPT_PATHS, DRY_RUN, canonicalBackupJson, verifyLogicalBackupEvidence }
  from './private-image-apply-gate.mjs';
import { CAPTION_HISTORY, IMAGE_APPLIED_SHA256 } from './verify-today-db-release.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const versions = [...readdirSync('supabase/migrations').filter(f => f !== CAPTION_HISTORY.file
  && f.split('_', 1)[0] <= '20261225120000'), CAPTION_HISTORY.file].map(f => f.split('_', 1)[0]).sort();

// Historical immutable check-in stage: its prior ledger is the image pin plus the image migration.
// The current backup producer pin advances independently after an applied stage.
assert.equal(hash(versions.slice(0, 468).join(',')), IMAGE_APPLIED_SHA256);
assert.equal(hash(versions.slice(0, 469).join(',')), gate.PRIOR_LEDGER.ledger_sha256);
assert.equal(LOGICAL_BACKUP.ledger_count, 468, 'the image pin is unchanged');
assert.deepEqual(gate.PRIOR_LEDGER, {
  ledger_count: 469,
  ledger_head: '20261223084100',
  ledger_sha256: '18f4b490841859ffe2176ffe84148d78e33bc9b03c67f98e1c4dc76b3db47766',
});
assert.equal(hash(readFileSync('supabase/migrations/' + gate.MIGRATION)), gate.MIGRATION_SHA256);
assert.match(readFileSync('supabase/migrations/' + gate.MIGRATION, 'utf8'), /do not apply this to production/i);

// Ledger: only this file may be pending, the AI evidence stays behind it.
const files = [...versions.map(v => v + '_x.sql')];
const listing = (list, applied) => list.map((v, i) => v + ' | ' + (i < applied ? v : '') + ' | t').join('\n');
gate.validateLedger(listing(versions, 469), files);
for (const applied of [468, 470, 471]) assert.throws(() => gate.validateLedger(listing(versions, applied), files), /ledger/);
assert.throws(() => gate.validateLedger(listing(versions.slice(0, -1), 469), files.slice(0, -1)), /ledger/);
assert.throws(() => gate.validateLedger(listing(versions.map(v => v === '20261214090117' ? '20261214090118' : v), 469), files), /ledger/);

// The recorded approval names this file, its bytes and one commit.
const source = 'a'.repeat(40);
gate.verifyApproval(gate.approvalText(source), source);
for (const recorded of [undefined, '', 'true', source, gate.approvalText('b'.repeat(40)),
  gate.approvalText(source).replace(gate.VERSION, '20261225120000'), gate.approvalText(source) + ' ']) {
  assert.throws(() => gate.verifyApproval(recorded, source), /owner approval/);
}

// Unpinned apply must always fail closed, independently of the committed pin.
const committed = JSON.parse(readFileSync(gate.DRY_RUN_PIN, 'utf8'));
assert.deepEqual(Object.keys(committed).sort(), ['id', 'sha']);
assert.ok((committed.id === null && committed.sha === null) ||
  (typeof committed.id === 'string' && /^[1-9][0-9]{0,19}$/.test(committed.id) &&
   typeof committed.sha === 'string' && /^[0-9a-f]{40}$/.test(committed.sha)));
assert.throws(() => gate.verifyDryRunEvidence({ id: null, sha: null }, {}, {}, 'owner'), /No protected dry run/);
const pin = { id: '9', sha: source };
const run = { id: 9, head_sha: source, head_branch: gate.REFS.dryRun, path: gate.WORKFLOW, event: 'workflow_dispatch',
  status: 'completed', conclusion: 'success', run_attempt: 1, actor: { login: 'owner' }, triggering_actor: { login: 'owner' } };
const jobs = (apply = 'skipped', stage = 'success') => ({ jobs: [{ name: DRY_RUN.job, conclusion: 'success', steps: [
  { name: 'Materialize the check-in stage', conclusion: stage },
  { name: 'Dry-run production migrations without seed', conclusion: 'success' },
  { name: 'Apply production migrations without seed', conclusion: apply }] }] });
gate.verifyDryRunEvidence(pin, run, jobs(), 'owner');
for (const change of [{ head_sha: 'b'.repeat(40) }, { head_branch: gate.REFS.apply }, { run_attempt: 2 }, { conclusion: 'failure' }]) {
  assert.throws(() => gate.verifyDryRunEvidence(pin, { ...run, ...change }, jobs(), 'owner'), /owner dispatch/);
}
assert.throws(() => gate.verifyDryRunEvidence(pin, run, jobs('success'), 'owner'), /not a check-in dry run/);
assert.throws(() => gate.verifyDryRunEvidence(pin, run, jobs('skipped', 'skipped'), 'owner'), /not a check-in dry run/);
assert.ok(!gate.UNCHANGED.includes(gate.DRY_RUN_PIN) && gate.UNCHANGED.includes(gate.WORKFLOW));

const clean = { grantees: [], effective: [], sequence_grantees: [], sequence_effective: [], table_grants: 0, members: [], enabled_fences: 0 };
const before = { applied: 469, head: '20261223084100', recorded: false, functions: 0, tables: 0, disabled_fences: 0,
  sequences: 0, sequence_owners: [], owners: [], default_grantees: [], ...clean };
const after = { applied: 470, head: gate.VERSION, recorded: true, functions: 13, tables: 6, disabled_fences: 5,
  sequences: 1, sequence_owners: ['postgres'], owners: ['postgres'], ...clean };
gate.verifyState('preflight', [before]);
gate.verifyState('readback', [after]);
assert.throws(() => gate.verifyState('preflight', [{ ...before, default_grantees: ['x'] }]), /default_grantees/);
assert.throws(() => gate.verifyState('preflight', [{ ...before, sequences: 1 }]), /sequences/);
for (const change of [{ effective: ['authenticated'] }, { applied: 471 }, { enabled_fences: 1 }, { table_grants: 1 },
  { sequences: 0 }, { sequence_owners: ['x'] }, { sequence_grantees: ['x'] }, { sequence_effective: ['anon'] }]) {
  assert.throws(() => gate.verifyState('readback', [{ ...after, ...change }]), new RegExp(Object.keys(change)[0]));
  assert.equal(gate.classify([{ ...after, ...change }]), 'inconsistent');
}
assert.equal(gate.classify([before]), 'absent');
assert.equal(gate.classify([after]), 'committed');
gate.verifyGate([{ enabled: false, epoch: 0 }]);
assert.throws(() => gate.verifyGate([{ enabled: true, epoch: 1 }]), /not dormant/);
assert.doesNotMatch(gate.STATE_QUERY + gate.GATE_QUERY, /\b(insert into|update\s+\w+\s+set|delete from|alter|drop|create|grant|revoke)\s/i);

// A real owner signature over a backup taken at 469 passes; the 468 one does not.
const temp = mkdtempSync(join(tmpdir(), 'vishar-test-checkin-'));
try {
  const key = join(temp, 'key');
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { stdio: 'ignore' });
  const sign = (name, bytes) => {
    const file = join(temp, name);
    writeFileSync(file, bytes, { mode: 0o600 });
    execFileSync('/usr/bin/ssh-keygen', ['-Y', 'sign', '-f', key, '-n', 'vishar-crm-backup-v1', file], { stdio: 'ignore' });
    return readFileSync(file + '.sig').toString('base64');
  };
  const git = (...args) => args[0] === 'rev-parse' ? Buffer.from(source + '\n') : Buffer.from(args[1].slice(41));
  const scripts = gate.backupScriptHashes(source, source, LOCAL_BACKUP_SCRIPT_PATHS, git);
  assert.throws(() => gate.backupScriptHashes('b'.repeat(40), source, LOCAL_BACKUP_SCRIPT_PATHS, git), /same approved/);
  const evidence = (ledger, name) => {
    const receipt = { version: 1, project_ref: LOGICAL_BACKUP.project, source_sha: source, local_run_id: 'a'.repeat(32), ...ledger,
      created_at: '2026-01-10T08:00:00Z', encrypted_sha256: 'b'.repeat(64), encrypted_bytes: 1, recipient_sha256: 'c'.repeat(64),
      backup_kind: LOGICAL_BACKUP.kind, schema_manifest_sha256: 'c'.repeat(64), aggregate_sha256: 'd'.repeat(64),
      platform_sha256: 'e'.repeat(64), pg_dump_version: 'pg_dump (PostgreSQL) 17.7', age_version: LOGICAL_BACKUP.ageVersion, ...scripts };
    const bytes = canonicalBackupJson(receipt);
    const proof = canonicalBackupJson({ version: 1, backup_receipt_sha256: hash(bytes), project_ref: receipt.project_ref,
      source_sha: source, local_run_id: receipt.local_run_id, encrypted_sha256: receipt.encrypted_sha256, ...ledger,
      schema_manifest_sha256: receipt.schema_manifest_sha256, aggregate_sha256: receipt.aggregate_sha256,
      platform_sha256: receipt.platform_sha256, completed_at: '2026-01-10T10:00:00Z', restore_exit_code: 0, isolated: true,
      pg_restore_version: 'pg_restore (PostgreSQL) 17.6', restore_image: LOGICAL_BACKUP.restoreImage,
      backup_script_sha256: scripts.backup_script_sha256, restore_script_sha256: scripts.restore_script_sha256 });
    return { selected: { run: receipt.local_run_id, source, receipt: hash(bytes) }, project: receipt.project_ref,
      scriptHashes: scripts, ledger: [ledger], pin: gate.PRIOR_LEDGER, receipt: bytes.toString('base64'),
      receiptSignature: sign(name + 'r', bytes), restoreProof: proof.toString('base64'),
      restoreSignature: sign(name + 'p', proof), restoreKey: readFileSync(key + '.pub', 'utf8').split(' ').slice(0, 2).join(' '),
      now: Date.parse('2026-01-10T12:00:00Z') };
  };
  const good = evidence({ ...gate.PRIOR_LEDGER }, 'good');
  verifyLogicalBackupEvidence(good);
  const stale = evidence({ ledger_count: 468, ledger_head: LOGICAL_BACKUP.ledger_head, ledger_sha256: LOGICAL_BACKUP.ledger_sha256 }, 'stale');
  assert.throws(() => verifyLogicalBackupEvidence(stale), /stale, mismatched/);
  assert.throws(() => verifyLogicalBackupEvidence({ ...good, ledger: stale.ledger }), /differs from current/);
  assert.throws(() => verifyLogicalBackupEvidence({ ...good, restoreSignature: good.receiptSignature }), /not verified/);
} finally { rmSync(temp, { recursive: true, force: true }); }

// Run the workflow's own first step: which ref, mode and approval get past it.
const workflow = readFileSync(gate.WORKFLOW, 'utf8');
const guard = workflow.split('\n        run: |\n')[1].split('\n      - name: ')[0].replace(/^ {10}/gm, '');
const base = { PATH: process.env.PATH, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_SHA: source, APPROVED_SHA: source,
  GITHUB_ACTOR: 'owner', GITHUB_TRIGGERING_ACTOR: 'owner', GITHUB_REPOSITORY_OWNER: 'owner', GITHUB_RUN_ATTEMPT: '1',
  GITHUB_REF_NAME: gate.REFS.apply, DEPLOY_REQUESTED: 'true', DEPLOY_ENABLED: 'true', IMAGE_SNAPSHOT_ONLY: 'false',
  CHECKIN_SNAPSHOT_ONLY: 'true', CHECKIN_APPLY_APPROVAL: gate.approvalText(source),
  APPROVAL_PHRASE: 'APPLY_CHECKIN_DORMANT_20261223102841_ONLY' };
const passes = change => spawnSync('bash', ['-c', guard], { env: { ...base, ...change }, encoding: 'utf8' }).status === 0;
const dry = { GITHUB_REF_NAME: gate.REFS.dryRun, DEPLOY_REQUESTED: 'false', APPROVAL_PHRASE: '', CHECKIN_APPLY_APPROVAL: '' };
assert.ok(passes({}), 'approved apply');
assert.ok(passes(dry), 'dry run');
for (const change of [{ CHECKIN_APPLY_APPROVAL: '' }, { CHECKIN_APPLY_APPROVAL: gate.approvalText('b'.repeat(40)) },
  { APPROVAL_PHRASE: 'DEPLOY_PRIVATE_CRM_DATABASE' }, { DEPLOY_ENABLED: 'false' }, { GITHUB_RUN_ATTEMPT: '2' },
  { GITHUB_ACTOR: 'other' }, { CHECKIN_SNAPSHOT_ONLY: 'false' }, { IMAGE_SNAPSHOT_ONLY: 'true' }, { APPROVED_SHA: 'b'.repeat(40) },
  { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF_NAME: 'release/private-crm-rc9999-backend-auth-today-database-only' },
  { GITHUB_REF_NAME: 'release/private-crm-rc1636-backend-auth-image-apply' }, { ...dry, DEPLOY_REQUESTED: 'true' },
  { ...dry, CHECKIN_SNAPSHOT_ONLY: 'false' }, { GITHUB_REF_NAME: 'release/private-crm-rc1589-backend-auth-checkin-other' }]) {
  assert.ok(!passes(change), JSON.stringify(change));
}
// The encrypted backup job refuses a mixed stage and backup request.
const backup = workflow.slice(workflow.indexOf('\n  backup-transfer:')).split('\n        run: |\n')[1]
  .split('\n      - name: ')[0].replace(/^ {10}/gm, '');
const transfer = change => spawnSync('bash', ['-c', backup], { env: { ...base, GITHUB_REPOSITORY: 'vvetrov41-lgtm/Vishar-site',
  GITHUB_REPOSITORY_OWNER: 'vvetrov41-lgtm', GITHUB_ACTOR: 'vvetrov41-lgtm', GITHUB_TRIGGERING_ACTOR: 'vvetrov41-lgtm',
  GITHUB_REF: 'refs/heads/release/private-crm-rc1636-backend-auth-image-backup', DEPLOY: 'false', SNAPSHOT: 'false',
  CHECKIN_SNAPSHOT: 'false', ATTENTION_IMAGE_ONLY: 'false', GEO_ONLY: 'false', T07_ONLY: 'false', CALENDAR_T09_ONLY: 'false', CLEF_FINANCE_ONLY: 'false', ARRIVAL_ONLY: 'false', PHOTO_CANARY_ONLY: 'false', DAY30_ONLY: 'false', DAY21_ONLY: 'false', CLEF_GOALS_PAID_ONLY: 'false', BACKUP_ONLY: 'true', PROBE_ONLY: 'false', PHRASE: 'BACKUP_PRIVATE_CRM_VPS_ONLY',
  BACKUP_APPROVED_SHA: source, BACKUP_ENABLED: 'true', ...change } }).status === 0;
assert.ok(transfer({}), 'ordinary backup');
assert.ok(!transfer({ CHECKIN_SNAPSHOT: 'true' }) && !transfer({ SNAPSHOT: 'true' }) && !transfer({ ATTENTION_IMAGE_ONLY: 'true' }) && !transfer({ GEO_ONLY: 'true' }) && !transfer({ T07_ONLY: 'true' }) && !transfer({ CALENDAR_T09_ONLY: 'true' }) && !transfer({ CLEF_FINANCE_ONLY: 'true' }) && !transfer({ ARRIVAL_ONLY: 'true' }) && !transfer({ PHOTO_CANARY_ONLY: 'true' }) && !transfer({ DAY30_ONLY: 'true' }) && !transfer({ DAY21_ONLY: 'true' }) && !transfer({ CLEF_GOALS_PAID_ONLY: 'true' }), 'mixed stage and backup');

console.log('Check-in 102841 release gate: exact stage, approval, backup and refs PASS');
