// Targeted regression suite for communication transfer-proof classification.
// Synthetic fixtures only: no paid API calls, no network, no real bank images.
import assert from 'node:assert/strict';
import {
  TRANSFER_PROOF_VISION_ACTIVATION_CONDITIONS,
  classifyLeasedTransferProofJob,
  drainTransferProofClassification,
  isCloudflareOnlyTransferProofRoute,
  isTransferProofVisionActive,
  isValidStoredImagePath,
  matchTransferProofToPaymentRequest,
  readStoredCommunicationImage,
  validateTransferProofClassification,
} from '../workers/lib/transfer-proof.js';
import {
  ALLOWED_RPCS,
  TRANSFER_PROOF_RPCS,
  createTransferProofSupabaseClient,
} from '../workers/lib/supabase.js';
import { handleInternalDrain } from '../workers/whatsapp-drain-worker.js';

const ARTIST_A = 'a1111111-1111-4111-8111-111111111111';
const ARTIST_B = 'a2222222-2222-4222-8222-222222222222';
const CLIENT_A = 'c1111111-1111-4111-8111-111111111111';
const CLIENT_B = 'c2222222-2222-4222-8222-222222222222';
const MSG_1 = 'b1111111-1111-4111-8111-111111111111';
const JOB_1 = 'f1111111-1111-4111-8111-111111111111';
const PROJECT_A = 'd1111111-1111-4111-8111-111111111111';
const PROJECT_B = 'd2222222-2222-4222-8222-222222222222';
const REQ_1 = 'e1111111-1111-4111-8111-111111111111';
const REQ_2 = 'e2222222-2222-4222-8222-222222222222';
const VALID_PATH = `artists/${ARTIST_A}/messages/${MSG_1}.png`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ACTIVE_CUTOFF = '2026-12-31T14:00:00Z';
const ACTIVE_ENV = {
  TRANSFER_PROOF_VISION_ENABLED: 'true',
  TRANSFER_PROOF_VISION_CLEARED: 'true',
  TRANSFER_PROOF_VISION_ACTIVATED_AT: ACTIVE_CUTOFF,
  TRANSFER_PROOF_DAILY_LIMIT: '2',
  AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'workers_ai',
};
const NOW_MS = Date.parse('2026-12-31T14:00:00Z');

// 1. Structurally realistic synthetic bank transfer receipt.
const validReceipt = validateTransferProofClassification({
  classification: 'receipt',
  amount: 150.5,
  currency: 'GBP',
  transfer_date: '2026-12-30',
});
assert.deepEqual(validReceipt, {
  classification: 'receipt',
  amount: 150.5,
  currency: 'GBP',
  transfer_date: '2026-12-30',
  evidence_status: 'sender_submitted',
});

// Reject extra bank details, raw OCR, or forged verified status.
for (const bad of [
  { classification: 'receipt', amount: 150, currency: 'GBP', transfer_date: '2026-12-30', iban: 'GB00SYNTH0000' },
  { classification: 'receipt', amount: 150, currency: 'GBP', transfer_date: '2026-12-30', account_number: '12345678' },
  { classification: 'receipt', amount: 150, currency: 'GBP', transfer_date: '2026-12-30', raw_ocr: 'TRANSFER DONE' },
  { classification: 'receipt', amount: 150, currency: 'GBP', transfer_date: '2026-12-30', evidence_status: 'verified_received' },
  { classification: 'receipt', amount: 150, currency: null, transfer_date: '2026-12-30' },
  { classification: 'receipt', amount: -10, currency: 'GBP', transfer_date: '2026-12-30' },
  { classification: 'receipt', amount: 100.123, currency: 'GBP', transfer_date: '2026-12-30' },
  { classification: 'receipt', amount: 100, currency: 'gbp', transfer_date: '2026-12-30' },
  { classification: 'receipt', amount: 100, currency: 'GBP', transfer_date: '2026-02-30' },
]) {
  assert.equal(validateTransferProofClassification(bad), null, `expected rejection for ${JSON.stringify(bad)}`);
}

// 2. Ordinary tattoo reference.
const validReference = validateTransferProofClassification({
  classification: 'reference',
  amount: null,
  currency: null,
  transfer_date: null,
});
assert.equal(validReference.classification, 'reference');
assert.equal(validateTransferProofClassification({
  classification: 'reference', amount: 50, currency: 'GBP', transfer_date: null,
}), null, 'non-receipt must not carry money fields');
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReference, { artist_id: ARTIST_A, client_id: CLIENT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'not_applicable', payment_request_id: null, project_id: null },
);

// 3. Strict auto-match: unknown amount, expired, partially paid, ambiguous, project mismatch -> manual.
const unknownAmountReceipt = validateTransferProofClassification({
  classification: 'receipt', amount: null, currency: null, transfer_date: '2026-12-30',
});
assert.deepEqual(
  matchTransferProofToPaymentRequest(unknownAmountReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
  'unknown amount must require manual selection',
);
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP', expires_at: '2026-12-30T00:00:00Z' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
  'expired request must require manual selection',
);
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'partially_paid', amount: 200, net_paid: 49.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
  'partially paid request must require manual selection',
);
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 200, net_paid: 49.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
  'non-zero net_paid must require manual selection',
);
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_B }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
  'wrong project must not auto-match',
);
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP' },
    { id: REQ_2, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
  'multiple matching requests must require manual selection',
);

// 4. Artist & client isolation + exact unique auto-match.
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A }, [
    { id: REQ_1, artist_id: ARTIST_B, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP' },
    { id: REQ_2, artist_id: ARTIST_A, client_id: CLIENT_B, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
);
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP', expires_at: '2027-01-05T00:00:00Z', created_at: '2026-12-30T09:00:00Z' },
    { id: REQ_2, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'paid', amount: 150.5, currency: 'GBP' },
  ], NOW_MS),
  { match_status: 'auto_matched', payment_request_id: REQ_1, project_id: PROJECT_A },
);
// Missing or stale transfer_date (before payment_requests UTC creation date) -> manual.
const missingDateReceipt = validateTransferProofClassification({
  classification: 'receipt', amount: 150.5, currency: 'GBP', transfer_date: null,
});
assert.deepEqual(
  matchTransferProofToPaymentRequest(missingDateReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP', created_at: '2026-12-30T09:00:00Z' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
);
assert.deepEqual(
  matchTransferProofToPaymentRequest(validReceipt, { artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A }, [
    { id: REQ_1, artist_id: ARTIST_A, client_id: CLIENT_A, project_id: PROJECT_A, status: 'pending', amount: 150.5, currency: 'GBP', created_at: '2026-12-31T00:00:00Z' },
  ], NOW_MS),
  { match_status: 'needs_manual_match', payment_request_id: null, project_id: null },
);

// 5. Path binding & durable drain (dormant vs active reading exact private object).
assert.equal(isValidStoredImagePath(VALID_PATH, ARTIST_A, MSG_1), true);
assert.equal(isValidStoredImagePath(VALID_PATH, ARTIST_B, MSG_1), false);
assert.equal(isTransferProofVisionActive({}), false);
assert.equal(isTransferProofVisionActive({ TRANSFER_PROOF_VISION_ENABLED: 'true' }), false);
assert.equal(isTransferProofVisionActive({ TRANSFER_PROOF_VISION_ENABLED: 'true', TRANSFER_PROOF_VISION_CLEARED: 'true' }), false, 'missing cutoff must fail closed');
assert.equal(isTransferProofVisionActive(ACTIVE_ENV), true);

let aiCalls = 0;
let storageFetches = 0;
const completed = [];
const fakeSupabase = {
  url: 'https://db.example.test',
  authHeaders: { apikey: 'synthetic-service-key' },
  async rpc(name, args) {
    if (name === 'service_claim_transfer_proof_jobs') {
      return [{ job_id: JOB_1, message_id: MSG_1, artist_id: ARTIST_A, media_path: VALID_PATH }];
    }
    if (name === 'service_reserve_transfer_proof_inference') {
      return { status: 'reserved' };
    }
    if (name === 'service_complete_transfer_proof_job') {
      completed.push(args);
      return { completed: true };
    }
    throw new Error(`unexpected rpc ${name}`);
  },
};
const fakeFetch = async (url, init) => {
  storageFetches += 1;
  assert.equal(url, `https://db.example.test/storage/v1/object/authenticated/communication-media/${VALID_PATH}`);
  assert.equal(init.redirect, 'manual');
  return new Response(PNG, { headers: { 'content-type': 'image/png' } });
};
const fakeRunTask = async (_env, task, input) => {
  aiCalls += 1;
  assert.equal(task, 'vision_document_extraction');
  assert.equal(input.images[0].mimeType, 'image/png');
  return { ok: true, json: { classification: 'receipt', amount: 150.5, currency: 'GBP', transfer_date: '2026-12-30' } };
};

const dormantDrain = await drainTransferProofClassification(
  { TRANSFER_PROOF_VISION_ENABLED: 'true' },
  { supabase: fakeSupabase, fetchImpl: fakeFetch, runTask: fakeRunTask },
);
assert.equal(dormantDrain.skipped, true);
assert.equal(aiCalls, 0);
assert.equal(storageFetches, 0);
assert.ok(TRANSFER_PROOF_VISION_ACTIVATION_CONDITIONS.length >= 3);

// Default daily budget is 0 / OFF: drain must skip without claiming or calling AI.
const defaultOffDrain = await drainTransferProofClassification(
  {
    TRANSFER_PROOF_VISION_ENABLED: 'true',
    TRANSFER_PROOF_VISION_CLEARED: 'true',
    TRANSFER_PROOF_VISION_ACTIVATED_AT: ACTIVE_CUTOFF,
    AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'workers_ai',
  },
  { supabase: fakeSupabase, fetchImpl: fakeFetch, runTask: fakeRunTask },
);
assert.equal(defaultOffDrain.skipped, true);
assert.equal(defaultOffDrain.reason, 'transfer_proof_budget_disabled');
assert.equal(aiCalls, 0);
assert.equal(storageFetches, 0);

const activeDrain = await drainTransferProofClassification(
  ACTIVE_ENV,
  { supabase: fakeSupabase, fetchImpl: fakeFetch, runTask: fakeRunTask, workerId: 'proof-test-worker' },
);
assert.deepEqual(activeDrain, { skipped: false, claimed: 1, classified: 1, deferred: 0, failed: 0, unrecorded: 0 });
assert.equal(storageFetches, 1);
assert.equal(aiCalls, 1);
assert.equal(completed[0].p_classification, 'receipt');
assert.equal(completed[0].p_amount, 150.5);
assert.equal(completed[0].p_currency, 'GBP');

const badPathOutcome = await classifyLeasedTransferProofJob(
  { TRANSFER_PROOF_VISION_ENABLED: 'true', TRANSFER_PROOF_VISION_CLEARED: 'true' },
  fakeSupabase,
  { job_id: JOB_1, message_id: MSG_1, artist_id: ARTIST_B, media_path: VALID_PATH },
  { fetchImpl: fakeFetch, runTask: fakeRunTask },
);
assert.equal(badPathOutcome.errorCode, 'invalid_media_path');

// 6. Narrow client surface: ONLY enqueue/claim/complete (never direct record writer).
for (const rpc of [
  'service_enqueue_transfer_proof_job',
  'service_claim_transfer_proof_jobs',
  'service_complete_transfer_proof_job',
]) {
  assert.ok(TRANSFER_PROOF_RPCS.has(rpc), rpc);
  assert.equal(ALLOWED_RPCS.has(rpc), false, rpc);
}
assert.equal(TRANSFER_PROOF_RPCS.has('service_record_transfer_proof_classification'), false);
assert.equal(ALLOWED_RPCS.has('service_record_transfer_proof_classification'), false);

const narrowRpcCalls = [];
const narrowClient = createTransferProofSupabaseClient(
  { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' },
  async (url) => {
    narrowRpcCalls.push(url);
    return Response.json({ queued: true });
  },
);
await narrowClient.rpc('service_enqueue_transfer_proof_job', { p_message_id: MSG_1 });
assert.equal(narrowRpcCalls.length, 1);
await assert.rejects(
  narrowClient.rpc('service_record_transfer_proof_classification', { p_message_id: MSG_1 }),
  (err) => err?.code === 'rpc_not_allowed',
);
await assert.rejects(
  narrowClient.rpc('claim_whatsapp_outbox', {}),
  (err) => err?.code === 'rpc_not_allowed',
);

// 7. Single-model Cloudflare-only route guard refuses multi-provider or external overrides.
assert.equal(isCloudflareOnlyTransferProofRoute({}), false);
assert.equal(isCloudflareOnlyTransferProofRoute({ AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'workers_ai,qwen' }), false);
assert.equal(isCloudflareOnlyTransferProofRoute({ AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'workers_ai' }), true);
assert.equal(isCloudflareOnlyTransferProofRoute({ AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'openai' }), false);
assert.equal(isCloudflareOnlyTransferProofRoute({ AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'qwen,openai' }), false);
const refusedRoute = await classifyLeasedTransferProofJob(
  {
    ...ACTIVE_ENV,
    AI_ROUTE_VISION_DOCUMENT_EXTRACTION: 'openai',
  },
  fakeSupabase,
  { job_id: JOB_1, message_id: MSG_1, artist_id: ARTIST_A, media_path: VALID_PATH },
  { fetchImpl: fakeFetch, runTask: fakeRunTask },
);
assert.equal(refusedRoute.errorCode, 'provider_route_refused');

// 8. Streaming hard cap: reject >4 MiB without unbounded arrayBuffer().
let cancelled = false;
const oversizedRes = {
  ok: true,
  headers: new Headers(),
  body: {
    getReader() {
      let sent = 0;
      return {
        async read() {
          if (sent >= 5) return { done: true, value: undefined };
          sent += 1;
          return { done: false, value: new Uint8Array(1024 * 1024) };
        },
        async cancel() { cancelled = true; },
      };
    },
  },
};
const oversized = await readStoredCommunicationImage(
  fakeSupabase,
  { artist_id: ARTIST_A, message_id: MSG_1, media_path: VALID_PATH },
  async () => oversizedRes,
);
assert.equal(oversized.errorCode, 'media_too_large');
assert.equal(cancelled, true);

// 9. handleInternalDrain invokes gated drainTransferProofs and keeps outboundResponse intact.
let drainProofCalls = 0;
const mockOutbound = async () => ({ claimed: 1, succeeded: 1, failed: 0, unrecorded: 0 });
const mockProofDrain = async () => {
  drainProofCalls += 1;
  return { claimed: 1, classified: 1, failed: 0, unrecorded: 0 };
};
const offRes = await handleInternalDrain(
  { VISHAR_ENVIRONMENT: 'production', WHATSAPP_DRAIN_ENABLED: 'true' },
  mockOutbound, undefined, undefined, undefined, undefined, mockProofDrain,
);
assert.equal(offRes.status, 200);
assert.equal((await offRes.json()).succeeded, 1);
assert.equal(drainProofCalls, 0);

const onRes = await handleInternalDrain(
  {
    VISHAR_ENVIRONMENT: 'production',
    WHATSAPP_DRAIN_ENABLED: 'true',
    ...ACTIVE_ENV,
  },
  mockOutbound, undefined, undefined, undefined, undefined, mockProofDrain,
);
assert.equal(onRes.status, 200);
assert.equal((await onRes.json()).succeeded, 1);
assert.equal(drainProofCalls, 1);

console.log('transfer-proof checks passed');
