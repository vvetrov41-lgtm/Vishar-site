// Targeted pre-activation regression suite for transfer-proof wiring.
// Synthetic fixtures only: no real bank images, no API calls, no spend.
import assert from 'node:assert/strict';
import {
  drainTransferProofClassification,
  isCloudflareOnlyTransferProofRoute,
  matchTransferProofToPaymentRequest,
  transferProofDailyLimit,
  validateTransferProofClassification,
} from '../workers/lib/transfer-proof.js';
import { ALLOWED_RPCS, TRANSFER_PROOF_RPCS } from '../workers/lib/supabase.js';

const ARTIST = 'a1111111-1111-4111-8111-111111111111';
const CLIENT = 'c1111111-1111-4111-8111-111111111111';
const PROJECT = 'd1111111-1111-4111-8111-111111111111';
const MSG = 'b1111111-1111-4111-8111-111111111111';
const JOB = 'f1111111-1111-4111-8111-111111111111';
const REQ = 'e1111111-1111-4111-8111-111111111111';
const PATH = `artists/${ARTIST}/messages/${MSG}.png`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const BASE_ENV = {
  TRANSFER_PROOF_VISION_ENABLED: 'true',
  TRANSFER_PROOF_VISION_CLEARED: 'true',
  TRANSFER_PROOF_VISION_ACTIVATED_AT: '2026-12-31T14:00:00Z',
  AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'workers_ai',
};

// 1. Single-model Cloudflare-only route (no fallback spend).
assert.equal(isCloudflareOnlyTransferProofRoute({}), false);
assert.equal(isCloudflareOnlyTransferProofRoute({ AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'workers_ai,qwen' }), false);
assert.equal(isCloudflareOnlyTransferProofRoute({ AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'openai' }), false);
assert.equal(isCloudflareOnlyTransferProofRoute({ AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'workers_ai' }), true);

// 2. Default daily limit = 0 => drain does NOT claim jobs at all.
assert.equal(transferProofDailyLimit({}), 0);
let claimCalls = 0;
let aiCalls = 0;
const deferred = [];
const completed = [];
let reserveStatus = 'budget_exhausted';
const mockSupabase = {
  url: 'https://db.example.test',
  authHeaders: { apikey: 'synthetic-key' },
  async rpc(name, args) {
    if (name === 'service_claim_transfer_proof_jobs') {
      claimCalls += 1;
      return [{ job_id: JOB, message_id: MSG, artist_id: ARTIST, media_path: PATH }];
    }
    if (name === 'service_reserve_transfer_proof_inference') return { status: reserveStatus };
    if (name === 'service_defer_transfer_proof_quota') { deferred.push(args); return { deferred: true }; }
    if (name === 'service_complete_transfer_proof_job') { completed.push(args); return { completed: true }; }
    throw new Error(`unexpected rpc ${name}`);
  },
};
const mockFetch = async () => new Response(PNG, { headers: { 'content-type': 'image/png' } });
let seenExperiment = null;
const mockRunOk = async (_env, _task, _input, deps) => {
  aiCalls += 1;
  seenExperiment = deps.experiment;
  return { ok: true, json: { classification: 'receipt', amount: 150, currency: 'GBP', transfer_date: '2026-12-31' } };
};

const disabledDrain = await drainTransferProofClassification(
  BASE_ENV,
  { supabase: mockSupabase, fetchImpl: mockFetch, runTask: mockRunOk, workerId: 'proof-test' },
);
assert.equal(disabledDrain.skipped, true);
assert.equal(disabledDrain.reason, 'transfer_proof_budget_disabled');
assert.equal(claimCalls, 0, 'budget=0 must never claim');
assert.equal(aiCalls, 0);

// 3. budget_exhausted defers to next UTC day without burning attempts.
const exhaustedDrain = await drainTransferProofClassification(
  { ...BASE_ENV, TRANSFER_PROOF_DAILY_LIMIT: '2' },
  { supabase: mockSupabase, fetchImpl: mockFetch, runTask: mockRunOk, workerId: 'proof-test' },
);
assert.equal(exhaustedDrain.deferred, 1);
assert.equal(deferred[0].p_reason, 'budget_exhausted');
assert.equal(aiCalls, 0);

// 4. Successful run passes real 64-hex p_content_sha256 and pins single provider.
reserveStatus = 'reserved';
const okDrain = await drainTransferProofClassification(
  { ...BASE_ENV, TRANSFER_PROOF_DAILY_LIMIT: '2' },
  { supabase: mockSupabase, fetchImpl: mockFetch, runTask: mockRunOk, workerId: 'proof-test' },
);
assert.equal(okDrain.classified, 1);
assert.deepEqual(seenExperiment, { provider: 'workers_ai' });
assert.match(completed[0].p_content_sha256, /^[0-9a-f]{64}$/);

// 5. Daily quota failure defers to 00:00 UTC with ai_quota_exhausted.
const mockRunQuota = async () => ({
  ok: false,
  attempts: [{ errorCode: 'provider_rate_limited', errorDetail: 'cf_3036' }],
});
const quotaDrain = await drainTransferProofClassification(
  { ...BASE_ENV, TRANSFER_PROOF_DAILY_LIMIT: '2' },
  { supabase: mockSupabase, fetchImpl: mockFetch, runTask: mockRunQuota, workerId: 'proof-test' },
);
assert.equal(quotaDrain.deferred, 1);
assert.equal(deferred[1].p_reason, 'ai_quota_exhausted');

// 6. Matcher guards: purpose=deposit, no future date, no duplicate SHA, no second proof.
const receipt = validateTransferProofClassification({
  classification: 'receipt', amount: 150, currency: 'GBP', transfer_date: '2026-12-31',
});
const baseReq = {
  id: REQ, artist_id: ARTIST, client_id: CLIENT, project_id: PROJECT,
  purpose: 'deposit', status: 'pending', amount: 150, currency: 'GBP', created_at: '2026-12-30T10:00:00Z',
};
const ctx = { artist_id: ARTIST, client_id: CLIENT, project_id: PROJECT, message_created_at: '2026-12-31T15:00:00Z' };
assert.equal(matchTransferProofToPaymentRequest(receipt, ctx, [baseReq]).match_status, 'auto_matched');
assert.equal(matchTransferProofToPaymentRequest(receipt, ctx, [{ ...baseReq, purpose: 'balance' }]).match_status, 'needs_manual_match');
assert.equal(matchTransferProofToPaymentRequest(receipt, { ...ctx, message_created_at: '2026-12-30T15:00:00Z' }, [baseReq]).match_status, 'needs_manual_match');
assert.equal(matchTransferProofToPaymentRequest(receipt, { ...ctx, duplicate_sha256: true }, [baseReq]).match_status, 'needs_manual_match');
assert.equal(matchTransferProofToPaymentRequest(receipt, ctx, [{ ...baseReq, has_active_proof: true }]).match_status, 'needs_manual_match');

// 7. Narrow RPC set unchanged on ALLOWED_RPCS.
for (const rpc of ['service_reserve_transfer_proof_inference', 'service_defer_transfer_proof_quota']) {
  assert.ok(TRANSFER_PROOF_RPCS.has(rpc));
  assert.equal(ALLOWED_RPCS.has(rpc), false);
}

console.log('transfer-proof preactivation wiring checks passed');
