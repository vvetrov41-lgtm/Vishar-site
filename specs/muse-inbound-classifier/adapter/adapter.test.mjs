// Muse Inbound Message Classifier — data-plane adapter candidate (phase 3).
// Test suite: node --test adapter/adapter.test.mjs
// Synthetic data only. Every test starts a fresh adapter on an ephemeral
// localhost port with a fresh in-memory SQLite DB. No network calls leave
// the process; no GitHub, no Gmail, no Bridge anywhere in the path.
// Lease expiry is tested via the TEST-ONLY __testExpireLease / __testAgeTask
// helpers (direct DB lease manipulation) — the suite never waits 45 minutes.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createAdapter } from './server.mjs';
import { openDb, resignalSweep } from './db.mjs';
import {
  validateIntake, insertTask, computeSpecSha256, computePayloadSha256,
  envelopeByteSize, ENVELOPE_CAP_BYTES, redactText,
} from './intake.mjs';
import { applyGate, evaluateDecision } from './gate.mjs';
import { evaluateDecision as vendorGate } from '../vendor/decision-candidate.real.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
const HEAD_SHA = 'b'.repeat(40);
const KEYS = {
  vladimir: { key: 'TEST-ONLY-vladimir-adapter-key-0001', testOnly: true },
  kristina: { key: 'TEST-ONLY-kristina-adapter-key-0002', testOnly: true },
  crm: { key: 'TEST-ONLY-crm-receipt-key-0003', testOnly: true },
  admin: { key: 'TEST-ONLY-admin-key-0004', testOnly: true },
};
const K_V = `Bearer ${KEYS.vladimir.key}`;
const K_K = `Bearer ${KEYS.kristina.key}`;
const K_CRM = `Bearer ${KEYS.crm.key}`;
const K_ADMIN = `Bearer ${KEYS.admin.key}`;

// Provider-native IDs used in fixtures. They MUST NEVER appear in any
// worker-visible response (req. 4). All are synthetic TEST values.
const PROVIDER_IDS = [
  'TEST-PROVIDER-gmail-msg-0001', 'TEST-PROVIDER-gmail-thread-0001', 'TEST-PROVIDER-gmail-sender-0001',
  'TEST-PROVIDER-ig-msg-0002', 'TEST-PROVIDER-ig-thread-0002', 'TEST-PROVIDER-ig-sender-0002',
];

let n = 0;
function makeInput(overrides = {}) {
  n += 1;
  const artist = overrides.artist ?? 'vladimir';
  const channel = overrides.channel ?? 'gmail';
  return {
    delivery_id: overrides.delivery_id ?? `test-delivery-${n}`,
    task: {
      task_id: overrides.task_id ?? `cls-20261206-${String(1000 + n)}`,
      rev: overrides.rev ?? 1,
      kind: overrides.kind ?? 'inbound-classify',
      repo: 'vishar-crm-adapter',
      branch: 'main',
      head_sha: HEAD_SHA,
      requested_by: 'crm-adapter',
      delivery: 'adapter',
      scope: overrides.scope ?? `artist=${artist};channel=${channel}`,
      deliverable: 'classification-result',
      ...(overrides.spec_sha256 !== undefined ? { spec_sha256: overrides.spec_sha256 } : {}),
      ...(overrides.taskExtra ?? {}),
    },
    payload: {
      channel,
      artist,
      language: overrides.language ?? 'en',
      text: overrides.text ?? 'Hi, how much for a small one?',
      thread_context: overrides.thread_context ?? [],
      known_client: overrides.known_client ?? false,
      context_fresh: overrides.context_fresh ?? true,
      attachment_meta: [],
      queued_at: '2026-12-06T22:00:00.000Z',
      ...(overrides.subject ? { subject: overrides.subject } : {}),
      ...(overrides.payloadExtra ?? {}),
    },
    provider: {
      message_id: overrides.provider_message_id ?? `TEST-PROVIDER-${channel}-msg-${n}`,
      thread_id: overrides.provider_thread_id ?? `TEST-PROVIDER-${channel}-thread-${n}`,
      sender_id: overrides.provider_sender_id ?? `TEST-PROVIDER-${channel}-sender-${n}`,
    },
  };
}

function seedTask(db, input) {
  const v = validateIntake(input, { db });
  assert.equal(v.ok, true, `seed failed: ${JSON.stringify(v)}`);
  insertTask(db, v, input.delivery_id);
  return v;
}

// --- HTTP adapter per test -------------------------------------------------
let adapter;
let base;
beforeEach(async () => {
  adapter = createAdapter({ dbPath: ':memory:', keys: KEYS, rateLimitPerMin: 100000 });
  const info = await adapter.listen(0);
  base = info.url;
});
afterEach(async () => { await adapter.close(); });

async function call(method, path, { key = null, body = undefined } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(key ? { Authorization: key } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, json, text };
}

function assertNoProviderIds(anything, label) {
  const s = typeof anything === 'string' ? anything : JSON.stringify(anything);
  for (const id of PROVIDER_IDS) assert.ok(!s.includes(id), `${label}: provider ID leaked: ${id}`);
  assert.ok(!s.includes('TEST-PROVIDER'), `${label}: TEST-PROVIDER marker leaked`);
}

// Claim a task and return { runId, token, payloadSha }.
async function claimTask(dedupKey, key = K_V, runId = `run-${++n}`) {
  const claim = await call('POST', '/v1/claim', { key, body: { dedup_key: dedupKey, run_id: runId } });
  assert.equal(claim.status, 200, `claim failed: ${JSON.stringify(claim.json)}`);
  return { runId, token: claim.json.fencing_token };
}
async function fetchTask(dedupKey, runId, token, key = K_V) {
  const f = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(dedupKey)}&run_id=${encodeURIComponent(runId)}&fencing_token=${token}`, { key });
  assert.equal(f.status, 200, `fetch failed: ${JSON.stringify(f.json)}`);
  return f.json;
}

// ===========================================================================
// Intake validation (contract §1.3, req. 6) — pure, no HTTP
// ===========================================================================
test('intake: valid input accepted, dedup key + payload digest recompute', () => {
  const db = openDb(':memory:');
  const input = makeInput();
  const v = validateIntake(input, { db });
  assert.equal(v.ok, true);
  assert.match(v.dedup_key, /^cls:cls-20261206-\d+:rev1:[0-9a-f]{64}$/);
  assert.equal(v.dedup_key, `cls:${v.block.task_id}:rev${v.block.rev}:${computeSpecSha256(v.block)}`);
  assert.equal(v.payload_sha256, computePayloadSha256(v.payload));
  assert.equal(v.spec_sha256, computeSpecSha256(v.block));
  // Opaque refs: worker-visible refs are fresh opaque strings, never provider IDs.
  assert.ok(!v.payload.message_ref.includes('TEST-PROVIDER'));
  assert.ok(v.payload.message_ref.startsWith('mref-'));
  assert.ok(v.payload.thread_ref.startsWith('tref-'));
  assert.ok(v.payload.sender_ref.startsWith('sref-'));
  assert.equal(v.opaque_map.length, 3);
  db.close();
});

test('intake: rejection codes — no-spec, invalid-kind, invalid-scope', () => {
  const db = openDb(':memory:');
  assert.equal(validateIntake({ delivery_id: 'x', payload: {} }, { db }).dropped, 'no-spec');
  assert.equal(validateIntake({ delivery_id: 'x' }, { db }).dropped, 'no-spec');
  assert.equal(validateIntake(null, { db }).dropped, 'invalid-json');
  assert.equal(validateIntake(makeInput({ kind: 'engineering-task' }), { db }).dropped, 'invalid-kind');
  assert.equal(validateIntake(makeInput({ scope: 'artist=vladimir' }), { db }).dropped, 'invalid-scope');
  assert.equal(validateIntake(makeInput({ scope: 'artist=vladimir;channel=telegram' }), { db }).dropped, 'invalid-scope');
  const mismatch = makeInput({ artist: 'vladimir' });
  mismatch.payload.artist = 'kristina';
  assert.equal(validateIntake(mismatch, { db }).dropped, 'invalid-scope');
  db.close();
});

test('intake: rejection codes — hash-mismatch, ambiguous-spec', () => {
  const db = openDb(':memory:');
  const bad = makeInput({ spec_sha256: '0'.repeat(64) });
  assert.equal(validateIntake(bad, { db }).dropped, 'hash-mismatch');
  const good = makeInput();
  const withHash = { ...good, task: { ...good.task, spec_sha256: computeSpecSha256(good.task) } };
  assert.equal(validateIntake(withHash, { db }).ok, true);
  assert.equal(validateIntake({ delivery_id: 'x', tasks: [makeInput().task, makeInput().task] }, { db }).dropped, 'ambiguous-spec');
  assert.equal(validateIntake({ delivery_id: 'x', task: makeInput().task, spec: {} }, { db }).dropped, 'ambiguous-spec');
  db.close();
});

test('intake: rejection codes — secret-in-payload (unredactable secrets)', () => {
  const db = openDb(':memory:');
  const privateMarker = ['-----BEGIN RSA', ' PRIVATE KEY-----'].join('');
  assert.equal(validateIntake(makeInput({ text: 'here is the key '+privateMarker+' synthetic' }), { db }).dropped, 'secret-in-payload');
  const syntheticJwt = ['eyJ'+'a'.repeat(20),'b'.repeat(20),'c'.repeat(20)].join('.');
  assert.equal(validateIntake(makeInput({ text: 'token '+syntheticJwt }), { db }).dropped, 'secret-in-payload');
  assert.equal(validateIntake(makeInput({ text: 'use this a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4' }), { db }).dropped, 'secret-in-payload');
  db.close();
});

test('intake: rejection codes — stale-rev and duplicate', () => {
  const db = openDb(':memory:');
  const first = makeInput({ task_id: 'cls-20261206-9001' });
  const v1 = seedTask(db, first);
  // Same dedup key again -> duplicate.
  const dup = validateIntake({ ...first, delivery_id: 'test-delivery-other' }, { db });
  assert.equal(dup.ok, false);
  assert.equal(dup.dropped, 'duplicate');
  assert.equal(dup.duplicate, true);
  // Same delivery_id, different task -> duplicate (protocol violation).
  const dupDelivery = validateIntake(makeInput({ delivery_id: first.delivery_id }), { db });
  assert.equal(dupDelivery.dropped, 'duplicate');
  // New rev supersedes; old rev with a different hash is stale-rev.
  const rev2 = makeInput({ task_id: 'cls-20261206-9001', rev: 2, delivery_id: 'test-delivery-rev2' });
  assert.equal(validateIntake(rev2, { db }).ok, true);
  insertTask(db, validateIntake(rev2, { db }), rev2.delivery_id);
  const stale = makeInput({ task_id: 'cls-20261206-9001', rev: 1, text: 'different text', delivery_id: 'test-delivery-stale' });
  assert.equal(validateIntake(stale, { db }).dropped, 'stale-rev');
  assert.equal(v1.dedup_key, first.task_id ? v1.dedup_key : v1.dedup_key);
  db.close();
});

test('intake: redaction rules (§9.1) — otp, secret, pii redacted, not rejected', () => {
  const r1 = redactText('Your verification code is 482913, please confirm. My email is test@example.com');
  assert.match(r1.text, /\[redacted:otp\]/);
  assert.match(r1.text, /\[redacted:pii\]/);
  assert.ok(!r1.text.includes('482913'));
  assert.ok(!r1.text.includes('test@example.com'));
  assert.equal(r1.redactions.otp, 1);
  assert.equal(r1.redactions.pii, 1);
  const r2 = redactText('password: hunter2 and api_key=sk-live-abcdefgh12345678, card 4111111111111111');
  assert.ok(!r2.text.includes('hunter2'));
  assert.ok(!r2.text.includes('4111111111111111'));
  assert.ok(r2.text.includes('[redacted:secret]'));
  assert.ok(r2.redactions.secret >= 2);
  const r3 = redactText('call me on +44 7700 900123 please');
  assert.match(r3.text, /\[redacted:pii\]/);
  assert.ok(!r3.text.includes('7700'));
  // A plain price question is NOT redacted.
  const r4 = redactText('Hi, how much for a small one? Price 140?');
  assert.equal(r4.text, 'Hi, how much for a small one? Price 140?');
  assert.deepEqual(r4.redactions, { otp: 0, secret: 0, pii: 0 });
  // Redaction at intake: text is stored redacted, digest covers redacted text.
  const db = openDb(':memory:');
  const v = validateIntake(makeInput({ text: 'code 482913, email test@example.com, hi' }), { db });
  assert.equal(v.ok, true);
  assert.ok(!v.payload.text.includes('482913'));
  assert.ok(v.payload.text.includes('[redacted:otp]'));
  assert.equal(v.payload_sha256, computePayloadSha256(v.payload));
  db.close();
});

test('intake: envelope cap 20 KiB boundary — just under, exactly at, just over', () => {
  const db = openDb(':memory:');
  // Thread context saturated with 3-byte chars so the boundary is reachable
  // within the 4000-char text cap; each € swapped for a я in the text adds
  // exactly 1 byte (3 vs 2 bytes UTF-8).
  const build = (euroCount) => {
    const text = '€'.repeat(euroCount) + 'я'.repeat(4000 - euroCount);
    const thread = Array.from({ length: 10 }, () => ({ message_ref: 'x', sender_ref: 'y', text: '€'.repeat(300), timestamp: new Date(Date.now()-3600000).toISOString() }));
    return makeInput({ text, thread_context: thread });
  };
  const base = validateIntake(build(0), { db });
  assert.equal(base.ok, true, JSON.stringify(base));
  const baseBytes = base.envelope_bytes;
  assert.ok(baseBytes < ENVELOPE_CAP_BYTES, `base ${baseBytes} should be under cap`);
  const kAt = ENVELOPE_CAP_BYTES - baseBytes;
  assert.ok(kAt > 0 && kAt < 4000, `kAt=${kAt} out of range, base=${baseBytes}`);
  const under = validateIntake(build(kAt - 1), { db });
  assert.equal(under.ok, true);
  assert.equal(under.envelope_bytes, ENVELOPE_CAP_BYTES - 1);
  const at = validateIntake(build(kAt), { db });
  assert.equal(at.ok, true, 'exactly at cap must be accepted');
  assert.equal(at.envelope_bytes, ENVELOPE_CAP_BYTES);
  const over = validateIntake(build(kAt + 1), { db });
  assert.equal(over.ok, false);
  assert.equal(over.dropped, 'oversize-payload');
  db.close();
});

test('intake: text truncated at 4000 chars with flag; thread entries at 300', () => {
  const db = openDb(':memory:');
  const v = validateIntake(makeInput({
    text: 'a'.repeat(5000),
    thread_context: [{ message_ref: 'x', sender_ref: 'y', text: 'b'.repeat(900), timestamp: new Date(Date.now()-3600000).toISOString() }],
  }), { db });
  assert.equal(v.ok, true);
  assert.equal(v.payload.text.length, 4000);
  assert.equal(v.payload.text_truncated, true);
  assert.equal(v.payload.thread_context[0].text.length, 300);
  assert.equal(v.payload.thread_context[0].text_truncated, true);
  db.close();
});

test('seed CLI: valid + rejected lines, stdout carries reason codes only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adapter-seed-'));
  const dbPath = join(dir, 'seed.db');
  const fxPath = join(dir, 'fx.jsonl');
  const good = makeInput({ task_id: 'cls-20261206-7001' });
  const bad = makeInput({ task_id: 'cls-20261206-7002', kind: 'engineering-task' });
  const badJson = '{not json';
  writeFileSync(fxPath, [JSON.stringify(good), JSON.stringify(bad), badJson, JSON.stringify(good)].join('\n') + '\n');
  const run = spawnSync(process.execPath, [join(DIR, 'seed.mjs'), '--db', dbPath, '--fixtures', fxPath], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  assert.equal(lines[0].accepted, true);
  assert.equal(lines[1].dropped, 'invalid-kind');
  assert.equal(lines[2].dropped, 'invalid-json');
  assert.equal(lines[3].dropped, 'duplicate');
  assert.equal(lines[3].duplicate, true);
  // Rejection lines carry no payload content.
  assert.ok(!run.stdout.includes('TEST-PROVIDER'));
  assert.ok(!run.stdout.includes(good.payload.text));
  // Re-running the same file: all four lines are now duplicates/rejections.
  const run2 = spawnSync(process.execPath, [join(DIR, 'seed.mjs'), '--db', dbPath, '--fixtures', fxPath], { encoding: 'utf8' });
  const lines2 = run2.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines2[0].dropped, 'duplicate');
});

// ===========================================================================
// Public endpoints
// ===========================================================================
test('GET /v1/pending: exact shape, metadata-free, generation moves', async () => {
  const p0 = await call('GET', '/v1/pending');
  assert.equal(p0.status, 200);
  assert.deepEqual(Object.keys(p0.json).sort(), ['digest', 'generation', 'has_pending', 'v']);
  assert.equal(p0.json.v, 1);
  assert.equal(p0.json.has_pending, false);
  assert.match(p0.json.digest, /^[0-9a-f]{12}$/);
  const v = seedTask(adapter.db, makeInput());
  const p1 = await call('GET', '/v1/pending');
  assert.equal(p1.json.has_pending, true);
  assert.ok(p1.json.generation > p0.json.generation);
  assert.notEqual(p1.json.digest, p0.json.digest);
  assertNoProviderIds(p1, 'pending');
  assert.ok(!JSON.stringify(p1.json).includes(v.dedup_key));
});

test('GET /v1/health: counters only, no IDs', async () => {
  const h = await call('GET', '/v1/health');
  assert.equal(h.status, 200);
  assert.equal(h.json.ok, true);
  assert.equal(h.json.adapter_ok, true);
  assert.equal(h.json.counters.queued, 0);
  assert.equal(h.json.counters.claimed, 0);
  seedTask(adapter.db, makeInput());
  const h2 = await call('GET', '/v1/health');
  assert.equal(h2.json.counters.queued, 1);
  assertNoProviderIds(h2, 'health');
});

test('unknown endpoints: no POST /v1/intake, no other routes', async () => {
  assert.equal((await call('POST', '/v1/intake', { key: K_CRM, body: {} })).status, 404);
  assert.equal((await call('GET', '/v1/tasks', { key: K_V })).status, 404);
  assert.equal((await call('GET', '/nope')).status, 404);
});

// ===========================================================================
// Discovery (F6) + per-artist scope (req. 1)
// ===========================================================================
test('GET /v1/next: routing only, artist-scoped, auth required', async () => {
  const vTask = seedTask(adapter.db, makeInput({ artist: 'vladimir', channel: 'gmail' }));
  const kTask = seedTask(adapter.db, makeInput({ artist: 'kristina', channel: 'whatsapp' }));
  assert.equal((await call('GET', '/v1/next')).status, 401);
  assert.equal((await call('GET', '/v1/next', { key: K_CRM })).status, 401);
  const nv = await call('GET', '/v1/next', { key: K_V });
  assert.equal(nv.status, 200);
  assert.deepEqual(Object.keys(nv.json.next).sort(), ['artist', 'channel', 'dedup_key', 'rev']);
  assert.equal(nv.json.next.dedup_key, vTask.dedup_key);
  assert.equal(nv.json.next.artist, 'vladimir');
  assert.ok(!JSON.stringify(nv.json).includes('how much'));
  assertNoProviderIds(nv, 'next/vladimir');
  const nk = await call('GET', '/v1/next', { key: K_K });
  assert.equal(nk.json.next.dedup_key, kTask.dedup_key);
  assert.equal(nk.json.next.artist, 'kristina');
});

test('GET /v1/next: empty queue returns next:null', async () => {
  const r = await call('GET', '/v1/next', { key: K_V });
  assert.deepEqual(r.json, { next: null });
});

// ===========================================================================
// Claim / lease / fencing (contract §2, req. 8)
// ===========================================================================
test('claim: happy path, duplicate same-run renewal, other-run conflict', async () => {
  const v = seedTask(adapter.db, makeInput());
  const c1 = await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v.dedup_key, run_id: 'run-1' } });
  assert.equal(c1.status, 200);
  assert.equal(c1.json.claimed, true);
  assert.equal(c1.json.fencing_token, 1);
  assert.equal(c1.json.lease_seconds, 2700);
  const lease1 = c1.json.lease_until;
  const c2 = await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v.dedup_key, run_id: 'run-1' } });
  assert.equal(c2.status, 200);
  assert.equal(c2.json.duplicate, true);
  assert.equal(c2.json.fencing_token, 1, 'renewal must not change the token');
  assert.ok(c2.json.lease_until >= lease1);
  const c3 = await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v.dedup_key, run_id: 'run-2' } });
  assert.equal(c3.status, 409);
  assert.equal(c3.json.reason, 'already-claimed');
  assertNoProviderIds(c1, 'claim');
});

test('claim: cross-artist rejected BOTH directions (req. 1)', async () => {
  const vTask = seedTask(adapter.db, makeInput({ artist: 'vladimir' }));
  const kTask = seedTask(adapter.db, makeInput({ artist: 'kristina', channel: 'whatsapp' }));
  const a = await call('POST', '/v1/claim', { key: K_K, body: { dedup_key: vTask.dedup_key, run_id: 'run-x' } });
  assert.equal(a.status, 409);
  assert.equal(a.json.error, 'artist-mismatch');
  const b = await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: kTask.dedup_key, run_id: 'run-y' } });
  assert.equal(b.status, 409);
  assert.equal(b.json.error, 'artist-mismatch');
  // The tasks are still claimable by their own artist afterwards.
  assert.equal((await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: vTask.dedup_key, run_id: 'run-z' } })).status, 200);
});

test('claim: unknown task 404, no auth 401, bad body 400', async () => {
  const fake = `cls:cls-20261206-9999:rev1:${'a'.repeat(64)}`;
  assert.equal((await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: fake, run_id: 'r' } })).status, 404);
  const v = seedTask(adapter.db, makeInput());
  assert.equal((await call('POST', '/v1/claim', { body: { dedup_key: v.dedup_key, run_id: 'r' } })).status, 401);
  assert.equal((await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: 'nope', run_id: 'r' } })).status, 400);
  assert.equal((await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v.dedup_key } })).status, 400);
});

test('ack: renews lease, wrong token and no-claim rejected', async () => {
  const v = seedTask(adapter.db, makeInput());
  const { runId, token } = await claimTask(v.dedup_key);
  const a1 = await call('POST', '/v1/ack', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, phase: 'working' } });
  assert.equal(a1.status, 200);
  assert.equal(a1.json.acked, true);
  assert.equal(a1.json.fencing_token, token);
  assert.equal(a1.json.phase, 'working');
  const bad = await call('POST', '/v1/ack', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token + 9, phase: 'working' } });
  assert.equal(bad.status, 409);
  assert.equal(bad.json.error, 'stale-fencing-token');
  assert.equal((await call('POST', '/v1/ack', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, phase: 'sleeping' } })).status, 400);
  const v2 = seedTask(adapter.db, makeInput());
  assert.equal((await call('POST', '/v1/ack', { key: K_V, body: { dedup_key: v2.dedup_key, run_id: 'run-no', fencing_token: 1, phase: 'working' } })).status, 409);
});

test('lease expiry: expired lease returns task to queued; re-claim bumps epoch', async () => {
  const v = seedTask(adapter.db, makeInput());
  const { runId, token } = await claimTask(v.dedup_key);
  adapter.__testExpireLease(v.dedup_key);
  const p = await call('GET', '/v1/pending');
  assert.equal(p.json.has_pending, true, 'expired lease must return the task to queued');
  const c = await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v.dedup_key, run_id: 'run-fresh' } });
  assert.equal(c.status, 200);
  assert.equal(c.json.fencing_token, token + 1, 'new claim after expiry increments claim_epoch');
  assert.notEqual(c.json.lease_until, undefined);
  assert.notEqual(runId, 'run-fresh');
});

// ===========================================================================
// Claim-gated fetch (req. 2)
// ===========================================================================
test('fetch: no claim / wrong token / expired lease / revoked all fail; live claim succeeds', async () => {
  const v = seedTask(adapter.db, makeInput());
  const noClaim = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(v.dedup_key)}&run_id=r1&fencing_token=1`, { key: K_V });
  assert.equal(noClaim.status, 409);
  const { runId, token } = await claimTask(v.dedup_key);
  const wrongToken = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(v.dedup_key)}&run_id=${runId}&fencing_token=${token + 5}`, { key: K_V });
  assert.equal(wrongToken.status, 409);
  assert.equal(wrongToken.json.error, 'stale-fencing-token');
  const wrongRun = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(v.dedup_key)}&run_id=someone-else&fencing_token=${token}`, { key: K_V });
  assert.equal(wrongRun.status, 409);
  const env = await fetchTask(v.dedup_key, runId, token);
  assert.equal(env.task_id, v.block.task_id);
  assert.equal(env.payload_sha256, v.payload_sha256);
  assert.equal(env.spec_sha256, v.spec_sha256);
  assert.equal(computePayloadSha256(env.payload), v.payload_sha256, 'worker recomputes payload digest from fetched payload');
  assert.equal(computeSpecSha256(env), v.spec_sha256, 'worker recomputes spec hash from fetched envelope');
  assertNoProviderIds(env, 'task envelope');
  // Expired lease: fetch fails with lease-expired.
  adapter.__testExpireLease(v.dedup_key);
  const expired = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(v.dedup_key)}&run_id=${runId}&fencing_token=${token}`, { key: K_V });
  assert.equal(expired.status, 409);
  assert.equal(expired.json.error, 'lease-expired');
  // Revoked: fetch fails.
  const v2 = seedTask(adapter.db, makeInput());
  const c2 = await claimTask(v2.dedup_key);
  const rev = await call('POST', '/v1/admin/revoke', { key: K_ADMIN, body: { dedup_key: v2.dedup_key, reason: 'test revoke' } });
  assert.equal(rev.status, 200);
  const afterRevoke = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(v2.dedup_key)}&run_id=${c2.runId}&fencing_token=${c2.token}`, { key: K_V });
  assert.equal(afterRevoke.status, 409);
  assert.equal(afterRevoke.json.error, 'revoked');
});

test('fetch: cross-artist rejected BOTH directions (req. 1)', async () => {
  const vTask = seedTask(adapter.db, makeInput({ artist: 'vladimir' }));
  const kTask = seedTask(adapter.db, makeInput({ artist: 'kristina', channel: 'whatsapp' }));
  const cv = await claimTask(vTask.dedup_key, K_V);
  const ck = await claimTask(kTask.dedup_key, K_K);
  const a = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(vTask.dedup_key)}&run_id=${cv.runId}&fencing_token=${cv.token}`, { key: K_K });
  assert.equal(a.status, 409);
  assert.equal(a.json.error, 'artist-mismatch');
  const b = await call('GET', `/v1/task?dedup_key=${encodeURIComponent(kTask.dedup_key)}&run_id=${ck.runId}&fencing_token=${ck.token}`, { key: K_V });
  assert.equal(b.status, 409);
  assert.equal(b.json.error, 'artist-mismatch');
});

// ===========================================================================
// Report + gate (contract §3, req. 3, req. 7)
// ===========================================================================
async function reportFlow(input, resultOrError, { key = K_V } = {}) {
  const v = seedTask(adapter.db, input);
  const { runId, token } = await claimTask(v.dedup_key, key);
  const env = await fetchTask(v.dedup_key, runId, token, key);
  const body = {
    dedup_key: v.dedup_key, run_id: runId, fencing_token: token,
    payload_sha256: env.payload_sha256,
    ...(resultOrError.error ? { error: resultOrError.error } : { result: resultOrError }),
  };
  const rep = await call('POST', '/v1/report', { key, body });
  return { v, runId, token, env, rep };
}

test('report: high-confidence valid result -> shadow_suggestion / reported', async () => {
  const { rep } = await reportFlow(makeInput(), { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 });
  assert.equal(rep.status, 200);
  assert.equal(rep.json.reported, true);
  assert.equal(rep.json.routing, 'shadow_suggestion');
  const h = await call('GET', '/v1/health');
  assert.equal(h.json.counters.reported, 1);
});

test('report: gate branches — low confidence, mixed, uncertain, invalid pair, stale context', async () => {
  const low = await reportFlow(makeInput(), { category: 'potential_client', confidence: 0.82, mixed_intent: false, reason_code: 'price_interest', version: 1 });
  assert.equal(low.rep.json.routing, 'pending_review');
  assert.equal(low.rep.json.reason, 'uncertain');
  const mixed = await reportFlow(makeInput(), { category: 'new_enquiry', confidence: 0.97, mixed_intent: true, reason_code: 'tattoo_request', version: 1 });
  assert.equal(mixed.rep.json.routing, 'pending_review');
  assert.equal(mixed.rep.json.reason, 'uncertain');
  const unc = await reportFlow(makeInput(), { category: 'uncertain', confidence: 0.8, mixed_intent: false, reason_code: 'ambiguous', version: 1 });
  assert.equal(unc.rep.json.routing, 'pending_review');
  const badPair = await reportFlow(makeInput(), { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'price_interest', version: 1 });
  assert.equal(badPair.rep.json.routing, 'pending_review');
  assert.equal(badPair.rep.json.reason, 'inconsistent_result');
  const stale = await reportFlow(makeInput({ context_fresh: false }), { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 });
  assert.equal(stale.rep.json.routing, 'pending_review');
  assert.equal(stale.rep.json.reason, 'unavailable');
  const h = await call('GET', '/v1/health');
  assert.equal(h.json.counters.pending_review, 5);
});

test('report: error reports route to pending_review with the error code', async () => {
  const t = await reportFlow(makeInput(), { error: { code: 'model_timeout', detail: 'model call timed out' } });
  assert.equal(t.rep.status, 200);
  assert.equal(t.rep.json.routing, 'pending_review');
  assert.equal(t.rep.json.reason, 'model_timeout');
  const h2 = await reportFlow(makeInput(), { error: { code: 'hash_mismatch', detail: 'envelope hash failed re-verification' } });
  assert.equal(h2.rep.json.reason, 'hash_mismatch');
});

test('report: gate is the REAL vendor evaluateDecision (differential check)', () => {
  const samples = [
    [{ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 }, true],
    [{ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'price_interest', version: 1 }, true],
    [{ category: 'uncertain', confidence: 0.8, mixed_intent: false, reason_code: 'ambiguous', version: 1 }, true],
    [{ category: 'marketing_spam', confidence: 0.99, mixed_intent: false, reason_code: 'promotion', version: 1 }, true],
    [{ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 }, false],
  ];
  for (const [result, fresh] of samples) {
    assert.deepEqual(applyGate(result, fresh), vendorGate(result, { available: fresh, current: fresh }));
  }
});

test('report: forbidden action field -> 400, task stays claimed (req. 7)', async () => {
  const v = seedTask(adapter.db, makeInput());
  const { runId, token } = await claimTask(v.dedup_key);
  const env = await fetchTask(v.dedup_key, runId, token);
  const bad = await call('POST', '/v1/report', {
    key: K_V,
    body: {
      dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256,
      result: { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 },
      action: 'hide',
    },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, 'forbidden-field');
  // Task is still claimed: ack still works, and a clean report then succeeds.
  assert.equal((await call('POST', '/v1/ack', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, phase: 'working' } })).status, 200);
  const good = await call('POST', '/v1/report', {
    key: K_V,
    body: {
      dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256,
      result: { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 },
    },
  });
  assert.equal(good.status, 200);
});

test('report: payload digest binding (req. 3) — stale digest rejected, task stays claimed', async () => {
  const v = seedTask(adapter.db, makeInput());
  const { runId, token } = await claimTask(v.dedup_key);
  await fetchTask(v.dedup_key, runId, token);
  const staleDigest = await call('POST', '/v1/report', {
    key: K_V,
    body: {
      dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: '0'.repeat(64),
      result: { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 },
    },
  });
  assert.equal(staleDigest.status, 409);
  assert.equal(staleDigest.json.error, 'payload-digest-mismatch');
  assert.equal((await call('POST', '/v1/ack', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, phase: 'reporting' } })).status, 200);
});

test('report: idempotent repeat (duplicate:true) and report-conflict', async () => {
  const { v, runId, token, env, rep } = await reportFlow(makeInput(), { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 });
  assert.equal(rep.status, 200);
  const again = await call('POST', '/v1/report', {
    key: K_V,
    body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256, result: { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 } },
  });
  assert.equal(again.status, 200);
  assert.equal(again.json.duplicate, true);
  const recovered = await call('POST', '/v1/report', {
    key: K_V,
    body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256, recovered: true, result: { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 } },
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.json.duplicate, true);
  const conflict = await call('POST', '/v1/report', {
    key: K_V,
    body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256, result: { category: 'potential_client', confidence: 0.8, mixed_intent: false, reason_code: 'price_interest', version: 1 } },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error, 'report-conflict');
});

test('report: stale token, no claim, cross-artist, malformed body', async () => {
  const v = seedTask(adapter.db, makeInput());
  const { runId, token } = await claimTask(v.dedup_key);
  const env = await fetchTask(v.dedup_key, runId, token);
  const result = { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 };
  const stale = await call('POST', '/v1/report', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token + 3, payload_sha256: env.payload_sha256, result } });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error, 'stale-fencing-token');
  const v2 = seedTask(adapter.db, makeInput());
  const noClaim = await call('POST', '/v1/report', { key: K_V, body: { dedup_key: v2.dedup_key, run_id: 'run-z', fencing_token: 1, payload_sha256: v2.payload_sha256, result } });
  assert.equal(noClaim.status, 409);
  const cross = await call('POST', '/v1/report', { key: K_K, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256, result } });
  assert.equal(cross.status, 409);
  assert.equal(cross.json.error, 'artist-mismatch');
  const both = await call('POST', '/v1/report', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256, result, error: { code: 'model_timeout', detail: 'x' } } });
  assert.equal(both.status, 400);
  const neither = await call('POST', '/v1/report', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256 } });
  assert.equal(neither.status, 400);
});

// ===========================================================================
// Receipt + done (contract §3.4), revoke (§5.6), supersede (§5.4), re-signal
// ===========================================================================
test('receipt: report -> receipt -> done; duplicate receipt; receipt before report', async () => {
  const { v, rep } = await reportFlow(makeInput(), { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 });
  assert.equal(rep.status, 200);
  const r1 = await call('POST', '/v1/receipt', { key: K_CRM, body: { dedup_key: v.dedup_key, received_by: 'crm', received_at: '2026-12-06T23:00:00.000Z' } });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.done, true);
  const r2 = await call('POST', '/v1/receipt', { key: K_CRM, body: { dedup_key: v.dedup_key, received_by: 'crm', received_at: '2026-12-06T23:00:00.000Z' } });
  assert.equal(r2.json.duplicate, true);
  assert.equal(r2.json.done, true);
  // Worker key cannot post receipts.
  assert.equal((await call('POST', '/v1/receipt', { key: K_V, body: { dedup_key: v.dedup_key, received_by: 'crm', received_at: '2026-12-06T23:00:00.000Z' } })).status, 401);
  // Receipt BEFORE report: stored only; the report then completes to done.
  const v2 = seedTask(adapter.db, makeInput());
  const early = await call('POST', '/v1/receipt', { key: K_CRM, body: { dedup_key: v2.dedup_key, received_by: 'crm', received_at: '2026-12-06T23:01:00.000Z' } });
  assert.equal(early.status, 200);
  assert.equal(early.json.done, false);
  const { runId, token } = await claimTask(v2.dedup_key);
  const env2 = await fetchTask(v2.dedup_key, runId, token);
  const rep2 = await call('POST', '/v1/report', { key: K_V, body: { dedup_key: v2.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env2.payload_sha256, result: { category: 'potential_client', confidence: 0.8, mixed_intent: false, reason_code: 'price_interest', version: 1 } } });
  assert.equal(rep2.json.done, true);
  const h = await call('GET', '/v1/health');
  assert.equal(h.json.counters.done, 2);
});

test('revoke: admin only; revoked task never claims/fetches/reports; done cannot revoke', async () => {
  const v = seedTask(adapter.db, makeInput());
  assert.equal((await call('POST', '/v1/admin/revoke', { key: K_V, body: { dedup_key: v.dedup_key, reason: 'x' } })).status, 401);
  const r = await call('POST', '/v1/admin/revoke', { key: K_ADMIN, body: { dedup_key: v.dedup_key, reason: 'owner withdrew' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.revoked, true);
  assert.equal((await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v.dedup_key, run_id: 'run-1' } })).status, 409);
  const p = await call('GET', '/v1/pending');
  assert.equal(p.json.has_pending, false);
  const h = await call('GET', '/v1/health');
  assert.equal(h.json.counters.revoked, 1);
  // Done task cannot be revoked.
  const { v: v2 } = await reportFlow(makeInput(), { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 });
  await call('POST', '/v1/receipt', { key: K_CRM, body: { dedup_key: v2.dedup_key, received_by: 'crm', received_at: '2026-12-06T23:00:00.000Z' } });
  assert.equal((await call('POST', '/v1/admin/revoke', { key: K_ADMIN, body: { dedup_key: v2.dedup_key, reason: 'x' } })).status, 409);
});

test('supersede: new rev supersedes old; old rev cannot claim', async () => {
  const first = makeInput({ task_id: 'cls-20261206-8001' });
  const v1 = seedTask(adapter.db, first);
  const rev2 = makeInput({ task_id: 'cls-20261206-8001', rev: 2, delivery_id: 'test-delivery-rev2-8001' });
  const v2 = seedTask(adapter.db, rev2);
  assert.notEqual(v2.dedup_key, v1.dedup_key);
  const c = await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v1.dedup_key, run_id: 'run-old' } });
  assert.equal(c.status, 409);
  assert.equal(c.json.reason, 'superseded');
  assert.equal((await call('POST', '/v1/claim', { key: K_V, body: { dedup_key: v2.dedup_key, run_id: 'run-new' } })).status, 200);
  const h = await call('GET', '/v1/health');
  assert.equal(h.json.counters.superseded, 1);
});

test('re-signal: 60/120/180 then stale (contract §5.5)', async () => {
  const v = seedTask(adapter.db, makeInput());
  adapter.__testAgeTask(v.dedup_key, 61);
  let s = resignalSweep(adapter.db);
  assert.deepEqual(s.signalled, [v.dedup_key]);
  assert.deepEqual(s.staled, []);
  adapter.__testAgeTask(v.dedup_key, 121);
  s = resignalSweep(adapter.db);
  assert.deepEqual(s.signalled, [v.dedup_key]);
  adapter.__testAgeTask(v.dedup_key, 181);
  s = resignalSweep(adapter.db);
  assert.deepEqual(s.signalled, [v.dedup_key]);
  adapter.__testAgeTask(v.dedup_key, 200);
  s = resignalSweep(adapter.db);
  assert.deepEqual(s.signalled, []);
  assert.deepEqual(s.staled, [v.dedup_key]);
  const p = await call('GET', '/v1/pending');
  assert.equal(p.json.has_pending, false);
  const h = await call('GET', '/v1/health');
  assert.equal(h.json.counters.stale, 1);
  // A fresh task is not re-signalled before 60 minutes.
  const v2 = seedTask(adapter.db, makeInput());
  adapter.__testAgeTask(v2.dedup_key, 30);
  s = resignalSweep(adapter.db);
  assert.deepEqual(s.signalled, []);
  assert.deepEqual(s.staled, []);
});

// ===========================================================================
// Full flow + opacity sweep (req. 4)
// ===========================================================================
test('full flow: next -> claim -> fetch -> report -> receipt, no provider IDs anywhere', async () => {
  const v = seedTask(adapter.db, makeInput());
  const seen = [];
  const p = await call('GET', '/v1/pending');
  seen.push(['pending', p]);
  const nx = await call('GET', '/v1/next', { key: K_V });
  seen.push(['next', nx]);
  const { runId, token } = await claimTask(v.dedup_key);
  const env = await fetchTask(v.dedup_key, runId, token);
  seen.push(['task', { json: env }]);
  const rep = await call('POST', '/v1/report', { key: K_V, body: { dedup_key: v.dedup_key, run_id: runId, fencing_token: token, payload_sha256: env.payload_sha256, result: { category: 'potential_client', confidence: 0.82, mixed_intent: false, reason_code: 'price_interest', version: 1 } } });
  seen.push(['report', rep]);
  assert.equal(rep.json.routing, 'pending_review');
  const rc = await call('POST', '/v1/receipt', { key: K_CRM, body: { dedup_key: v.dedup_key, received_by: 'crm', received_at: '2026-12-06T23:00:00.000Z' } });
  seen.push(['receipt', rc]);
  assert.equal(rc.json.done, true);
  const h = await call('GET', '/v1/health');
  seen.push(['health', h]);
  for (const [label, r] of seen) assertNoProviderIds(r.json, `full-flow/${label}`);
  assert.equal(h.json.counters.done, 1);
});

test('intake: attachment metadata is closed type/count shape, never arbitrary content', async () => {
  for (const bad of [
    {type:'image',count:1,filename:'synthetic-private',content:'synthetic-body'},
    {type:'synthetic-address@example.test',count:1},
    {type:'image',count:'1'}, {type:'image',count:0}, {type:'image',count:1.5}
  ]) {
    const input=makeInput({payloadExtra:{attachment_meta:[bad]}});
    assert.deepEqual(validateIntake(input),{ok:false,dropped:'invalid-json'});
  }
  const v=seedTask(adapter.db,makeInput({payloadExtra:{attachment_meta:[{type:'image',count:1}]}}));
  const c=await claimTask(v.dedup_key);
  const f=await fetchTask(v.dedup_key,c.runId,c.token);
  assert.deepEqual(f.payload.attachment_meta,[{type:'image',count:1}]);
});

test('intake: recent history is latest ten, chronological, digest survives persistence', async () => {
  const now=Date.now();
  const prior=Array.from({length:12},(_,i)=>({text:'recent '+i,timestamp:new Date(now-(12-i)*60000).toISOString()}));
  const history=[...prior].reverse().concat({text:'too old',timestamp:new Date(now-8*86400000).toISOString()});
  const v=seedTask(adapter.db,makeInput({thread_context:history,payloadExtra:{queued_at:'2020-01-01T00:00:00.000Z'}}));
  const c=await claimTask(v.dedup_key);
  const f=await fetchTask(v.dedup_key,c.runId,c.token);
  assert.deepEqual(f.payload.thread_context.map(x=>x.text),prior.slice(-10).map(x=>x.text));
  assert.equal(computePayloadSha256(f.payload),v.payload_sha256);
  assert.ok(Date.parse(f.payload.queued_at)>=now);
});

test('intake: missing, malformed, impossible or future history timestamps are refused before hashing',()=>{
 for(const timestamp of [undefined,null,'yesterday','2026-02-30T00:00:00.000Z',new Date(Date.now()+86400000).toISOString()]){
  assert.deepEqual(validateIntake(makeInput({thread_context:[{text:'synthetic',timestamp}]})),{ok:false,dropped:'invalid-json'});
 }
});

// Actual HTTP port, isolated DB, no external provider or classifier calls.
test('CRM port: scoped admission, replay, result recovery and digest-bound receipt',async()=>{
 const keys={vladimir:{key:'synthetic-crm-vladimir-port-0001',testOnly:true},kristina:{key:'synthetic-crm-kristina-port-0002',testOnly:true}};
 const a=createAdapter({dbPath:':memory:',keys:KEYS,syntheticCrmPort:true,crmArtistKeys:keys,crmHeadSha:HEAD_SHA});
 const info=await a.listen(0);
 const send=async(method,path,key,body)=>{
  const res=await fetch(info.url+path,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:res.status,json:await res.json()};
 };
 const v=keys.vladimir.key,k=keys.kristina.key,w=KEYS.vladimir.key;
 const event_id='a1111111-1111-4111-8111-111111111111';
 const input={event_id,channel:'gmail',text:'Synthetic tattoo enquiry',known_client:false,context_fresh:true};
 const getResult=key=>send('GET','/v1/crm/result?event_id='+event_id,key);
 try{
  assert.equal((await send('POST','/v1/crm/intake',w,input)).status,401);
  const first=await send('POST','/v1/crm/intake',v,input);
  assert.equal(first.status,200);assert.equal(first.json.duplicate,false);
  const dup=await send('POST','/v1/crm/intake',v,input);
  assert.equal(dup.json.duplicate,true);assert.equal(dup.json.dedup_key,first.json.dedup_key);
  assert.equal((await send('POST','/v1/crm/intake',v,{...input,text:'changed'})).status,409);
  assert.equal((await getResult(k)).status,404);
  assert.equal((await send('POST','/v1/crm/receipt',v,{event_id,result_sha256:'0'.repeat(64)})).status,409);
  const dedup_key=first.json.dedup_key,run_id='synthetic-crm-run';
  const claim=await send('POST','/v1/claim',w,{dedup_key,run_id});
  assert.equal(claim.status,200);
  const fencing_token=claim.json.fencing_token;
  const task=await send('GET','/v1/task?dedup_key='+encodeURIComponent(dedup_key)+'&run_id='+run_id+'&fencing_token='+fencing_token,w);
  assert.equal(task.status,200);
  const report=await send('POST','/v1/report',w,{dedup_key,run_id,fencing_token,payload_sha256:task.json.payload_sha256,
    result:{category:'new_enquiry',confidence:.95,mixed_intent:false,reason_code:'tattoo_request',version:1}});
  assert.equal(report.status,200);
  const result=await getResult(v);assert.equal(result.json.decision.state,'shadow_suggestion');
  assert.deepEqual((await getResult(v)).json,result.json);
  assert.equal((await send('POST','/v1/receipt',KEYS.crm.key,{dedup_key,received_by:'crm',received_at:new Date().toISOString()})).status,403);
  assert.equal((await send('POST','/v1/crm/receipt',k,{event_id,result_sha256:result.json.result_sha256})).status,404);
  assert.equal((await send('POST','/v1/crm/receipt',v,{event_id,result_sha256:'0'.repeat(64)})).status,409);
  assert.equal((await send('POST','/v1/crm/receipt',v,{event_id,result_sha256:result.json.result_sha256})).json.done,true);
  assert.equal((await getResult(v)).json.status,'done');
  assert.equal((await getResult(v)).json.result_sha256,result.json.result_sha256);
  assert.equal((await send('POST','/v1/crm/receipt',v,{event_id,result_sha256:result.json.result_sha256})).json.duplicate,true);
  assert.equal(a.db.prepare('SELECT COUNT(*) n FROM tasks').get().n,1);
 }finally{await a.close();}
});
test('CRM port disabled in existing adapter by default',async()=>{
 assert.equal((await call('GET','/v1/crm/result?event_id=a1111111-1111-4111-8111-111111111111',{key:K_CRM})).status,404);
});

test('CRM port stores no arbitrary model output or error detail; replay remains exact',async()=>{
 const keys={vladimir:{key:'synthetic-crm-vladimir-port-0001',testOnly:true},kristina:{key:'synthetic-crm-kristina-port-0002',testOnly:true}};
 const a=createAdapter({dbPath:':memory:',keys:KEYS,syntheticCrmPort:true,crmArtistKeys:keys,crmHeadSha:HEAD_SHA});
 const info=await a.listen(0);
 const send=async(method,path,key,body)=>{
  const res=await fetch(info.url+path,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:res.status,json:await res.json()};
 };
 try{
  const w=KEYS.vladimir.key,v=keys.vladimir.key;
  for(const [n,output,reason] of [
    [1,{result:{category:'new_enquiry',confidence:.95,mixed_intent:false,reason_code:'tattoo_request',version:1,extra:'synthetic-private-detail'}},'invalid_result'],
    [2,{error:{code:'model_timeout',detail:'synthetic-private-detail'}},'model_timeout']
  ]){
   const event_id='a1111111-1111-4111-8111-11111111111'+n;
   const admission=await send('POST','/v1/crm/intake',v,{event_id,channel:'gmail',text:'Synthetic enquiry',known_client:false,context_fresh:true});
   assert.equal(admission.status,200);
   const {dedup_key,payload_sha256}=admission.json,run_id='synthetic-output-'+n;
   const claim=await send('POST','/v1/claim',w,{dedup_key,run_id});
   const body={dedup_key,run_id,payload_sha256,fencing_token:claim.json.fencing_token,...output};
   const report=await send('POST','/v1/report',w,body);assert.equal(report.status,200);
   assert.equal(report.json.routing,'pending_review');
   const stored=a.db.prepare('SELECT result_json FROM tasks WHERE dedup_key=?').get(dedup_key).result_json;
   assert.ok(!stored.includes('synthetic-private-detail'));
   assert.match(JSON.parse(stored).report_digest,/^[0-9a-f]{64}$/);
   const again=await send('POST','/v1/report',w,body);assert.equal(again.json.duplicate,true);
   const conflict=await send('POST','/v1/report',w,{...body,...(n===1?{result:{...output.result,extra:'changed'}}:{error:{...output.error,detail:'changed'}})});
   assert.equal(conflict.status,409);
   const result=await send('GET','/v1/crm/result?event_id='+event_id,v);
   assert.deepEqual(result.json.decision,{state:'pending_review',reason,visible:true});
  }
 }finally{await a.close();}
});

test('scoped receipt scrubs payload immediately, retention expires only scoped unconfirmed work',async()=>{
 const {sweepScopedRetention}=await import('./retention.mjs');
 const keys={vladimir:{key:'synthetic-crm-vladimir-port-0001',testOnly:true},kristina:{key:'synthetic-crm-kristina-port-0002',testOnly:true}};
 const a=createAdapter({dbPath:':memory:',keys:KEYS,syntheticCrmPort:true,crmArtistKeys:keys,crmHeadSha:HEAD_SHA});
 const info=await a.listen(0);
 const send=async(method,path,key,body)=>{
  const res=await fetch(info.url+path,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:res.status,json:await res.json()};
 };
 const v=keys.vladimir.key,w=KEYS.vladimir.key;
 try{
  const event_id='a1111111-1111-4111-8111-111111111119';
  const input={event_id,channel:'gmail',text:'Synthetic private body for deletion',known_client:false,context_fresh:true};
  const admission=(await send('POST','/v1/crm/intake',v,input)).json;
  const {dedup_key,payload_sha256}=admission,run_id='retention-test';
  const c=await send('POST','/v1/claim',w,{dedup_key,run_id});
  await send('POST','/v1/report',w,{dedup_key,run_id,payload_sha256,fencing_token:c.json.fencing_token,result:{category:'new_enquiry',confidence:.95,mixed_intent:false,reason_code:'tattoo_request',version:1}});
  const result=(await send('GET','/v1/crm/result?event_id='+event_id,v)).json;
  assert.equal((await send('POST','/v1/crm/receipt',v,{event_id,result_sha256:result.result_sha256})).json.done,true);
  const stored=a.db.prepare('SELECT payload_json,redactions_json FROM tasks WHERE dedup_key=?').get(dedup_key);
  assert.deepEqual(JSON.parse(stored.payload_json),{context_fresh:true});assert.equal(stored.redactions_json,null);
  assert.equal(a.db.prepare('SELECT count(*) n FROM provider_map WHERE dedup_key=?').get(dedup_key).n,0);
  assert.equal((await send('GET','/v1/crm/result?event_id='+event_id,v)).json.result_sha256,result.result_sha256);
  assert.equal((await send('POST','/v1/crm/intake',v,input)).json.duplicate,true);
  const pending_id='a1111111-1111-4111-8111-111111111118';
  const pending=(await send('POST','/v1/crm/intake',v,{...input,event_id:pending_id})).json;
  a.db.prepare('UPDATE tasks SET created_at=? WHERE dedup_key=?').run(new Date(Date.now()-48*3600000).toISOString(),pending.dedup_key);
  assert.throws(()=>sweepScopedRetention(a.db,{maxAgeHours:0}));
  assert.deepEqual(sweepScopedRetention(a.db,{maxAgeHours:24,limit:1}),{scrubbed:1,stale:1});
  assert.equal((await send('GET','/v1/crm/result?event_id='+pending_id,v)).json.status,'stale');
  assert.equal(a.db.prepare('SELECT payload_json FROM tasks WHERE dedup_key=?').get(pending.dedup_key).payload_json,'{"context_fresh":true}');
  assert.deepEqual(sweepScopedRetention(a.db,{maxAgeHours:24}),{scrubbed:0,stale:0});
  assert.equal((await send('POST','/v1/crm/intake',v,{...input,event_id:pending_id})).json.status,'stale');
 }finally{await a.close();}
});

test('adapter rejects duplicate keys across artist and privileged roles before opening storage',()=>{
 for(const name of ['kristina','crm','admin']) {
  assert.throws(()=>createAdapter({keys:{...KEYS,[name]:KEYS.vladimir}}),/duplicate_adapter_key_configuration/);
 }
 assert.throws(()=>createAdapter({keys:{...KEYS,admin:{key:'short',testOnly:true}}}),/invalid_adapter_key_configuration/);
 assert.throws(()=>createAdapter({keys:{...KEYS,admin:{key:'synthetic key with whitespace for tests',testOnly:true}}}),/invalid_adapter_key_configuration/);
});
test('synthetic adapter cannot bind a non-loopback address using its listener',async()=>{
 const a=createAdapter({keys:KEYS});
 try {
  await assert.rejects(a.listen(0,'0.0.0.0'),/synthetic_loopback_only/);
  assert.equal(a.server.listening,false);
  await a.listen(0);
  assert.equal(a.server.address().address,'127.0.0.1');
 } finally {await a.close();}
});

test('supported listener rejects a loopback port collision and can retry without stale handlers',async()=>{
 const first=createAdapter({keys:KEYS});
 const second=createAdapter({keys:KEYS});
 const errorListeners=second.server.listeners('error');
 const listeningListeners=second.server.listeners('listening');
 try {
  const {port}=await first.listen(0);
  await assert.rejects(second.listen(port),{code:'EADDRINUSE'});
  assert.equal(second.server.listening,false);
  assert.deepEqual(second.server.listeners('error'),errorListeners);
  assert.deepEqual(second.server.listeners('listening'),listeningListeners);
  await assert.rejects(second.listen(-1),{code:'ERR_SOCKET_BAD_PORT'});
  assert.deepEqual(second.server.listeners('error'),errorListeners);
  await second.listen(0);
  assert.equal(second.server.address().address,'127.0.0.1');
  assert.deepEqual(second.server.listeners('error'),errorListeners);
  assert.deepEqual(second.server.listeners('listening'),listeningListeners);
 } finally {await second.close();await first.close();}
});
