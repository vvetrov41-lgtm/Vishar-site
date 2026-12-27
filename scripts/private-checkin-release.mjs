#!/usr/bin/env node
// The one protected release of 20261223102841 (dormant check-in cancellation,
// #1589). 20261225120000 is moved aside and never reaches this stage.
// Read-only towards production: the only write is the workflow's `db push`.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { LOGICAL_BACKUP, LOCAL_BACKUP_SCRIPT_PATHS, VPS_BACKUP, VPS_BACKUP_SCRIPT_PATHS, DRY_RUN as IMAGE_DRY_RUN,
  LOGICAL_LEDGER_QUERY, verifyLogicalBackupEvidence, verifyVpsBackupEvidence, verifySelectedBackup,
  verifyRecentBackup, verifyMigratorPaths, management } from './private-image-apply-gate.mjs';
import { expectedImageManifest } from './stage-private-image-snapshot.mjs';
import { CAPTION_HISTORY } from './verify-today-db-release.mjs';

const DIR = 'supabase/migrations';
export const VERSION = '20261223102841';
export const MIGRATION = VERSION + '_scheduled_checkin_browser_dormant.sql';
export const MIGRATION_SHA256 = 'a6fe0744c2966483d787f3842d608dcd228f9bb646666cc446cea829ccb48d7b';
export const DEFERRED = '20261225120000_conversation_ai_reply_evidence.sql';
// supabase/migrations as merged in #1731 (49cfab06). Any change needs a new review.
export const MIGRATIONS_TREE = '4e134eca214ef56a47b5fdad921a932e2e94c68b';
export const PRIOR_LEDGER = Object.freeze({
  ledger_count: 469,
  ledger_head: '20261223084100',
  ledger_sha256: '18f4b490841859ffe2176ffe84148d78e33bc9b03c67f98e1c4dc76b3db47766',
});
export const REFS = Object.freeze({
  dryRun: 'release/private-crm-rc1589-backend-auth-checkin-dry-run',
  apply: 'release/private-crm-rc1589-backend-auth-checkin-apply',
});
export const WORKFLOW = '.github/workflows/deploy-private-production-database.yml';
export const DRY_RUN_PIN = 'scripts/private-checkin-dry-run.json';
// What the pinned dry run validated. Only the pin file may differ at apply time.
export const UNCHANGED = Object.freeze([
  DIR, 'supabase/function-manifest.tsv', 'scripts/function-manifest.sql', 'scripts/check-function-manifest.mjs',
  'scripts/check-production-migration-ledger.mjs', 'scripts/private-checkin-release.mjs',
  'scripts/private-image-apply-gate.mjs', 'scripts/stage-private-image-snapshot.mjs',
  'scripts/verify-today-db-release.mjs', 'scripts/inject-historical-migration.mjs', WORKFLOW,
  ...Object.values(VPS_BACKUP_SCRIPT_PATHS),
]);

// The image state (verified in production) plus the functions this file creates.
const IMAGE_SNAPSHOT = '7cd897aadb101affe693a7b22343cc4c0cc78381';
export const MANIFEST_SHA256 = '9a618933e2028e5a3f9013e0bc86593a76430937cf4291937a75a9580bdf51a5';
export const FUNCTIONS = Object.freeze([
  'public.manage_scheduled_checkin_cancellation',
  ...['lifecycle_cancel_checkin_v1_lock', 'fence_lifecycle_cancel_checkin_v1',
    'bump_lifecycle_schedule_generation_checkin_v1', 'bump_lifecycle_job_rule_witness_checkin_v1',
    'lifecycle_cancel_block_checkin_v1', 'cancel_pending_lifecycle_job_checkin_v1',
    'lifecycle_cancel_operation_checkin_v1', 'lifecycle_cancel_bound_attempt_checkin_v1',
    'lifecycle_cancel_bound_observation_checkin_v1', 'lifecycle_admission_receipt_checkin_v1',
    'lifecycle_cancel_admitted_core_checkin_v1', 'guard_checkin_browser_activation'].map(n => 'crm_private.' + n),
]);
export const FENCE_TRIGGERS = Object.freeze(['lifecycle_cancel_checkin_v1_fence', 'lifecycle_schedule_generation_checkin_v1',
  'lifecycle_timezone_generation_checkin_v1', 'zz_lifecycle_job_witness_checkin_v1', 'zz_lifecycle_rule_witness_checkin_v1']);

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { maxBuffer: 16 * 1024 * 1024 });
function requireThat(condition, message) { if (!condition) throw new Error(message); }
const version = file => file.split('_', 1)[0];

// The recorded owner decision. It names the version, the exact SQL and the
// exact commit, and says that it applies despite the marker left in the file.
export function approvalText(source) {
  return `APPLY ${VERSION} ONLY sha256=${MIGRATION_SHA256} source=${source} despite-do-not-apply-marker`;
}
export function verifyApproval(recorded, source) {
  requireThat(/^[0-9a-f]{40}$/.test(source ?? '') && recorded === approvalText(source),
    'No recorded owner approval for exactly this migration at this commit; refusing to apply');
}

export function expectedManifest(image, head) {
  const key = line => line.split('\t', 1)[0];
  const added = new Set(FUNCTIONS);
  const before = new Map(image.split('\n').filter(Boolean).map(line => [key(line), line]));
  const rows = head.split('\n').filter(Boolean)
    .filter(line => before.has(key(line)) || added.has(line.split('(', 1)[0]))
    .map(line => before.get(key(line)) ?? line);
  requireThat(rows.length === before.size + FUNCTIONS.length && rows.filter(line => !before.has(key(line))).length === FUNCTIONS.length,
    'Manifest does not hold exactly the image state plus the new functions of this migration');
  return rows.join('\n') + '\n';
}
function pinnedManifest() {
  const show = ref => git('show', ref + ':supabase/function-manifest.tsv').toString();
  const manifest = expectedManifest(expectedImageManifest(show(IMAGE_SNAPSHOT), show('HEAD')), show('HEAD'));
  requireThat(sha(manifest) === MANIFEST_SHA256, 'Function manifest for this stage differs from the reviewed one');
  return manifest;
}

// Exact rows before the push: 469 applied in order, this file and the deferred one pending.
export function validateLedger(listing, files) {
  const local = files.filter(f => f.endsWith('.sql')).map(version).sort();
  const rows = listing.replaceAll(String.fromCharCode(96), '').split(/\r?\n/)
    .map(line => /^\s*([0-9]*)\s*\|\s*([0-9]*)\s*\|/.exec(line)).filter(Boolean);
  requireThat(local.length === PRIOR_LEDGER.ledger_count + 2 && rows.length === local.length
    && rows.every((row, i) => row[1] === local[i] && row[2] === (i < PRIOR_LEDGER.ledger_count ? local[i] : ''))
    && local.at(-3) === PRIOR_LEDGER.ledger_head && local.at(-2) === version(MIGRATION) && local.at(-1) === version(DEFERRED)
    && sha(local.slice(0, PRIOR_LEDGER.ledger_count).join(',')) === PRIOR_LEDGER.ledger_sha256,
    'Production ledger is not exactly the reviewed state for this stage');
}

export function verifySource() {
  requireThat(git('rev-parse', 'HEAD:' + DIR).toString().trim() === MIGRATIONS_TREE, 'Migration tree differs from the reviewed source');
  requireThat(sha(git('show', `HEAD:${DIR}/${MIGRATION}`)) === MIGRATION_SHA256, 'Migration bytes differ from the reviewed file');
  pinnedManifest();
}
// Every file on disk is the committed one, except the private history file.
function verifyWorktree(staged = null) {
  const tree = git('ls-tree', '--name-only', 'HEAD:' + DIR).toString().split('\n').filter(Boolean);
  const expected = tree.filter(f => !(staged && f === DEFERRED)).concat(CAPTION_HISTORY.file).sort();
  requireThat(JSON.stringify(readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()) === JSON.stringify(expected),
    'Unexpected materialized migration set');
  git('diff', '--quiet', 'HEAD', '--', DIR, ...(staged ? [`:(exclude)${DIR}/${DEFERRED}`] : []));
  requireThat(sha(readFileSync(join(DIR, CAPTION_HISTORY.file))) === CAPTION_HISTORY.sha256, 'Private history bytes differ');
}
export function stage(ledger, target) {
  verifySource();
  requireThat(!existsSync(target), 'Staging directory already exists');
  verifyWorktree();
  validateLedger(readFileSync(ledger, 'utf8'), readdirSync(DIR));
  mkdirSync(target, { mode: 0o700 });
  writeFileSync(join(target, 'expected-manifest.tsv'), pinnedManifest(), { flag: 'wx' });
  renameSync(join(DIR, DEFERRED), join(target, DEFERRED));
  verifyWorktree(target);
  console.log('Check-in stage materialized: only ' + VERSION + ' pending, ' + version(DEFERRED) + ' deferred');
}
export function restore(target) {
  const staged = join(target, DEFERRED);
  if (existsSync(staged)) {
    requireThat(!existsSync(join(DIR, DEFERRED)), 'Cannot overwrite the canonical migration');
    renameSync(staged, join(DIR, DEFERRED));
  }
  git('diff', '--quiet', 'HEAD', '--', DIR);
  console.log('Full migration source restored');
}

export function verifyDryRunEvidence(pin, run, jobs, owner) {
  requireThat(/^[1-9][0-9]{0,19}$/.test(pin?.id ?? '') && /^[0-9a-f]{40}$/.test(pin?.sha ?? ''),
    'No protected dry run is pinned yet; refusing to apply');
  requireThat(String(run.id) === pin.id && run.head_sha === pin.sha && run.head_branch === REFS.dryRun
    && run.path === WORKFLOW && run.event === 'workflow_dispatch' && run.status === 'completed'
    && run.conclusion === 'success' && run.run_attempt === 1 && run.actor?.login === owner
    && run.triggering_actor?.login === owner, 'Pinned dry run is not the successful first-attempt owner dispatch');
  const found = jobs.jobs.filter(job => job.name === IMAGE_DRY_RUN.job);
  requireThat(found.length === 1 && found[0].conclusion === 'success', 'Pinned dry run has no single successful gate job');
  const step = name => found[0].steps.filter(s => s.name === name).map(s => s.conclusion).join();
  requireThat(step('Materialize the check-in stage') === 'success'
    && step('Dry-run production migrations without seed') === 'success'
    && step('Apply production migrations without seed') === 'skipped', 'Pinned run was not a check-in dry run');
}
export function verifyUnchanged(pin, run = git) {
  run('merge-base', '--is-ancestor', pin.sha, 'HEAD');
  run('diff', '--quiet', pin.sha, 'HEAD', '--', ...UNCHANGED);
}

// A backup is admitted only from the exact commit being applied.
export function backupScriptHashes(source, apply, paths, run = git) {
  requireThat(/^[0-9a-f]{40}$/.test(source ?? '') && source === apply && run('rev-parse', 'HEAD').toString().trim() === apply,
    'Logical backup is not from the exact same approved canonical apply source');
  return Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, sha(run('show', `${apply}:${path}`))]));
}

const LIST = `array[${FUNCTIONS.map(f => `'${f}'`).join(',')}]`;
const API_ROLES = "('anon','authenticated','service_role','authenticator')";
const FOUND = `(select p.oid, p.proowner, p.proacl from unnest(${LIST}) f(name)
  join pg_proc p on p.pronamespace::regnamespace::text || '.' || p.proname = f.name) x`;
const SEQUENCES = `(select c.oid, c.relowner, c.relacl from pg_class c
  where c.relnamespace = 'crm_private'::regnamespace and c.relkind = 'S' and c.relname like '%checkin\\_v1%') s`;
// One read-only row. It names no object of the migration, so it parses before and after.
export const STATE_QUERY = `select
  (select count(*)::int from supabase_migrations.schema_migrations) as applied,
  (select max(version) from supabase_migrations.schema_migrations) as head,
  exists(select 1 from supabase_migrations.schema_migrations where version = '${VERSION}') as recorded,
  (select count(*)::int from ${FOUND}) as functions,
  (select count(*)::int from pg_class c where c.relnamespace = 'crm_private'::regnamespace and c.relkind = 'r'
     and c.relname like any (array['%checkin\\_v1%','checkin\\_browser%'])) as tables,
  (select count(*)::int from ${SEQUENCES}) as sequences,
  (select coalesce(json_agg(distinct pg_get_userbyid(s.relowner)), '[]'::json) from ${SEQUENCES}) as sequence_owners,
  (select coalesce(json_agg(distinct coalesce(r.rolname, 'PUBLIC')), '[]'::json) from ${SEQUENCES}
     cross join lateral aclexplode(coalesce(s.relacl, acldefault('s', s.relowner))) a
     left join pg_roles r on r.oid = a.grantee
     where a.privilege_type in ('USAGE','SELECT','UPDATE') and a.grantee <> s.relowner) as sequence_grantees,
  (select coalesce(json_agg(distinct r.rolname), '[]'::json) from ${SEQUENCES} cross join pg_roles r
     where r.rolname in ${API_ROLES} and has_sequence_privilege(r.oid, s.oid, 'usage,select,update')) as sequence_effective,
  (select count(*)::int from pg_trigger where tgname = any(array[${FENCE_TRIGGERS.map(t => `'${t}'`).join(',')}])
     and tgenabled = 'D') as disabled_fences,
  (select count(*)::int from pg_trigger where tgname = any(array[${FENCE_TRIGGERS.map(t => `'${t}'`).join(',')}])
     and tgenabled <> 'D') as enabled_fences,
  (select coalesce(json_agg(distinct coalesce(r.rolname, 'PUBLIC')), '[]'::json) from ${FOUND}
     cross join lateral aclexplode(coalesce(x.proacl, acldefault('f', x.proowner))) a
     left join pg_roles r on r.oid = a.grantee
     where a.privilege_type = 'EXECUTE' and a.grantee <> x.proowner) as grantees,
  (select coalesce(json_agg(distinct r.rolname), '[]'::json) from ${FOUND} cross join pg_roles r
     where r.rolname in ${API_ROLES} and has_function_privilege(r.oid, x.oid, 'EXECUTE')) as effective,
  (select count(*)::int from pg_class c cross join pg_roles r
     where c.relnamespace = 'crm_private'::regnamespace and c.relkind = 'r' and r.rolname in ${API_ROLES}
       and c.relname like any (array['%checkin\\_v1%','checkin\\_browser%'])
       and has_table_privilege(r.oid, c.oid, 'select,insert,update,delete,truncate,references,trigger')) as table_grants,
  (select coalesce(json_agg(distinct coalesce(r.rolname, 'PUBLIC')), '[]'::json) from pg_default_acl d
     cross join lateral aclexplode(d.defaclacl) a left join pg_roles r on r.oid = a.grantee
     where d.defaclrole = 'postgres'::regrole and a.grantee <> d.defaclrole
       and ((d.defaclobjtype = 'f' and d.defaclnamespace in (0, 'public'::regnamespace, 'crm_private'::regnamespace))
         or (d.defaclobjtype in ('r','S') and d.defaclnamespace in (0, 'crm_private'::regnamespace)))
       and coalesce(r.rolname, 'PUBLIC') not in ('PUBLIC','anon','authenticated','service_role')) as default_grantees,
  (select coalesce(json_agg(r.rolname), '[]'::json) from pg_roles r
     where r.rolname in ${API_ROLES} and pg_has_role(r.oid, 'postgres', 'member')) as members,
  (select coalesce(json_agg(distinct pg_get_userbyid(x.proowner)), '[]'::json) from ${FOUND}) as owners`;
export const GATE_QUERY = 'select enabled, epoch::int as epoch from crm_private.checkin_browser_activation';

const CLEAN = { grantees: [], effective: [], sequence_grantees: [], sequence_effective: [], table_grants: 0, members: [], enabled_fences: 0 };
const PRIOR = { applied: PRIOR_LEDGER.ledger_count, head: PRIOR_LEDGER.ledger_head, recorded: false,
  functions: 0, tables: 0, sequences: 0, disabled_fences: 0, owners: [], sequence_owners: [], ...CLEAN };
const EXPECTED = {
  preflight: { ...PRIOR, default_grantees: [] },
  readback: { applied: PRIOR_LEDGER.ledger_count + 1, head: VERSION, recorded: true, functions: FUNCTIONS.length,
    tables: 6, sequences: 1, disabled_fences: FENCE_TRIGGERS.length, owners: ['postgres'], sequence_owners: ['postgres'], ...CLEAN },
};
const differs = (row, want) => Object.keys(want).find(k => JSON.stringify(row?.[k]) !== JSON.stringify(want[k]));
export function verifyState(phase, rows) {
  requireThat(Array.isArray(rows) && rows.length === 1, 'Unexpected production state answer');
  const key = differs(rows[0], EXPECTED[phase]);
  requireThat(!key, `Check-in ${phase} failed: ${key} is ${JSON.stringify(rows[0][key])}, expected ${JSON.stringify(EXPECTED[phase][key])}`);
}
export function verifyGate(rows) {
  requireThat(JSON.stringify(rows) === JSON.stringify([{ enabled: false, epoch: 0 }]), 'Check-in gate is not dormant');
}
export function classify(rows) {
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (row && !differs(row, PRIOR)) return 'absent';
  if (row && !differs(row, EXPECTED.readback)) return 'committed';
  return 'inconsistent';
}

const query = text => management('query', { method: 'POST', body: JSON.stringify({ query: text, read_only: true }) });
export function verifyOwnerDispatch(env) {
  requireThat(env.GITHUB_REPOSITORY === 'vvetrov41-lgtm/Vishar-site' && env.GITHUB_REF_NAME === REFS.apply
    && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_RUN_ATTEMPT === '1'
    && env.GITHUB_ACTOR === env.GITHUB_REPOSITORY_OWNER && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_REPOSITORY_OWNER
    && env.PROJECT_REF === LOGICAL_BACKUP.project, 'Only the one first-attempt owner apply dispatch is admitted');
}
function read(path) {
  try {
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 1048576, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { throw new Error('Could not read exact workflow metadata'); }
}
export async function verifyBackup(pin = PRIOR_LEDGER) {
  const env = process.env;
  const logical = async vps => {
    const paths = vps ? VPS_BACKUP_SCRIPT_PATHS : LOCAL_BACKUP_SCRIPT_PATHS;
    const selected = { run: env.IMAGE_BACKUP_RUN_ID, source: env.IMAGE_BACKUP_SOURCE_SHA, receipt: env.IMAGE_BACKUP_RECEIPT_SHA256,
      workflowRun: env.IMAGE_BACKUP_WORKFLOW_RUN_ID, hostKey: env.IMAGE_BACKUP_VPS_HOST_KEY_SHA256,
      uploadKey: env.IMAGE_BACKUP_UPLOAD_KEY_SHA256 };
    const root = `repos/${env.GITHUB_REPOSITORY}/actions/runs/${selected.workflowRun}`;
    const args = { selected, project: env.PROJECT_REF, pin,
      scriptHashes: backupScriptHashes(selected.source, env.GITHUB_SHA, paths),
      receipt: env.IMAGE_BACKUP_RECEIPT_B64, receiptSignature: env.IMAGE_BACKUP_RECEIPT_SIGNATURE_B64,
      restoreProof: env.IMAGE_BACKUP_RESTORE_PROOF_B64, restoreSignature: env.IMAGE_BACKUP_RESTORE_SIGNATURE_B64,
      restoreKey: env.IMAGE_BACKUP_RESTORE_PUBLIC_KEY, ledger: await query(LOGICAL_LEDGER_QUERY) };
    if (!vps) return verifyLogicalBackupEvidence(args);
    requireThat(/^[1-9][0-9]{0,19}$/.test(selected.workflowRun ?? ''), 'Protected VPS backup run is not selected');
    verifyVpsBackupEvidence({ ...args, run: read(root), jobs: read(root + '/jobs?per_page=100'),
      artifacts: read(root + '/artifacts?per_page=100'), owner: env.GITHUB_REPOSITORY_OWNER, repository: env.GITHUB_REPOSITORY });
  };
  await verifySelectedBackup(env.IMAGE_BACKUP_MODE,
    async () => verifyRecentBackup(await management('backups', { method: 'GET' })),
    () => logical(false), () => logical(true));
}

async function main([mode, ...args]) {
  const env = process.env;
  const out = path => {
    const full = resolve(path);
    requireThat(full !== resolve('.') && !full.startsWith(resolve(DIR)), 'Invalid staging directory');
    return full;
  };
  if (mode === '--stage' && args.length === 2) return stage(args[0], out(args[1]));
  if (mode === '--restore' && args.length === 1) return restore(out(args[0]));
  if (mode === '--expected-manifest' && args.length === 1) { verifySource(); return writeFileSync(out(args[0]), pinnedManifest(), { flag: 'wx' }); }
  if (mode === '--verify-manifest' && args.length === 1) {
    return requireThat(sha(readFileSync(join(out(args[0]), 'expected-manifest.tsv'))) === MANIFEST_SHA256, 'Staged manifest changed');
  }
  if (mode === '--evidence' && args.length === 0) {
    verifyOwnerDispatch(env);
    verifyApproval(env.CHECKIN_APPLY_APPROVAL, env.GITHUB_SHA);
    const pin = JSON.parse(readFileSync(DRY_RUN_PIN, 'utf8'));
    requireThat(pin.id, 'No protected dry run is pinned yet; refusing to apply');
    const root = `repos/${env.GITHUB_REPOSITORY}/actions/runs/${pin.id}`;
    verifyDryRunEvidence(pin, read(root), read(root + '/jobs?per_page=100'), env.GITHUB_REPOSITORY_OWNER);
    verifyUnchanged(pin);
    return console.log('Owner approval and pinned dry run verified');
  }
  if (mode === '--preflight' && args.length === 0) {
    verifyOwnerDispatch(env);
    verifyApproval(env.CHECKIN_APPLY_APPROVAL, env.GITHUB_SHA);
    await verifyBackup();
    const linked = 'supabase/.temp/pooler-url';
    verifyMigratorPaths(existsSync(linked) ? readFileSync(linked, 'utf8') : null,
      await management('pooler', { method: 'GET' }, 'config/database'), env.PROJECT_REF);
    verifyState('preflight', await query(STATE_QUERY));
    return console.log('Check-in preflight verified');
  }
  if (mode === '--readback' && args.length === 0) {
    const rows = await query(STATE_QUERY);
    console.log('Check-in apply outcome: ' + classify(rows));
    verifyState('readback', rows);
    verifyGate(await query(GATE_QUERY));
    return console.log('Check-in readback verified: dormant, no API execute');
  }
  if (mode === '--query' && args.length === 0) return console.log(STATE_QUERY + ';');
  throw new Error('Invalid check-in release operation');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
