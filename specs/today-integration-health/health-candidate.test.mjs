import assert from 'node:assert/strict';
import test from 'node:test';
import { projectHealth } from './health-candidate.mjs';

const proof = (generation, sequence, ok = true) => ({ generation, sequence, ok });
const gmail = {
  expected: true,
  lifecycle: 'connected',
  requiresInboxReconciliation: true,
  generation: 3,
  freshness: 'fresh',
  providerRead: proof(3, 8),
  inboxReconciled: proof(3, 9),
};
const verifying = { health: 'verifying', coverage: 'incomplete' };

for (const [name, overrides, expected] of [
  ['normal read + durable reconciliation', {}, { health: 'connected', coverage: 'fresh' }],
  ['revocation overrides recent cached freshness', { lifecycle: 'action_required' }, { health: 'action_required', coverage: 'incomplete' }],
  ['old successes cannot clear reconnect', { generation: 4 }, verifying],
  ['new OAuth and provider read alone are not recovery', { generation: 4, providerRead: proof(4, 10) }, verifying],
  ['failed provider read cannot clear reconnect', { providerRead: proof(3, 8, false) }, verifying],
  ['failed inbox reconciliation does not clear reconnect', { inboxReconciled: proof(3, 9, false) }, verifying],
  ['inbox reconciliation before verification is not evidence', { inboxReconciled: proof(3, 7) }, verifying],
  ['equal sequence cannot establish ordering', { inboxReconciled: proof(3, 8) }, verifying],
  ['missing generation cannot clear reconnect', { generation: undefined, providerRead: { ok: true, sequence: 1 }, inboxReconciled: { ok: true, sequence: 2 } }, verifying],
  ['intentional disable stays quiet', { lifecycle: 'disabled' }, null],
  ['optional and unconfigured stays quiet', { expected: false, lifecycle: 'action_required' }, null],
  ['missing lifecycle is not healthy', { lifecycle: undefined }, { health: 'unknown', coverage: 'unknown' }],
  ['authenticated source may still be stale', { freshness: 'stale' }, { health: 'connected', coverage: 'stale' }],
  ['missing freshness remains unknown', { freshness: undefined }, { health: 'connected', coverage: 'unknown' }],
  ['non-inbox provider needs no inbox event', { requiresInboxReconciliation: false, inboxReconciled: undefined }, { health: 'connected', coverage: 'not_applicable' }],
]) {
  test(name, () => assert.deepEqual(projectHealth({ ...gmail, ...overrides }), expected));
}

test('returned DTO uses a fixed allowlist, not provider input fields', () => {
  assert.deepEqual(projectHealth({
    ...gmail,
    lifecycle: 'action_required',
    rawError: 'synthetic-error',
    opaqueProviderId: 'synthetic-id',
  }), { health: 'action_required', coverage: 'incomplete' });
});
