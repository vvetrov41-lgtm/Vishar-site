import assert from 'node:assert/strict';
import { DRY_RUN, UNCHANGED, STATE_QUERY, verifyDryRunEvidence, verifyUnchanged, verifyState,
  classify, verifyRecentBackup, verifyMigratorPaths }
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
console.log('Private image apply gate checks passed');
