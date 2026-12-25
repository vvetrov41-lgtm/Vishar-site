#!/usr/bin/env node
// Checks for the one private image apply (#1636, 20261223084100). Read-only:
// GitHub run metadata, git blobs, the backup list and a read_only query.
import { existsSync, readFileSync } from 'node:fs';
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
    verifyRecentBackup(await management('backups', { method: 'GET' }));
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
