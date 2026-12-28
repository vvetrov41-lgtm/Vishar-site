import assert from 'node:assert/strict';
import { createHmac, webcrypto } from 'node:crypto';
import { test } from 'node:test';
import { admitReviewer, claimReviewState, admitConnectedAccount, inspectReviewInbound, reserveReviewReply } from '../workers/lib/instagram-review-policy.js';
import { onRequest } from '../admin/functions/api/instagram/meta-review/reviewer.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const now = Date.parse('2030-01-01T12:00:00Z');
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const config = Object.freeze({ enabled: true, reviewerId: id, expiresAt: now + 3600000,
  professionalId: '111111', peerId: '222222', excludedIds: ['333333','444444'] });
const sessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const newSession = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const auth = Object.freeze({ verified: true, userId: id, sessionId, profileCount: 0, membershipCount: 0 });
const state = Object.freeze({ state: 'a'.repeat(64), reviewerId: id, sessionId,
  professionalId: config.professionalId, peerId: config.peerId, consumed: false,
  createdAt: now - 2000, expiresAt: now + 2000 });
const fakeSigningKey = 'synthetic-fixture-only-key';
function signed(message = {}, item = {}, entry = {}) {
  const event = { object: 'instagram', entry: [{ id: config.professionalId,
    messaging: [{ sender: { id: config.peerId }, recipient: { id: config.professionalId },
      timestamp: now - 1000, message: { mid: 'synthetic-mid-001', text: 'fixture', ...message }, ...item }], ...entry }] };
  const raw = new TextEncoder().encode(JSON.stringify(event));
  const signature = 'sha256=' + createHmac('sha256', fakeSigningKey).update(raw).digest('hex');
  return { raw, signature };
}
async function inspect(x, cfg = config, a = auth) {
  return inspectReviewInbound(cfg, a, x.raw, x.signature, fakeSigningKey, now);
}

test('dormant endpoint never uses credentials, storage or network', async () => {
  const res = onRequest({ env: new Proxy({}, { get() { throw Error('unexpected env access'); } }) });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal((await res.json()).error, 'review_not_available');
});

test('positive reviewer pin only; expiry, role and production accounts denied', () => {
  assert.equal(admitReviewer(config, auth, now).ok, true);
  for (const c of [{...config, enabled: false}, {...config, expiresAt: now}, {...config, professionalId: '333333'},
    {...config, peerId: '444444'}, {...config, excludedIds: ['333333']}]) assert.equal(admitReviewer(c, auth, now).ok, false);
  for (const a of [{...auth, verified: false}, {...auth, profileCount: 1}, {...auth, membershipCount: 1},
    {...auth, membershipCount: undefined}, {...auth,sessionId:undefined}, {...auth, userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}]) {
    assert.equal(admitReviewer(config, a, now).ok, false);
  }
});

test('server-owned state bound to session and account, no replay; exact token identity', () => {
  const claim = claimReviewState(config, auth, state, state.state, now);
  assert.equal(claim.ok, true);
  assert.equal(claimReviewState(config, auth, claim.next, state.state, now).ok, false);
  assert.equal(claimReviewState(config, {...auth,sessionId:newSession}, state, state.state, now).ok, false);
  assert.equal(claimReviewState(config, auth, {...state, professionalId: '999999'}, state.state, now).ok, false);
  assert.equal(claimReviewState(config, auth, state, 'b'.repeat(64), now).ok, false);
  assert.equal(claimReviewState(config, auth, {...state, expiresAt: now}, state.state, now).ok, false);
  const account = { professionalId: config.professionalId, verifiedByToken: true,
    permissions: ['instagram_business_basic','instagram_business_manage_messages'] };
  assert.equal(admitConnectedAccount(config, auth, account, now).ok, true);
  assert.equal(admitConnectedAccount(config, auth, {...account, professionalId: '999999'}, now).ok, false);
  assert.equal(admitConnectedAccount(config, auth, {...account, permissions: ['instagram_business_basic']}, now).ok, false);
  assert.equal(admitConnectedAccount(config, auth, {...account, permissions: [...account.permissions, 'instagram_business_manage_comments']}, now).ok, false);
});

test('actual HMAC verifier only admits exact recent synthetic envelope metadata', async () => {
  const x = signed();
  const r = await inspect(x);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.evidence).sort(), ['eventAt','messageId','peerId','professionalId','receivedAt','reviewerId','sessionId','signatureVerified']);
  assert.equal(await inspect({...x, signature: 'sha256=' + '0'.repeat(64)}).then(r=>r.ok), false);
  for (const y of [signed({}, {sender:{id:'999999'}}), signed({}, {recipient:{id:'999999'}}),
    signed({}, {}, {id:'333333'}), signed({is_echo:true}), signed({}, {reaction:{mid:'synthetic-mid-001'}}),
    signed({}, {timestamp:now-86400001}), signed({attachments:[{type:'image'}]}), signed({attachments:{type:'image'}}), signed({attachments:'malformed'}), signed({attachments:null}),
    signed({is_echo:'false'}), signed({is_deleted:1}), signed({is_unsupported:null})]) {
    assert.equal((await inspect(y)).ok, false);
  }
});

test('exact one-shot reservation, no duplicate or cross-account/scope or late reply', async () => {
  const {evidence} = await inspect(signed());
  const ledger = { reviewerId:id, sessionId, professionalId:config.professionalId, peerId:config.peerId,
    messageId:evidence.messageId, attempt:'unclaimed' };
  const r = reserveReviewReply(config, auth, evidence, ledger, now);
  assert.equal(r.ok, true);
  assert.equal(r.next.attempt, 'consumed');
  assert.equal(reserveReviewReply(config, auth, evidence, r.next, now).ok, false);
  assert.equal(reserveReviewReply(config, {...auth,sessionId:newSession}, evidence, ledger, now).ok, false);
  assert.equal(reserveReviewReply(config, auth, {...evidence, peerId:'999999'}, ledger, now).ok, false);
  assert.equal(reserveReviewReply(config, auth, {...evidence, eventAt:now-86400000}, ledger, now).ok, false);
  assert.equal(reserveReviewReply(config, auth, evidence, {...ledger,messageId:'different-mid'}, now).ok, false);
});
