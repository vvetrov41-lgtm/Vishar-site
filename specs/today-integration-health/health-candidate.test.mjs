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
  ['non-inbox provider needs no inbox event', { requiresInboxReconciliation: false, inboxReconciled: undefined }, { health: 'connected', coverage: 'fresh' }],
  ['non-inbox provider preserves stale coverage after a confirmed read', { requiresInboxReconciliation: false, inboxReconciled: undefined, freshness: 'stale' }, { health: 'connected', coverage: 'stale' }],
  ['non-inbox provider preserves unknown coverage', { requiresInboxReconciliation: false, inboxReconciled: undefined, freshness: 'unknown' }, { health: 'connected', coverage: 'unknown' }],
  ['non-inbox provider with missing freshness does not report healthy coverage', { requiresInboxReconciliation: false, inboxReconciled: undefined, freshness: undefined }, { health: 'connected', coverage: 'unknown' }],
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

const generation = '12a0e8e9-cab7-4489-9a47-1fcdab88c33d';
const previous = 'fd438add-093a-4ea6-9084-f6e9ef5e3cb9';
const database = {
  ...gmail,
  generation,
  providerRead: proof(generation, '9007199254740992'),
  inboxReconciled: proof(generation, '9007199254740993'),
};
for (const [name, overrides, expected] of [
  ['current PostgreSQL UUID and adjacent BIGINTs above MAX_SAFE_INTEGER recover', {}, { health: 'connected', coverage: 'fresh' }],
  ['previous-generation provider read is rejected despite a later current receipt', { providerRead: proof(previous, '9007199254740992') }, verifying],
  ['previous-generation receipt cannot clear current binding', { inboxReconciled: proof(previous, '9007199254740993') }, verifying],
  ['UUID lookalikes and malformed generations do not recover', { generation: 'generation-1', providerRead: proof('generation-1', '8'), inboxReconciled: proof('generation-1', '9') }, verifying],
  ['numerical sequence order, not text order, controls recovery', { providerRead: proof(generation, '9'), inboxReconciled: proof(generation, '10') }, { health: 'connected', coverage: 'fresh' }],
  ['equal high sequence cannot establish ordering', { inboxReconciled: proof(generation, '9007199254740992') }, verifying],
  ['out-of-order high sequence cannot establish ordering', { inboxReconciled: proof(generation, '9007199254740991') }, verifying],
  ['maximum positive signed PostgreSQL bigint is accepted', { inboxReconciled: proof(generation, '9223372036854775807') }, { health: 'connected', coverage: 'fresh' }],
  ['mixed safe numeric and exact decimal sequence representations compare losslessly', { providerRead: proof(generation, Number.MAX_SAFE_INTEGER) }, { health: 'connected', coverage: 'fresh' }],
]) {
  test(name, () => assert.deepEqual(projectHealth({ ...database, ...overrides }), expected));
}

for (const malformed of [
  9007199254740992, -1, 1.5, Infinity, '-1', '+1', '01', '1.0', '1e6', '', '1\n',
  ' 1', '9223372036854775808', '99999999999999999999',
]) {
  test(`invalid provider or receipt sequence is rejected: ${JSON.stringify(malformed)}`, () => {
    assert.deepEqual(projectHealth({ ...database, providerRead: proof(generation, malformed) }), verifying);
    assert.deepEqual(projectHealth({ ...database, inboxReconciled: proof(generation, malformed) }), verifying);
  });
}

const unknownIncomplete = { health: 'unknown', coverage: 'incomplete' };
for (const invalid of [undefined, null, 0, 1, '', 'false', 'true', {}, []]) {
  test(`invalid expectation cannot suppress warning: ${JSON.stringify(invalid)}`, () => {
    assert.deepEqual(projectHealth({ ...gmail, expected: invalid }), unknownIncomplete);
  });
  test(`invalid reconciliation policy cannot clear warning: ${JSON.stringify(invalid)}`, () => {
    assert.deepEqual(projectHealth({ ...gmail, requiresInboxReconciliation: invalid, inboxReconciled: undefined }), unknownIncomplete);
    assert.deepEqual(projectHealth({ ...gmail, requiresInboxReconciliation: invalid }), unknownIncomplete);
  });
}

test('absent policy and expectation remain distinct from explicit false', () => {
  const { requiresInboxReconciliation, ...withoutPolicy } = gmail;
  const { expected, ...withoutExpectation } = gmail;
  assert.deepEqual(projectHealth({ ...withoutPolicy, inboxReconciled: undefined }), unknownIncomplete);
  assert.deepEqual(projectHealth(withoutExpectation), unknownIncomplete);
  assert.deepEqual(projectHealth(undefined), unknownIncomplete);
  assert.deepEqual(projectHealth({ ...gmail, requiresInboxReconciliation: false, inboxReconciled: undefined }), { health: 'connected', coverage: 'fresh' });
  assert.deepEqual(projectHealth({ ...gmail, requiresInboxReconciliation: false, providerRead: undefined }), verifying);
});

test('known lifecycle and intentional exclusions retain their precedence', () => {
  assert.deepEqual(projectHealth({ ...gmail, expected: false, requiresInboxReconciliation: undefined }), null);
  assert.deepEqual(projectHealth({ ...gmail, lifecycle: 'disabled', requiresInboxReconciliation: undefined }), null);
  assert.deepEqual(projectHealth({ ...gmail, lifecycle: 'action_required', requiresInboxReconciliation: undefined }), { health: 'action_required', coverage: 'incomplete' });
});
