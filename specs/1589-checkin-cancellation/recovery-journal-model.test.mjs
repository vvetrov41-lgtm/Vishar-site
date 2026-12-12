import test from 'node:test';
import assert from 'node:assert/strict';
import { projectRecovery } from './recovery-journal-model.mjs';
const scope = { actorId: 'actor-a', artistId: 'artist-a', sessionId: 'session-a', jobId: 'job-a' };
const attempt = { ...scope, operationId: 'attempt-a', revision: 'revision-a' };
const localClear = { scope, state: 'clear' };
const localPending = { scope, state: 'pending', attempt };
const serverClear = { scope, state: 'clear', revision: 'revision-b', canCancel: true };
const serverPending = { ...serverClear, state: 'pending', canCancel: false, attempt };
const unavailable = { state: 'unavailable', canCancel: false };
const pending = { state: 'pending', canCancel: false, attempt };
const cases = [
  ['verified clear plus eligible server', localClear, serverClear, { state: 'clear', canCancel: true }],
  ['verified clear plus ineligible server', localClear, { ...serverClear, canCancel: false }, { state: 'clear', canCancel: false }],
  ['local pending survives server clear', localPending, serverClear, pending],
  ['matching pending', localPending, serverPending, pending],
  ['projection retains only allowlisted attempt fields', { ...localPending, attempt: { ...attempt, extra: 'synthetic ignored' } }, serverClear, pending],
  ['different attempt cannot rearm', localPending, { ...serverPending, attempt: { ...attempt, operationId: 'other' } }, unavailable],
  ['server pending requires durable restoration first', localClear, serverPending, unavailable],
  ['missing journal', undefined, serverClear, unavailable],
  ['new or evicted journal', { scope, state: 'uninitialized' }, serverClear, unavailable],
  ['storage unavailable', { scope, state: 'unavailable' }, serverClear, unavailable],
  ['server unavailable', localPending, { ...serverClear, state: 'unavailable' }, unavailable],
  ['other authenticated actor', { ...localPending, scope: { ...scope, actorId: 'other' } }, serverClear, unavailable],
  ['foreign attempt in same record', { ...localPending, attempt: { ...attempt, artistId: 'other' } }, serverClear, unavailable],
  ['malformed pending', { ...localPending, attempt: { ...attempt, revision: '' } }, serverClear, unavailable],
  ['server missing revision', localClear, { ...serverClear, revision: '' }, unavailable],
  ['invalid server eligibility', localClear, { ...serverClear, canCancel: 'true' }, unavailable],
  ['contradictory server pending', localPending, { ...serverPending, canCancel: true }, unavailable],
  ['contradictory local clear', { ...localClear, attempt }, serverClear, unavailable],
];
for (const [name, local, server, expected] of cases) {
  test(name, () => assert.deepEqual(projectRecovery(scope, local, server), expected));
}
