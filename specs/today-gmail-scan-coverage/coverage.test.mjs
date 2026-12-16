import assert from 'node:assert/strict';
import test from 'node:test';
import { assessPage, advancePage } from './coverage.mjs';

const observed = (id, disposition = 'included') => ({ requestedId: id, returnedId: id, readOk: true, disposition });
const page = (listing, observations = [], extra = {}) => ({ listing, observations, budgetExhausted: false, ...extra });
const listing = { messages: [{ id: 'msg1' }] };
const ok = [observed('msg1')];
for (const [name, input, expected] of [
  ['explicit empty', page({ messages: [] }), 'enumerated'],
  ['missing page', null, 'incomplete'],
  ['contradictory empty estimate', page({ messages: [], resultSizeEstimate: 1 }), 'incomplete'],
  ['sparse listed ids', page({ messages: Array(1) }), 'incomplete'],
  ['provider empty shape', page({ resultSizeEstimate: 0 }), 'enumerated'],
  ['missing messages without zero evidence', page({}), 'incomplete'],
  ['malformed messages', page({ messages: null }), 'incomplete'],
  ['failed read is not empty', page(listing, [{ ...ok[0], readOk: false }]), 'incomplete'],
  ['missing read', page(listing), 'incomplete'],
  ['invalid id', page({ messages: [{ id: '!' }] }), 'incomplete'],
  ['duplicate listed id', page({ messages: [{ id: 'msg1' }, { id: 'msg1' }] }, ok), 'incomplete'],
  ['mismatched provider response', page(listing, [{ ...ok[0], returnedId: 'msg2' }]), 'incomplete'],
  ['unknown parser disposition', page(listing, [observed('msg1', 'unknown')]), 'incomplete'],
  ['explicit verified exclusion', page(listing, [observed('msg1', 'verified_excluded')]), 'enumerated'],
  ['extra metadata receipt', page(listing, [...ok, observed('msg2')]), 'incomplete'],
  ['unresolved duplicate receipt', page({ messages: [{ id: 'msg1' }, { id: 'msg2' }] }, [...ok, ...ok]), 'incomplete'],
  ['complete single page', page(listing, ok), 'enumerated'],
  ['next page not complete', page({ ...listing, nextPageToken: 'page-2' }, ok), 'more_pages'],
  ['empty page with continuation', page({ messages: [], nextPageToken: 'page-2' }), 'more_pages'],
  ['malformed cursor', page({ ...listing, nextPageToken: null }, ok), 'incomplete'],
  ['budget exhausted', page(listing, ok, { budgetExhausted: true }), 'incomplete'],
  ['unknown budget', page(listing, ok, { budgetExhausted: undefined }), 'incomplete'],
  ['over limit', page({ messages: [{ id: 'msg1' }, { id: 'msg2' }] }, [...ok, observed('msg2')], { limit: 1 }), 'incomplete'],
  ['expanded run budget not accepted', page(listing, ok, { limit: 21 }), 'incomplete'],
]) {
  test(name, () => assert.equal(assessPage(input).status, expected));
}

const state = { binding: 'binding-A', window: 'window-A', cursor: null, seenCursors: [] };
const scoped = (s, listing, observations = [], extra = {}) => ({ ...page(listing, observations), binding: s.binding, window: s.window, cursor: s.cursor, ...extra });
test('continue then enumerate, not a recovery receipt', () => {
  const first = advancePage(state, scoped(state, { ...listing, nextPageToken: 'page-2' }, ok));
  assert.equal(first.status, 'more_pages');
  const next = first.nextState;
  assert.deepEqual(state.seenCursors, []);
  assert.deepEqual(next.seenCursors, ['page-2']);
  const failed = advancePage(next, scoped(next, listing));
  assert.equal(failed.status, 'incomplete');
  assert.equal('nextState' in failed, false);
  assert.deepEqual(advancePage(next, scoped(next, listing, ok)), { status: 'enumerated' });
});
for (const [name, extra] of [['rebind', { binding: 'binding-B' }], ['window change', { window: 'window-B' }], ['wrong cursor', { cursor: 'unexpected' }]]) {
  test(name, () => assert.equal(advancePage(state, scoped(state, listing, ok, extra)).status, 'incomplete'));
}
test('repeated cursor does not advance', () => {
  const next = { ...state, cursor: 'page-2', seenCursors: ['page-2'] };
  assert.deepEqual(advancePage(next, scoped(next, { ...listing, nextPageToken: 'page-2' }, ok)), { status: 'incomplete', reason: 'cursor_cycle' });
});
test('malformed checkpoint does not advance', () => {
  const next = { ...state, cursor: 'page-2', seenCursors: [] };
  assert.equal(advancePage(next, scoped(next, listing, ok)).status, 'incomplete');
});
test('enumeration cannot claim durable commit or expose observations', () => {
  assert.deepEqual(advancePage(state, scoped(state, listing, ok)), { status: 'enumerated' });
});

test('bounded continuation stops without claiming enumeration', () => {
  const seenCursors = Array.from({ length: 500 }, (_, i) => `page-${i}`);
  const next = { ...state, cursor: seenCursors.at(-1), seenCursors };
  assert.deepEqual(advancePage(next, scoped(next, { ...listing, nextPageToken: 'page-500' }, ok)), { status: 'incomplete', reason: 'cursor_limit' });
});

test('reject sparse checkpoint before enumerating a page', () => {
  const next = { ...state, cursor: 'page-2', seenCursors: [, 'page-2'] };
  assert.deepEqual(advancePage(next, scoped(next, { messages: [] })), { status: 'incomplete', reason: 'scope_or_checkpoint_mismatch' });
});

test('restored checkpoints stay within the cursor budget even on the last page', () => {
  const restored = (count) => {
    const seenCursors = Array.from({ length: count }, (_, i) => `page-${i}`);
    return { ...state, cursor: seenCursors.at(-1), seenCursors };
  };
  const atLimit = restored(500);
  assert.deepEqual(advancePage(atLimit, scoped(atLimit, { messages: [] })), { status: 'enumerated' });
  const overLimit = restored(501);
  assert.deepEqual(advancePage(overLimit, scoped(overLimit, { messages: [] })), { status: 'incomplete', reason: 'cursor_limit' });
});
