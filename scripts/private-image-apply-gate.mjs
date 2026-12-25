#!/usr/bin/env node
// Checks for the one private image apply (#1636, 20261223084100). Read-only:
// GitHub run metadata, git blobs and a read_only production query.
import { readFileSync } from 'node:fs';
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

// One row: ledger count and head, which functions exist, and every role other
// than the owner that can execute them (PUBLIC included).
export const STATE_QUERY = `select
  (select count(*)::int from supabase_migrations.schema_migrations) as applied,
  (select max(version) from supabase_migrations.schema_migrations) as head,
  (select count(*)::int from unnest(array[${FUNCTIONS.map(f => `'${f}'`).join(',')}]) f(name)
     where to_regprocedure(f.name) is not null) as functions,
  (select coalesce(json_agg(distinct coalesce(r.rolname, 'PUBLIC')), '[]'::json)
     from unnest(array[${FUNCTIONS.map(f => `'${f}'`).join(',')}]) f(name)
     join pg_proc p on p.oid = to_regprocedure(f.name)
     cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     left join pg_roles r on r.oid = a.grantee
     where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) as grantees`;

const EXPECTED = {
  preflight: { applied: 468, head: '20261221083000', functions: 0, grantees: [] },
  readback: { applied: 469, head: VERSION, functions: 2, grantees: [] },
};
export function verifyState(phase, rows) {
  const want = EXPECTED[phase];
  requireThat(want && Array.isArray(rows) && rows.length === 1, 'Unexpected production state answer');
  for (const key of Object.keys(want)) {
    requireThat(JSON.stringify(rows[0][key]) === JSON.stringify(want[key]),
      `Image ${phase} failed: ${key} is ${JSON.stringify(rows[0][key])}, expected ${JSON.stringify(want[key])}`);
  }
}

async function readState() {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const ref = process.env.PROJECT_REF;
  requireThat(token && /^[a-z0-9]{20}$/.test(ref || ''), 'SUPABASE_ACCESS_TOKEN and PROJECT_REF are required');
  const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: STATE_QUERY, read_only: true }),
    redirect: 'error',
  });
  requireThat(response.ok, `Production read failed with HTTP ${response.status}`);
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, runFile, jobsFile] = process.argv.slice(2);
  if (mode === '--evidence') {
    const json = file => JSON.parse(readFileSync(file, 'utf8'));
    verifyDryRunEvidence(json(runFile), json(jobsFile), process.env.GITHUB_REPOSITORY_OWNER);
    verifyUnchanged();
    console.log('Pinned dry run verified; SQL, manifest and release checks unchanged since it');
  } else if (mode === '--preflight' || mode === '--readback') {
    verifyState(mode.slice(2), await readState());
    console.log(`Image ${mode.slice(2)} verified`);
  } else {
    throw new Error('Expected --evidence <run> <jobs>, --preflight or --readback');
  }
}
