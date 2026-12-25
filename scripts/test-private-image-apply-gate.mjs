import assert from 'node:assert/strict';
import { DRY_RUN, UNCHANGED, STATE_QUERY, verifyDryRunEvidence, verifyUnchanged, verifyState }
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

const before = { applied: 468, head: '20261221083000', functions: 0, grantees: [] };
const after = { applied: 469, head: '20261223084100', functions: 2, grantees: [] };
verifyState('preflight', [before]);
verifyState('readback', [after]);
assert.throws(() => verifyState('preflight', [after]), /applied/);
assert.throws(() => verifyState('preflight', [{ ...before, functions: 1 }]), /functions/);
assert.throws(() => verifyState('readback', [{ ...after, applied: 470 }]), /applied/);
assert.throws(() => verifyState('readback', [{ ...after, grantees: ['PUBLIC'] }]), /grantees/);
assert.throws(() => verifyState('readback', [{ ...after, grantees: ['authenticated'] }]), /grantees/);
assert.throws(() => verifyState('readback', []), /Unexpected/);
assert.doesNotMatch(STATE_QUERY, /\b(insert|update|delete|alter|drop|create|grant|revoke)\b/i);
console.log('Private image apply gate checks passed');
