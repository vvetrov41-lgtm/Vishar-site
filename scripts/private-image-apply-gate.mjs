#!/usr/bin/env node
// Checks for the one private image apply (#1636, 20261223084100). Read-only:
// GitHub run metadata, git blobs, the backup list and a read_only query.
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The protected dry run that reported this migration alone as pending.
export const DRY_RUN = Object.freeze({
  id: '51820832154',
  sha: '168e788cb6e2bee212de47af1c84152ed0d3a652',
  ref: 'release/private-crm-rc1636-backend-auth-image-dry-run',
  workflow: '.github/workflows/deploy-private-production-database.yml',
  job: 'Private CRM production database gate',
});
// What that run validated. Any change needs a new dry run and a new pin.
export const UNCHANGED = Object.freeze([
  'supabase/migrations',
  'supabase/function-manifest.tsv',
  'scripts/function-manifest.sql',
  'scripts/check-function-manifest.mjs',
  'scripts/check-production-migration-ledger.mjs',
  'scripts/stage-private-image-snapshot.mjs',
  'scripts/verify-today-db-release.mjs',
]);
const VERSION = '20261223084100';
const FUNCTIONS = ['public.gpt_resolve_private_image(text,uuid,uuid)', 'public.gpt_list_conversation_images(uuid,integer)'];

function requireThat(condition, message) { if (!condition) throw new Error(message); }

export function verifyDryRunEvidence(run, jobs, owner) {
  requireThat(String(run.id) === DRY_RUN.id && run.head_sha === DRY_RUN.sha && run.head_branch === DRY_RUN.ref
    && run.path === DRY_RUN.workflow && run.event === 'workflow_dispatch' && run.status === 'completed'
    && run.conclusion === 'success' && run.actor?.login === owner,
    'Pinned dry run is not the successful owner dispatch of the reviewed source');
  const found = jobs.jobs.filter(job => job.name === DRY_RUN.job);
  requireThat(found.length === 1 && found[0].conclusion === 'success', 'Pinned dry run has no single successful gate job');
  const step = name => found[0].steps.filter(s => s.name === name).map(s => s.conclusion).join();
  requireThat(step('Dry-run production migrations without seed') === 'success'
    && step('Apply production migrations without seed') === 'skipped', 'Pinned run was not a dry run');
}

export function verifyUnchanged(git = (...args) => execFileSync('git', args)) {
  git('merge-base', '--is-ancestor', DRY_RUN.sha, 'HEAD');
  git('diff', '--quiet', DRY_RUN.sha, 'HEAD', '--', ...UNCHANGED);
}

const LIST = `array[${FUNCTIONS.map(f => `'${f}'`).join(',')}]`;
const API_ROLES = "('anon','authenticated','service_role','authenticator')";
// The role the pinned CLI connects as with a database password.
const MIGRATOR = 'postgres';
// One read-only row.
// grantees: every non-owner with a direct EXECUTE entry, PUBLIC included.
// effective: API roles that can execute, memberships included.
// default_grantees: default privileges of the migrator that would survive the
//   migration's revocations. members: API roles that inherit the owner.
export const STATE_QUERY = `select
  (select count(*)::int from supabase_migrations.schema_migrations) as applied,
  (select max(version) from supabase_migrations.schema_migrations) as head,
  exists(select 1 from supabase_migrations.schema_migrations where version = '${VERSION}') as recorded,
  (select count(*)::int from unnest(${LIST}) f(name) where to_regprocedure(f.name) is not null) as functions,
  (select coalesce(json_agg(distinct coalesce(r.rolname, 'PUBLIC')), '[]'::json)
     from unnest(${LIST}) f(name)
     join pg_proc p on p.oid = to_regprocedure(f.name)
     cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     left join pg_roles r on r.oid = a.grantee
     where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) as grantees,
  (select coalesce(json_agg(distinct r.rolname), '[]'::json)
     from unnest(${LIST}) f(name)
     cross join pg_roles r
     where r.rolname in ${API_ROLES} and to_regprocedure(f.name) is not null
       and has_function_privilege(r.oid, to_regprocedure(f.name), 'EXECUTE')) as effective,
  (select coalesce(json_agg(distinct coalesce(r.rolname, 'PUBLIC')), '[]'::json)
     from pg_default_acl d
     cross join lateral aclexplode(d.defaclacl) a
     left join pg_roles r on r.oid = a.grantee
     where d.defaclrole = '${MIGRATOR}'::regrole and d.defaclobjtype = 'f'
       and d.defaclnamespace in (0, 'public'::regnamespace)
       and a.privilege_type = 'EXECUTE' and a.grantee <> d.defaclrole
       and coalesce(r.rolname, 'PUBLIC') not in ('PUBLIC','anon','authenticated','service_role')) as default_grantees,
  (select coalesce(json_agg(r.rolname), '[]'::json) from pg_roles r
     where r.rolname in ${API_ROLES} and pg_has_role(r.oid, '${MIGRATOR}', 'member')) as members,
  (select coalesce(json_agg(distinct pg_get_userbyid(p.proowner)), '[]'::json) from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname like 'gpt\\_%'
       and p.oid <> all(select to_regprocedure(f.name)::oid from unnest(${LIST}) f(name)
         where to_regprocedure(f.name) is not null)) as gpt_owners,
  (select coalesce(json_agg(distinct pg_get_userbyid(p.proowner)), '[]'::json)
     from unnest(${LIST}) f(name)
     join pg_proc p on p.oid = to_regprocedure(f.name)) as image_owners`;

const COMMON = { grantees: [], effective: [], members: [], gpt_owners: [MIGRATOR] };
const PRIOR = { applied: 468, head: '20261221083000', recorded: false, functions: 0, image_owners: [] };
const EXPECTED = {
  preflight: { ...PRIOR, default_grantees: [], ...COMMON },
  readback: { applied: 469, head: VERSION, recorded: true, functions: 2, image_owners: [MIGRATOR], ...COMMON },
};
const matches = (row, want) => Object.keys(want).every(key => JSON.stringify(row?.[key]) === JSON.stringify(want[key]));
function oneRow(rows) {
  requireThat(Array.isArray(rows) && rows.length === 1, 'Unexpected production state answer');
  return rows[0];
}
export function verifyState(phase, rows) {
  const want = EXPECTED[phase];
  const row = oneRow(rows);
  requireThat(want, 'Unknown phase');
  for (const key of Object.keys(want)) {
    requireThat(JSON.stringify(row[key]) === JSON.stringify(want[key]),
      `Image ${phase} failed: ${key} is ${JSON.stringify(row[key])}, expected ${JSON.stringify(want[key])}`);
  }
}
// What the push left behind, whatever the job reported. Anything missing,
// malformed or unexpected is inconsistent.
export function classify(rows) {
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (matches(row, PRIOR)) return 'absent';
  if (matches(row, EXPECTED.readback)) return 'committed';
  return 'inconsistent';
}

// The default ACL checks describe MIGRATOR, so the push must log in as it. The
// pinned CLI connects directly as `postgres`, or through the pooler with the
// username from supabase/.temp/pooler-url or, without that file, from the
// pooler configuration API. Never print a connection string.
export function verifyMigratorLogin(connectionString, ref) {
  let user = '';
  try {
    user = decodeURIComponent(new URL(connectionString.trim().replace('[YOUR-PASSWORD]', 'x')).username);
  } catch { /* reported below, without the value */ }
  requireThat(user === MIGRATOR || user === `${MIGRATOR}.${ref}`,
    `Pooler login is not the ${MIGRATOR} role of this project; refusing to apply`);
}
export function verifyMigratorPaths(linkedUrl, poolers, ref) {
  requireThat(Array.isArray(poolers), 'Unexpected pooler configuration answer');
  const primary = poolers.filter(entry => entry?.database_type === 'PRIMARY');
  requireThat(primary.length > 0, 'No primary pooler configuration to verify');
  for (const entry of primary) verifyMigratorLogin(String(entry.connection_string ?? ''), ref);
  if (linkedUrl !== null) verifyMigratorLogin(linkedUrl, ref);
}

export function verifyRecentBackup(body, now = Date.now()) {
  const recent = time => Number.isFinite(time) && time <= now && now - time <= 36 * 3600 * 1000;
  const listed = (body?.backups ?? []).some(b => b.status === 'COMPLETED' && recent(Date.parse(b.inserted_at)));
  const latest = body?.physical_backup_data?.latest_physical_backup_date_unix;
  requireThat(listed || (body?.pitr_enabled === true && recent(latest * 1000)),
    'No completed production backup in the last 36 hours; refusing to apply');
}

export const LOGICAL_BACKUP = Object.freeze({
  basis: '6bb163ea3c49c60caf2d1fa1fb6a00f633bbb91d',
  project: 'vfjexhfdbrjmuxfdvbdx',
  ledger_count: 468,
  ledger_head: '20261221083000',
  ledger_sha256: 'bdc2c6e2e2f0ba15bf570ffae9eff9326d2494845ca82deb03ca1843919a6ed8',
  kind: 'supabase-postgresql-logical-local-v1',
  ageVersion: '1.4.0',
  restoreImage: 'supabase/postgres@sha256:9c09909e66c4da304b3fa280216670408ed76c7587d6c3887e3ed016cd5993da',
});
export const LOCAL_BACKUP_SCRIPT_PATHS = Object.freeze({
  backup_script_sha256: 'scripts/private-crm-encrypted-backup.py',
  restore_script_sha256: 'scripts/private-crm-local-restore.py',
  integrity_script_sha256: 'scripts/private-crm-backup-integrity.sql',
  platform_script_sha256: 'scripts/private-crm-backup-platform.sql',
  manifest_script_sha256: 'scripts/function-manifest.sql',
});
const hex40 = x => typeof x === 'string' && x.length === 40 && /^[0-9a-f]{40}$/.test(x);
const hex64 = x => typeof x === 'string' && x.length === 64 && /^[0-9a-f]{64}$/.test(x);
const localRunId = x => typeof x === 'string' && x.length === 32 && /^(?!0+$)[0-9a-f]{32}$/.test(x);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const strictUtc = x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(x)
  && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === (x.includes('.') ? x : x.replace(/Z$/, '.000Z'));
const ordered = x => Array.isArray(x) ? x.map(ordered) : x && typeof x === 'object'
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, ordered(x[k])])) : x;
export const canonicalBackupJson = x => Buffer.from(JSON.stringify(ordered(x)), 'utf8');
function strictBase64(v, maxBytes) {
  requireThat(typeof v === 'string' && v.length <= maxBytes * 2 && /^[A-Za-z0-9+/]+={0,2}$/.test(v),
    'Invalid bounded backup evidence encoding');
  const bytes = Buffer.from(v, 'base64');
  requireThat(bytes.length <= maxBytes && bytes.toString('base64') === v, 'Invalid bounded backup evidence encoding');
  return bytes;
}
function canonicalObject(bytes) {
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Invalid backup evidence JSON'); }
  requireThat(value !== null && typeof value === 'object' && !Array.isArray(value)
    && canonicalBackupJson(value).equals(bytes), 'Backup evidence is not an exact canonical object');
  return value;
}
function exactKeys(obj, keys) {
  return obj !== null && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
}
function sameLedger(obj) {
  return obj.ledger_count === LOGICAL_BACKUP.ledger_count && obj.ledger_head === LOGICAL_BACKUP.ledger_head
    && obj.ledger_sha256 === LOGICAL_BACKUP.ledger_sha256;
}
export const LOGICAL_LEDGER_QUERY = `select count(*)::int as ledger_count, max(version) as ledger_head,
  encode(sha256(convert_to(string_agg(version, ',' order by version),'UTF8')),'hex') as ledger_sha256
  from supabase_migrations.schema_migrations`;

export function verifyBackupSource(source, apply, git = (...args) => execFileSync('git', args)) {
  requireThat(hex40(source) && hex40(apply) && source === apply && git('rev-parse', 'HEAD').toString().trim() === apply,
    'Logical backup is not from the exact same approved canonical apply source');
  git('merge-base', '--is-ancestor', LOGICAL_BACKUP.basis, apply);
  git('diff', '--quiet', LOGICAL_BACKUP.basis, apply, '--', ...UNCHANGED);
  // Derive all approved script fingerprints from immutable Git blobs, not a proof input or
  // working tree file. The reviewed local runner signs those same fingerprints.
  return Object.fromEntries(Object.entries(LOCAL_BACKUP_SCRIPT_PATHS).map(([key,path]) =>
    [key, digest(git('show', `${apply}:${path}`))]));
}
function verifyOwnerSignature(key, signature, payload) {
  requireThat(typeof key === 'string' && key.length === 80 && /^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(key),
    'Owner restore signing key must be the protected exact OpenSSH Ed25519 public key');
  const dir = mkdtempSync(join(tmpdir(), 'vishar-crm-restore-'));
  try {
    writeFileSync(join(dir, 'allowed_signers'), `vishar-crm-owner ${key}\n`, { mode: 0o600, flag: 'wx' });
    writeFileSync(join(dir, 'signature'), signature, { mode: 0o600, flag: 'wx' });
    execFileSync('/usr/bin/ssh-keygen', ['-Y', 'verify', '-f', join(dir, 'allowed_signers'), '-I', 'vishar-crm-owner',
      '-n', 'vishar-crm-backup-v1', '-s', join(dir, 'signature')], { input: payload, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error('Owner local backup or restore signature not verified'); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}


const RECEIPT_KEYS = ['version','project_ref','source_sha','local_run_id','ledger_count','ledger_head','ledger_sha256',
  'created_at','encrypted_sha256','encrypted_bytes','recipient_sha256','backup_kind','schema_manifest_sha256',
  'aggregate_sha256','platform_sha256','pg_dump_version','age_version', ...Object.keys(LOCAL_BACKUP_SCRIPT_PATHS)];
const PROOF_KEYS = ['version','backup_receipt_sha256','project_ref','source_sha','local_run_id','encrypted_sha256',
  'ledger_count','ledger_head','ledger_sha256','schema_manifest_sha256','aggregate_sha256','platform_sha256',
  'completed_at','restore_exit_code','isolated','pg_restore_version','restore_image','backup_script_sha256','restore_script_sha256'];
function matchesPgVersion(command, value) {
  const versions = { pg_dump: /^pg_dump \(PostgreSQL\) 17\.[0-9]+[A-Za-z0-9. +:~()_-]{0,100}$/, pg_restore: /^pg_restore \(PostgreSQL\) 17\.[0-9]+[A-Za-z0-9. +:~()_-]{0,100}$/ };
  return typeof value === 'string' && value.trim() === value && versions[command]?.test(value) === true;
}
function verifyLocalBackupDocuments({ selected, project, scriptHashes, receipt, receiptSignature,
  restoreProof, restoreSignature, restoreKey, now = Date.now() }) {
  requireThat(localRunId(selected.run) && hex40(selected.source) && hex64(selected.receipt)
    && project === LOGICAL_BACKUP.project && exactKeys(scriptHashes, Object.keys(LOCAL_BACKUP_SCRIPT_PATHS))
    && Object.values(scriptHashes).every(hex64), 'Protected local logical backup selection or canonical script pins are missing');
  // No GitHub backup job, artifact, or arbitrary backup provider is admitted. Only the reviewed
  // direct Mac runner and its dedicated owner-selected key can provide both signed documents.
  // This is trusted operator attestation, not hardware remote attestation.
  const receiptBytes = strictBase64(receipt, 8192);
  const r = canonicalObject(receiptBytes);
  requireThat(digest(receiptBytes) === selected.receipt && exactKeys(r, RECEIPT_KEYS) && r.version === 1
    && r.project_ref === project && r.source_sha === selected.source && r.local_run_id === selected.run
    && r.backup_kind === LOGICAL_BACKUP.kind && sameLedger(r) && strictUtc(r.created_at)
    && Date.parse(r.created_at) <= now && now - Date.parse(r.created_at) <= 36 * 3600 * 1000
    && hex64(r.encrypted_sha256) && Number.isSafeInteger(r.encrypted_bytes) && r.encrypted_bytes > 0
    && hex64(r.recipient_sha256) && hex64(r.schema_manifest_sha256) && hex64(r.aggregate_sha256) && hex64(r.platform_sha256)
    && matchesPgVersion('pg_dump',r.pg_dump_version) && r.age_version === LOGICAL_BACKUP.ageVersion
    && Object.keys(LOCAL_BACKUP_SCRIPT_PATHS).every(k => r[k] === scriptHashes[k]),
    'Local logical backup receipt is stale, mismatched or malformed');
  const proofBytes = strictBase64(restoreProof, 8192);
  const p = canonicalObject(proofBytes);
  requireThat(exactKeys(p, PROOF_KEYS) && p.version === 1 && p.backup_receipt_sha256 === selected.receipt
    && ['project_ref','source_sha','local_run_id','encrypted_sha256','ledger_count','ledger_head','ledger_sha256',
      'schema_manifest_sha256','aggregate_sha256','platform_sha256','backup_script_sha256','restore_script_sha256'].every(k => p[k] === r[k])
    && strictUtc(p.completed_at) && Date.parse(p.completed_at) >= Date.parse(r.created_at) && Date.parse(p.completed_at) <= now
    && p.restore_exit_code === 0 && p.isolated === true && matchesPgVersion('pg_restore',p.pg_restore_version)
    && p.restore_image === LOGICAL_BACKUP.restoreImage, 'Owner offline restore proof is incomplete, stale or bound to another backup');
  verifyOwnerSignature(restoreKey, strictBase64(receiptSignature, 4096), receiptBytes);
  verifyOwnerSignature(restoreKey, strictBase64(restoreSignature, 4096), proofBytes);
}
function verifyCurrentBackupLedger(ledger) {
  requireThat(sameLedger(oneRow(ledger)), 'Logical backup snapshot ledger differs from current production ledger');
}
export function verifyLogicalBackupEvidence(args) {
  verifyLocalBackupDocuments(args);
  verifyCurrentBackupLedger(args.ledger);
}
// Keep the managed path as the default. An explicit local choice may never fall back.
export async function verifySelectedBackup(mode, managed, local) {
  if (mode === undefined || mode === '' || mode === 'managed') return managed();
  if (mode === 'local-logical') return local();
  throw new Error('Unknown protected image backup mode; refusing to apply');
}

async function verifySelectedLogicalBackup() {
  const env = process.env;
  const selected = { run: env.IMAGE_BACKUP_RUN_ID, source: env.IMAGE_BACKUP_SOURCE_SHA, receipt: env.IMAGE_BACKUP_RECEIPT_SHA256 };
  requireThat(env.GITHUB_ACTOR === env.GITHUB_REPOSITORY_OWNER && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_REPOSITORY_OWNER
    && env.GITHUB_REPOSITORY === 'vvetrov41-lgtm/Vishar-site'
    && env.GITHUB_RUN_ATTEMPT === '1' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_SHA === env.IMAGE_APPLY_APPROVED_SHA
    && env.GITHUB_REF_NAME === 'release/private-crm-rc1636-backend-auth-image-apply' && env.PROJECT_REF === LOGICAL_BACKUP.project,
    'Local logical backup is only admitted in the one protected owner image apply');
  const scriptHashes = verifyBackupSource(selected.source, env.IMAGE_APPLY_APPROVED_SHA);
  verifyLocalBackupDocuments({ selected, project: env.PROJECT_REF, scriptHashes,
    receipt: env.IMAGE_BACKUP_RECEIPT_B64, receiptSignature: env.IMAGE_BACKUP_RECEIPT_SIGNATURE_B64,
    restoreProof: env.IMAGE_BACKUP_RESTORE_PROOF_B64, restoreSignature: env.IMAGE_BACKUP_RESTORE_SIGNATURE_B64,
    restoreKey: env.IMAGE_BACKUP_RESTORE_PUBLIC_KEY });
  // Authenticate the local backup and restore first, then make the one read-only aggregate query.
  const ledger = await management('query', { method: 'POST', body: JSON.stringify({ query: LOGICAL_LEDGER_QUERY, read_only: true }) });
  verifyCurrentBackupLedger(ledger);
  console.log('Exact owner-selected local encrypted backup, offline restore signatures and production ledger verified');
}

async function management(path, init, area = 'database') {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const ref = process.env.PROJECT_REF;
  requireThat(token && /^[a-z0-9]{20}$/.test(ref || ''), 'SUPABASE_ACCESS_TOKEN and PROJECT_REF are required');
  const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/${area}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    redirect: 'error',
  });
  requireThat(response.ok, `Production read failed with HTTP ${response.status}`);
  return response.json();
}
const readState = () => management('query',
  { method: 'POST', body: JSON.stringify({ query: STATE_QUERY, read_only: true }) });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, runFile, jobsFile] = process.argv.slice(2);
  if (mode === '--evidence') {
    const json = file => JSON.parse(readFileSync(file, 'utf8'));
    verifyDryRunEvidence(json(runFile), json(jobsFile), process.env.GITHUB_REPOSITORY_OWNER);
    verifyUnchanged();
    console.log('Pinned dry run verified; SQL, manifest and release checks unchanged since it');
  } else if (mode === '--preflight') {
    await verifySelectedBackup(process.env.IMAGE_BACKUP_MODE,
      async () => verifyRecentBackup(await management('backups', { method: 'GET' })),
      verifySelectedLogicalBackup);
    const linked = 'supabase/.temp/pooler-url';
    verifyMigratorPaths(existsSync(linked) ? readFileSync(linked, 'utf8') : null,
      await management('pooler', { method: 'GET' }, 'config/database'), process.env.PROJECT_REF);
    verifyState('preflight', await readState());
    console.log('Image preflight verified');
  } else if (mode === '--readback') {
    const rows = await readState();
    console.log(`Image apply outcome: ${classify(rows)}`);
    verifyState('readback', rows);
    console.log('Image readback verified');
  } else if (mode === '--query') {
    console.log(STATE_QUERY + ';');
  } else {
    throw new Error('Expected --evidence <run> <jobs>, --preflight, --readback or --query');
  }
}


