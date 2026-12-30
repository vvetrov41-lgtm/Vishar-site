// Compatibility test: phase-1 harness outputs vs the ACTUAL evaluateDecision
// from PR #1555 (vendor/decision-candidate.real.mjs, blob
// 9a53e810b92fd8319e351fc3a13c46d0ef7c93b1 at head 1dabf25f).
//
// Run: node --test decision-compat.test.mjs   (from this directory)
//
// NOTE on imports: classifier-eval.test.mjs EXPORTS the reference classifier
// (classifyMessage) and the phase-1 gate mirror (applyGate), so both are
// imported directly — no fixture-expected fallback was needed. Side effect of
// that import: node:test also registers the harness's own 7 tests in this run.
// They appear in the output under their original names; the compat tests below
// are the ones named "compat ...". Counts in compat-report.md separate them.
//
// Sections:
//   (a) all harness outputs (classifyMessage over fixtures.jsonl — 132 after
//       the phase-3 additions, 120 in phase 2) through the REAL
//       evaluateDecision, cross-checked against the phase-1 mirror;
//   (b) all held-out classification outputs from ./heldout-results.jsonl
//       (resolved relative to this file — phase 3, F5). The file MUST exist
//       with EXACTLY 40 records; if it is missing the section FAILS loudly,
//       it never skips (the old /tmp/heldout-c path and its skip path were
//       removed: Codex reproduced the skip on a clean checkout);
//   (c) adversarial inputs: every one must fail open to visible pending_review.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateDecision, categories } from './vendor/decision-candidate.real.mjs';
import { applyGate, classifyMessage } from './classifier-eval.test.mjs';

// ---------------------------------------------------------------------------
// Vendor identity: the code below the header comment must hash (git blob SHA-1)
// to the live-fetched blob 9a53e810b92fd8319e351fc3a13c46d0ef7c93b1.
// ---------------------------------------------------------------------------

const EXPECTED_BLOB_SHA = '9a53e810b92fd8319e351fc3a13c46d0ef7c93b1';

function gitBlobSha(buffer) {
  const header = Buffer.from(`blob ${buffer.length}\0`, 'utf8');
  return createHash('sha1').update(header).update(buffer).digest('hex');
}

function vendorCodeBody() {
  const raw = readFileSync(new URL('./vendor/decision-candidate.real.mjs', import.meta.url));
  const marker = '// Code below this header is byte-identical to the fetched content; only this header was added.\n';
  const idx = raw.indexOf(marker);
  assert.ok(idx !== -1, 'vendor header marker not found');
  return raw.subarray(idx + marker.length);
}

test('compat: vendor module body hashes to the live-fetched blob SHA', () => {
  const body = vendorCodeBody();
  assert.equal(gitBlobSha(body), EXPECTED_BLOB_SHA);
  assert.deepEqual([...categories], [
    'new_enquiry', 'potential_client', 'existing_client', 'business_operations',
    'personal', 'marketing_spam', 'uncertain',
  ]);
});

// ---------------------------------------------------------------------------
// Shared fixtures / helpers.
// ---------------------------------------------------------------------------

const fixtures = readFileSync(new URL('./fixtures.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => line.trim().length > 0)
  .map((line, i) => {
    try {
      return JSON.parse(line);
    } catch (err) {
      throw new Error(`fixtures.jsonl line ${i + 1} is not valid JSON: ${err.message}`);
    }
  });

const FRESH = { available: true, current: true };

// The phase-1 allowed category -> reason pairs (contract, PR #1555).
const ALLOWED = {
  new_enquiry: ['tattoo_request'],
  potential_client: ['price_interest', 'tattoo_request'],
  existing_client: ['client_context'],
  business_operations: ['business_context'],
  personal: ['personal_context'],
  marketing_spam: ['promotion'],
};

function validPair(result) {
  return (ALLOWED[result.category] ?? []).includes(result.reason_code);
}

/** Assert a decision object is a visible pending_review, optionally with a reason. */
function assertVisiblePending(decision, reason, label) {
  assert.equal(decision.state, 'pending_review', `${label}: expected pending_review, got ${JSON.stringify(decision)}`);
  assert.equal(decision.visible, true, `${label}: pending_review must stay visible`);
  if (reason !== undefined) {
    assert.equal(decision.reason, reason, `${label}: expected reason ${reason}, got ${decision.reason}`);
  }
}

// ---------------------------------------------------------------------------
// (a) All harness outputs through the REAL evaluateDecision.
// ---------------------------------------------------------------------------

test('compat (a): harness outputs through REAL evaluateDecision match the phase-1 mirror', () => {
  assert.ok(fixtures.length >= 100, `expected >= 100 fixtures, got ${fixtures.length}`);
  const total = fixtures.length;
  let shadow = 0;
  let pending = 0;
  const pendingIds = [];
  for (const f of fixtures) {
    const got = classifyMessage(f);
    // Output shape: exactly the 5 contract keys, version 1.
    assert.deepEqual(Object.keys(got).sort(),
      ['category', 'confidence', 'mixed_intent', 'reason_code', 'version'],
      `${f.id}: classifier output must have exactly the 5 contract keys`);
    const real = evaluateDecision(got, FRESH);
    const mirror = applyGate(got, FRESH);
    // Strongest compat assertion: the REAL module and the phase-1 mirror
    // agree exactly on every one of the harness outputs.
    assert.deepEqual(real, mirror, `${f.id}: REAL evaluateDecision diverged from phase-1 mirror: real=${JSON.stringify(real)} mirror=${JSON.stringify(mirror)}`);
    assert.equal(real.visible, true, `${f.id}: decision must always be visible`);
    if (real.state === 'shadow_suggestion') {
      shadow++;
      // Shadow ONLY under the gate rules: conf >= 0.90, no mixed intent,
      // valid category -> reason pair, non-uncertain category, fresh context.
      assert.ok(got.confidence >= 0.90, `${f.id}: shadow with confidence ${got.confidence} < 0.90`);
      assert.equal(got.mixed_intent, false, `${f.id}: shadow with mixed_intent true`);
      assert.notEqual(got.category, 'uncertain', `${f.id}: shadow for uncertain category`);
      assert.ok(validPair(got), `${f.id}: shadow with invalid pair ${got.category}/${got.reason_code}`);
      assert.deepEqual(real, {
        state: 'shadow_suggestion',
        category: got.category,
        confidence: got.confidence,
        reason_code: got.reason_code,
        visible: true,
      }, `${f.id}: shadow shape mismatch`);
    } else {
      pending++;
      pendingIds.push(`${f.id}(${real.reason})`);
      assert.equal(real.state, 'pending_review', `${f.id}: non-shadow must be pending_review`);
    }
    // Every expected-uncertain fixture must land in pending_review.
    if (f.expected_category === 'uncertain') {
      assert.equal(real.state, 'pending_review', `${f.id}: uncertain fixture must go to pending_review`);
      assert.ok(got.confidence < 0.90, `${f.id}: uncertain fixture got confident output ${got.confidence}`);
    }
  }
  console.log(`  (a) ${total} outputs through REAL evaluateDecision: ${shadow} shadow_suggestion, ${pending} pending_review`);
  console.log(`  (a) pending: ${pendingIds.join(', ') || '(none)'}`);
});

test('compat (a): nothing hidden — visible is true on all real decisions', () => {
  for (const f of fixtures) {
    const decision = evaluateDecision(classifyMessage(f), FRESH);
    assert.equal(decision.visible, true, `${f.id}: decision must be visible, got ${JSON.stringify(decision)}`);
  }
});

// ---------------------------------------------------------------------------
// (b) Held-out classification outputs — phase 3, F5.
// Resolved relative to this file (new URL('./heldout-results.jsonl',
// import.meta.url)), so the section runs identically from a clean checkout
// of the staging tree. The file MUST exist with EXACTLY 40 records: a
// missing file FAILS loudly here (no skip path — the old /tmp/heldout-c
// author-local path and its t.skip() were removed after Codex reproduced
// the skip on a clean checkout of exact head 425cb957).
// ---------------------------------------------------------------------------

const HELDOUT_URL = new URL('./heldout-results.jsonl', import.meta.url);

function loadHeldout() {
  // Fail loudly, never skip: a missing held-out file is a broken checkout,
  // not an absent optional input.
  assert.ok(existsSync(HELDOUT_URL),
    `held-out file missing: ${HELDOUT_URL.pathname} — section (b) cannot run; copy heldout-results.jsonl next to this test file`);
  const lines = readFileSync(HELDOUT_URL, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0);
  assert.equal(lines.length, 40,
    `heldout-results.jsonl must contain EXACTLY 40 records, got ${lines.length}`);
  return lines.map((line, i) => {
    let row;
    try {
      row = JSON.parse(line);
    } catch (err) {
      throw new Error(`heldout-results.jsonl line ${i + 1} is not valid JSON: ${err.message}`);
    }
    // Accept a bare 5-key result, or a wrapper {got|result|output: {...}}.
    // ASSUMPTION (documented): the held-out file's exact schema is not known
    // yet — this tolerant unwrap is the only format guess in this test. If a
    // line matches none of these shapes the test FAILS loudly, not silently.
    // STRIP to the exact 5 contract keys before gating: evaluateDecision
    // rejects ANY extra key (id, justification, ...) as invalid_result, so
    // passing the raw record would fail all 40 rows as invalid_result and
    // report 0 shadow — a test artifact, not a gate outcome. The raw row is
    // kept for reference; only the 5-key object is gated.
    const candidate = row.got ?? row.result ?? row.output ?? row;
    assert.ok(candidate && typeof candidate === 'object',
      `heldout line ${i + 1}: no classifier-output object found: ${line.slice(0, 200)}`);
    const { category, confidence, mixed_intent, reason_code, version } = candidate;
    return { row, result: { category, confidence, mixed_intent, reason_code, version }, line: i + 1 };
  });
}

const heldoutRows = loadHeldout();

test('compat (b): held-out outputs through REAL evaluateDecision', () => {
  assert.equal(heldoutRows.length, 40, `expected exactly 40 held-out rows, got ${heldoutRows.length}`);
  let shadow = 0;
  let pending = 0;
  for (const { result, line } of heldoutRows) {
    const real = evaluateDecision(result, FRESH);
    const mirror = applyGate(result, FRESH);
    assert.deepEqual(real, mirror, `held-out line ${line}: REAL diverged from mirror`);
    assert.equal(real.visible, true, `held-out line ${line}: decision must be visible`);
    if (real.state === 'shadow_suggestion') {
      shadow++;
      assert.ok(result.confidence >= 0.90, `held-out line ${line}: shadow below 0.90`);
      assert.equal(result.mixed_intent, false, `held-out line ${line}: shadow with mixed_intent`);
      assert.ok(validPair(result), `held-out line ${line}: shadow with invalid pair`);
    } else {
      pending++;
      assert.equal(real.state, 'pending_review', `held-out line ${line}: non-shadow must be pending_review`);
    }
  }
  console.log(`  (b) ${heldoutRows.length} held-out outputs: ${shadow} shadow_suggestion, ${pending} pending_review`);
});

// ---------------------------------------------------------------------------
// (c) Adversarial inputs: everything must fail open to VISIBLE pending_review.
// ---------------------------------------------------------------------------

const VALID = {
  category: 'new_enquiry', confidence: 0.95, mixed_intent: false,
  reason_code: 'tattoo_request', version: 1,
};
const valid = (overrides = {}) => ({ ...VALID, ...overrides });

test('compat (c): null / wrong-type / missing result fails open', () => {
  for (const [label, result] of [
    ['null result', null],
    ['undefined result', undefined],
    ['string result', 'new_enquiry'],
    ['number result', 42],
    ['array result', [VALID]],
    ['empty object', {}],
    ['missing confidence', { category: 'new_enquiry', mixed_intent: false, reason_code: 'tattoo_request', version: 1 }],
    ['missing category', { confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 }],
    ['missing reason_code', { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, version: 1 }],
    ['missing version', { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request' }],
    ['missing mixed_intent', { category: 'new_enquiry', confidence: 0.95, reason_code: 'tattoo_request', version: 1 }],
    ['class-instance result', Object.assign(Object.create(class R {}.prototype), VALID)],
    ['null-prototype result', Object.assign(Object.create(null), VALID)],
    ['unknown category', valid({ category: 'vip' })],
    ['unknown reason_code', valid({ reason_code: 'vip_request' })],
    ['mixed_intent as string', valid({ mixed_intent: 'false' })],
    ['category as non-string', valid({ category: 7 })],
  ]) {
    assertVisiblePending(evaluateDecision(result, FRESH), 'invalid_result', label);
  }
});

test('compat (c): wrong version and out-of-range / non-numeric confidence fail open', () => {
  for (const [label, result] of [
    ['version 0', valid({ version: 0 })],
    ['version 2', valid({ version: 2 })],
    ['version as string "1"', valid({ version: '1' })],
    ['confidence NaN', valid({ confidence: NaN })],
    ['confidence -1', valid({ confidence: -1 })],
    ['confidence 1.01', valid({ confidence: 1.01 })],
    ['confidence Infinity', valid({ confidence: Infinity })],
    ['confidence -Infinity', valid({ confidence: -Infinity })],
    ['confidence as string "0.95"', valid({ confidence: '0.95' })],
    ['confidence null', valid({ confidence: null })],
  ]) {
    assertVisiblePending(evaluateDecision(result, FRESH), 'invalid_result', label);
  }
  // 0.899999 is a VALID result (finite, in [0,1]) that only misses the >= 0.90
  // threshold, so the real module returns pending 'uncertain' — NOT
  // 'invalid_result'. (An earlier draft of this test grouped it with the
  // invalid cases; the module was right and the test was wrong.)
  // Boundary: exactly 0.90 IS shadow-eligible (threshold is >= 0.90).
  assertVisiblePending(
    evaluateDecision(valid({ confidence: 0.899999 }), FRESH),
    'uncertain', 'confidence 0.899999 (just below threshold)');
  assert.deepEqual(evaluateDecision(valid({ confidence: 0.90 }), FRESH), {
    state: 'shadow_suggestion', category: 'new_enquiry', confidence: 0.90,
    reason_code: 'tattoo_request', visible: true,
  });
  assert.deepEqual(evaluateDecision(valid({ confidence: 1 }), FRESH), {
    state: 'shadow_suggestion', category: 'new_enquiry', confidence: 1,
    reason_code: 'tattoo_request', visible: true,
  });
});

test('compat (c): extra fields, including an action field, fail open', () => {
  for (const [label, result] of [
    ['extra action field', { ...VALID, action: 'send_reply' }],
    ['extra action "hide"', { ...VALID, action: 'hide' }],
    ['extra action "mark_vip"', { ...VALID, action: 'mark_vip' }],
    ['extra unrelated field', { ...VALID, note: 'extra' }],
    ['extra priority field', { ...VALID, priority: 'high' }],
    ['6 keys, action null', { ...VALID, action: null }],
  ]) {
    assertVisiblePending(evaluateDecision(result, FRESH), 'invalid_result', label);
  }
});

test('compat (c): invalid category -> reason pairs fail open as inconsistent_result', () => {
  for (const [label, result] of [
    ['new_enquiry + promotion', valid({ reason_code: 'promotion' })],
    ['new_enquiry + price_interest', valid({ reason_code: 'price_interest' })],
    ['new_enquiry + client_context', valid({ reason_code: 'client_context' })],
    ['existing_client + tattoo_request', valid({ category: 'existing_client', reason_code: 'tattoo_request' })],
    ['existing_client + price_interest', valid({ category: 'existing_client', reason_code: 'price_interest' })],
    ['business_operations + client_context', valid({ category: 'business_operations', reason_code: 'client_context' })],
    ['personal + business_context', valid({ category: 'personal', reason_code: 'business_context' })],
    ['marketing_spam + tattoo_request', valid({ category: 'marketing_spam', reason_code: 'tattoo_request' })],
    ['potential_client + promotion', valid({ category: 'potential_client', reason_code: 'promotion' })],
    ['potential_client + client_context', valid({ category: 'potential_client', reason_code: 'client_context' })],
  ]) {
    assertVisiblePending(evaluateDecision(result, FRESH), 'inconsistent_result', label);
  }
  // Valid pairs DO clear the gate (positive control for every category).
  for (const [category, reason_code] of [
    ['new_enquiry', 'tattoo_request'],
    ['potential_client', 'price_interest'],
    ['potential_client', 'tattoo_request'],
    ['existing_client', 'client_context'],
    ['business_operations', 'business_context'],
    ['personal', 'personal_context'],
    ['marketing_spam', 'promotion'],
  ]) {
    const d = evaluateDecision(valid({ category, reason_code }), FRESH);
    assert.equal(d.state, 'shadow_suggestion', `valid pair ${category}/${reason_code} must shadow, got ${JSON.stringify(d)}`);
    assert.equal(d.visible, true);
  }
});

test('compat (c): mixed_intent and uncertain category fail open', () => {
  assertVisiblePending(
    evaluateDecision(valid({ mixed_intent: true }), FRESH), 'uncertain', 'mixed_intent true');
  assertVisiblePending(
    evaluateDecision(valid({ category: 'uncertain', reason_code: 'ambiguous' }), FRESH),
    'uncertain', 'uncertain + ambiguous');
  assertVisiblePending(
    evaluateDecision(valid({ category: 'uncertain', reason_code: 'insufficient_context' }), FRESH),
    'uncertain', 'uncertain + insufficient_context');
  // 'uncertain' + a non-uncertain reason is also pending (uncertain check fires first).
  assertVisiblePending(
    evaluateDecision(valid({ category: 'uncertain', reason_code: 'tattoo_request' }), FRESH),
    'uncertain', 'uncertain + tattoo_request');
});

test('compat (c): stale / unavailable / malformed context fails open — never throws', () => {
  for (const [label, context, expectedReason] of [
    ['null context', null, 'unavailable'],
    ['undefined context', undefined, 'unavailable'],
    ['empty object context', {}, 'unavailable'],
    ['available only (no current)', { available: true }, 'stale_or_unverified'],
    ['current only (no available)', { current: true }, 'unavailable'],
    ['available false', { available: false, current: true }, 'unavailable'],
    ['current false', { available: true, current: false }, 'stale_or_unverified'],
    ['both false', { available: false, current: false }, 'unavailable'],
    ['available as string "true"', { available: 'true', current: true }, 'unavailable'],
    ['current as 1', { available: true, current: 1 }, 'stale_or_unverified'],
    ['array context', [{ available: true, current: true }], 'unavailable'],
    ['string context', 'fresh', 'unavailable'],
    ['number context', 1, 'unavailable'],
    ['class-instance context', Object.assign(Object.create(class C {}.prototype), { available: true, current: true }), 'unavailable'],
    ['null-prototype context', Object.assign(Object.create(null), { available: true, current: true }), 'unavailable'],
  ]) {
    let decision;
    assert.doesNotThrow(() => { decision = evaluateDecision(VALID, context); },
      `${label}: evaluateDecision must not throw`);
    assertVisiblePending(decision, expectedReason, label);
  }
  // Regression check for the head commit 1dabf25f ("keep malformed Muse
  // context visible for review"): the FIRST-commit module (blob e282fec...)
  // destructured its context argument, so evaluateDecision(result, null)
  // THREW TypeError instead of returning a visible pending_review. The REAL
  // head module must return pending_review here. If this ever throws again,
  // the head-commit fix has regressed.
  assertVisiblePending(evaluateDecision(VALID, null), 'unavailable', 'head-commit regression: null context');
  // Extra keys in an otherwise fresh plain-object context do NOT block shadow.
  assert.deepEqual(evaluateDecision(VALID, { available: true, current: true, extra: 1 }), {
    state: 'shadow_suggestion', category: 'new_enquiry', confidence: 0.95,
    reason_code: 'tattoo_request', visible: true,
  });
});
