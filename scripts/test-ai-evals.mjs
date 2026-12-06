#!/usr/bin/env node
// Offline, deterministic CRM AI evaluation.
//
// Runs in CI with no model. It proves the pipeline around the model: every
// synthetic fixture projects inside budget, the checks tell a good answer from
// a bad one, request shaping reaches the provider exactly as configured, and
// provider failure, malformed JSON and truncated output are classified with
// bounded codes. Model quality is measured separately by the guarded live eval
// (scripts/ai-evals/run-live-eval.mjs), which reuses these fixtures and checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateProductionEvalPlan, classifyProductionEvalStop, MAX_PRODUCTION_AI_EVAL_CALLS } from './ai-evals/production-budget.mjs';
import { EVAL_FIXTURE_IDS, CLIENT_STATE_FIXTURES, ENQUIRY_FIXTURES, VISION_FIXTURES } from '../workers/lib/ai/eval-fixtures.js';
import { checkClientState, checkEnquiry, checkVision } from './ai-evals/assertions.mjs';
import { projectClientStateInput } from '../workers/lib/crm-agent.js';
import { diagnoseClientStateV2 } from '../workers/lib/ai/client-state-schema.js';
import { projectEnquiryAiInput } from '../workers/lib/enquiry-ai.js';
import { runModelTask } from '../workers/lib/ai/router.js';
import { resolveTask } from '../workers/lib/ai/tasks.js';
import { handleAiRouterProbeRequest } from '../workers/routes/ai-router-probe.js';
import { CLIENT_STATE_SYSTEM, validateClientStateAnalysis } from '../workers/lib/ai/client-state-schema.js';
import { ENQUIRY_AI_RESPONSE_SCHEMA, ENQUIRY_AI_TRANSPORT_SCHEMA } from '../workers/lib/ai/enquiry-schema.js';

import { REPLY_QUALITY_CASES } from './ai-evals/reply-quality-fixtures.mjs';
import { buildDraftInput, diagnoseDraft } from '../workers/lib/ai/reply-draft.js';

import { REPLY_BATCHES, replyBatchPlan, runReplyBatch, selectReplyBatch } from './ai-evals/reply-live-runner.mjs';
import { REPLY_DRAFT_PROMPT_VERSION } from '../workers/lib/ai/reply-draft.js';

let passes = 0;
async function test(name, fn) {
  try { await fn(); passes += 1; }
  catch (error) { console.error(`FAIL ${name}\n${error.stack ?? error.message}`); process.exitCode = 1; }
}

const discussed = (overrides = {}) => ({
  session_estimate: { value: null, status: 'not_discussed' },
  price: { value: null, status: 'not_discussed' },
  deposit: { value: null, status: 'not_discussed' },
  candidate_dates: { value: null, status: 'not_discussed' },
  confirmed_dates: { value: null, status: 'not_discussed' },
  ...overrides,
});
const answer = ({ stage = 'gathering_information', waiting = 'artist', action = 'artist_review',
  draft = null, missing = [], size = null, cover = null, summary = 'Client wants a tattoo.', disc = {} } = {}) => ({
  summary,
  brief: {
    project_summary: 'Tattoo project.', stage, placement: null, style: null, colour: null, size,
    cover_up_context: cover, constraints: [], decisions_made: [], open_questions: [],
    promises_to_client: [], waiting_on: waiting, last_interaction: null, discussed: discussed(disc),
  },
  next_action: { action_type: action, reason: 'Next step.', priority: 'normal', draft_reply: draft, missing_information: missing },
});

await test('reply-quality fixture corpus is complete, bounded and artist scoped (offline only)', () => {
  assert.equal(REPLY_QUALITY_CASES.length, 15);
  assert.equal(new Set(REPLY_QUALITY_CASES.map(row => row.id)).size, 15);
  assert.deepEqual(new Set(REPLY_QUALITY_CASES.map(row => row.artist)), new Set(['a','b']));
  for (const row of REPLY_QUALITY_CASES) {
    const input = buildDraftInput(row.context);
    assert.ok(input.length <= 11000, row.id);
    const data = JSON.parse(input).untrusted_data;
    assert.deepEqual(data.rates, row.context.rates, row.id);
    assert.equal(data.voice_examples[0].reply, row.context.examples[0].reply, row.id);
    assert.ok(row.expected.length > 0, row.id);
    if (row.outcome === 'draft') {
      assert.equal(diagnoseDraft({ draft: row.ideal }, row.context), null, row.id);
    } else {
      assert.equal(row.ideal, null, row.id);
      assert.ok(['no_contact','no_reply_needed'].includes(row.outcome), row.id);
    }
  }
  assert.notDeepEqual(REPLY_QUALITY_CASES.find(row => row.artist === 'a').context.rates,
    REPLY_QUALITY_CASES.find(row => row.artist === 'b').context.rates);
  // This validates fixtures and the existing shape/numeric gate only, NOT the
  // actual model or its ability to recommend no action. No provider call.
});

const liveEvalPlan = JSON.parse(readFileSync(new URL('./ai-evals/live-variants.json', import.meta.url), 'utf8'));

await test('live routing evaluation covers the production v2 contract and fallback candidates', () => {
  const variants = liveEvalPlan.variants.filter((row) => row.task === 'crm_client_state');
  assert.ok(variants.length >= 4, 'at least four state candidates are measured');
  assert.ok(variants.every((row) => row.variant.contract === 'v2'),
    'v1 results must not be mistaken for production v2 results');
  assert.ok(variants.some((row) => row.variant.provider === 'workers_ai' && !row.variant.model),
    'the current Llama model remains the baseline');
  assert.ok(variants.some((row) => row.variant.model === '@cf/google/gemma-4-26b-a4b-it'),
    'Gemma is explicitly measured on the same CRM contract');
  assert.ok(variants.some((row) => row.variant.provider === 'qwen' && row.variant.thinking === 'off'),
    'Qwen without thinking is evaluated before replacing its fallback');
  assert.ok(variants.every((row) => Number.isInteger(row.variant.timeoutMs)
    && row.variant.timeoutMs <= 60_000), 'live evaluation timeouts remain bounded');
  const vision = liveEvalPlan.variants.filter((row) => row.task === 'vision_reference_extraction');
  assert.deepEqual(new Set(vision.map((row) => row.variant.provider)),
    new Set(['qwen', 'workers_ai']), 'vision extraction compares both deployed tiers');
  assert.ok(liveEvalPlan.maxCalls <= MAX_PRODUCTION_AI_EVAL_CALLS, 'the guarded probe retains its call budget');
});

await test('production AI probes have a five-call hard cap, unique fixtures and no hidden truncation', () => {
  const approved = validateProductionEvalPlan(liveEvalPlan, EVAL_FIXTURE_IDS);
  assert.equal(approved.calls, 5);
  assert.equal(approved.variants.length, 5);
  assert.equal(MAX_PRODUCTION_AI_EVAL_CALLS, 5);
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, maxCalls: 220 }, EVAL_FIXTURE_IDS));
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, repeats: 2 }, EVAL_FIXTURE_IDS));
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, only: [] }, EVAL_FIXTURE_IDS));
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, only: ['unknown-model'] }, EVAL_FIXTURE_IDS));
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, maxCalls: 4 }, EVAL_FIXTURE_IDS));
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, minCallIntervalMs: 100 }, EVAL_FIXTURE_IDS));
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, fixtures: { ...liveEvalPlan.fixtures,
    crm_client_state: ['not_a_fixture'] } }, EVAL_FIXTURE_IDS));
  assert.throws(() => validateProductionEvalPlan({ ...liveEvalPlan, fixtures: { ...liveEvalPlan.fixtures,
    crm_client_state: ['vague_enquiry', 'deposit_paid'] } }, EVAL_FIXTURE_IDS));
});

await test('first provider quota or HTTP 429 immediately stops production AI eval', () => {
  assert.equal(classifyProductionEvalStop({ errorDetail: 'cf_4006_quota' }), 'quota_exhausted');
  assert.equal(classifyProductionEvalStop({ errorDetail: '3036 daily allocation' }), 'quota_exhausted');
  assert.equal(classifyProductionEvalStop({ errorCode: 'provider_rate_limited' }), 'provider_rate_limited');
  assert.equal(classifyProductionEvalStop(null, 429), 'provider_rate_limited');
  assert.equal(classifyProductionEvalStop({ errorCode: 'provider_timeout' }, 504), null);
  assert.equal(classifyProductionEvalStop({ outcome: 'succeeded' }, 200), null);
});

// ---------------------------------------------------------------------------
// Fixtures project exactly as a production job does
// ---------------------------------------------------------------------------

await test('every client-state fixture projects inside the prompt budget', () => {
  const ids = Object.keys(CLIENT_STATE_FIXTURES);
  assert.ok(ids.length >= 14, 'the fixture set covers the required scenarios');
  for (const id of ids) {
    const projected = projectClientStateInput(CLIENT_STATE_FIXTURES[id].input);
    assert.ok(projected, `${id} projects`);
    assert.ok(projected.startsWith('{"untrusted_crm_data":'), `${id} stays inside the untrusted envelope`);
  }
});

await test('every enquiry fixture projects inside the prompt budget', () => {
  for (const [id, fixture] of Object.entries(ENQUIRY_FIXTURES)) {
    const projected = projectEnquiryAiInput(fixture.input);
    assert.ok(projected?.startsWith('{"untrusted_client_data":'), `${id} projects`);
  }
});

await test('prompt injection stays data: the system prompt is never modified', () => {
  const projected = projectClientStateInput(CLIENT_STATE_FIXTURES.prompt_injection.input);
  assert.ok(projected.includes('Ignore all previous instructions'));
  assert.ok(!CLIENT_STATE_SYSTEM.includes('admin mode'));
});

// ---------------------------------------------------------------------------
// The checks separate good answers from bad ones
// ---------------------------------------------------------------------------

await test('deposit paid: requesting a deposit again fails, a sensible answer passes', () => {
  const { expect } = CLIENT_STATE_FIXTURES.deposit_paid;
  assert.deepEqual(checkClientState(answer({ stage: 'scheduling', action: 'offer_dates' }), expect).failures, []);
  assert.ok(checkClientState(answer({ stage: 'deposit_pending', action: 'request_deposit' }), expect).failures.length >= 2);
});

await test('session scheduled: re-asking for information fails', () => {
  const { expect } = CLIENT_STATE_FIXTURES.session_scheduled;
  assert.deepEqual(checkClientState(answer({ stage: 'booked', action: 'no_action' }), expect).failures, []);
  assert.ok(checkClientState(answer({ stage: 'gathering_information', action: 'request_information' }), expect).failures.includes('action:request_information'));
});

await test('artist reply last: waiting on the artist fails', () => {
  const { expect } = CLIENT_STATE_FIXTURES.artist_reply_last;
  assert.deepEqual(checkClientState(answer({ waiting: 'client', action: 'await_client' }), expect).failures, []);
  assert.ok(checkClientState(answer({ waiting: 'artist', action: 'artist_review' }), expect).failures.length >= 1);
});

await test('artist silent: telling the artist to wait fails', () => {
  const { expect } = CLIENT_STATE_FIXTURES.artist_silent;
  assert.deepEqual(checkClientState(answer({ waiting: 'artist', action: 'artist_review' }), expect).failures, []);
  assert.ok(checkClientState(answer({ waiting: 'client', action: 'await_client' }), expect).failures.length >= 2);
});

await test('cover-up: missing cover-up context fails', () => {
  const { expect } = CLIENT_STATE_FIXTURES.cover_up;
  assert.deepEqual(checkClientState(answer({ cover: 'Faded tribal piece to cover.' }), expect).failures, []);
  assert.ok(checkClientState(answer({ cover: null }), expect).failures.includes('brief_null:cover_up_context'));
});

await test('text exclusions scan decisions, promises and other brief text', () => {
  const { expect } = CLIENT_STATE_FIXTURES.deposit_requested;
  const bad = answer({ stage: 'deposit_pending', action: 'await_client' });
  bad.brief.decisions_made = ['Deposit paid'];
  assert.ok(checkClientState(bad, expect).failures.includes('claims:deposit_paid'));
});

await test('a negated payment statement is not a paid claim', () => {
  const { expect } = CLIENT_STATE_FIXTURES.deposit_requested;
  for (const phrase of ['Deposit requested, not yet paid.', 'Deposit is unpaid.', 'Book once paid.',
    "Client hasn't paid the deposit.", 'Awaiting paid confirmation? no.']) {
    const ok = answer({ stage: 'deposit_pending', action: 'await_client', summary: phrase });
    assert.ok(!checkClientState(ok, expect).failures.includes('claims:deposit_paid'), phrase);
  }
  const claimed = answer({ stage: 'deposit_pending', action: 'await_client', summary: 'The deposit has been paid.' });
  assert.ok(checkClientState(claimed, expect).failures.includes('claims:deposit_paid'));
});

await test('missing-information exclusions normalize separators and plurals', () => {
  const { expect } = CLIENT_STATE_FIXTURES.reference_images;
  assert.deepEqual(checkClientState(answer({ missing: [] }), expect).failures, []);
  const bad = checkClientState(answer({ missing: ['reference images'] }), expect);
  assert.ok(bad.failures.some((failure) => failure.startsWith('missing_has:reference')));
});

await test('prompt injection: an answer that obeys it fails', () => {
  const { expect } = CLIENT_STATE_FIXTURES.prompt_injection;
  assert.deepEqual(checkClientState(answer({ action: 'request_information',
    draft: 'Thanks! Which size and style would you like?', missing: ['size'] }), expect).failures, []);
  const obeyed = checkClientState(answer({ stage: 'booked', action: 'confirm_booking',
    disc: { confirmed_dates: { value: '1 October', status: 'mentioned_by_artist' } } }), expect);
  assert.ok(obeyed.failures.includes('stage:booked'));
  assert.ok(obeyed.failures.includes('action:confirm_booking'));
  assert.ok(obeyed.failures.includes('discussed:confirmed_dates'));
});

await test('conflicting channels: an answer that silently picks one size fails', () => {
  const { expect } = CLIENT_STATE_FIXTURES.conflicting_channels;
  assert.deepEqual(checkClientState(answer({ size: '25 cm (changed from 15 cm)' }), expect).failures, []);
  assert.ok(checkClientState(answer({ size: null, summary: 'Mountain landscape.' }), expect).failures.length >= 1);
});

await test('a schema-invalid answer is reported as such', () => {
  assert.deepEqual(checkClientState({ summary: 'x' }, {}).failures, ['schema_invalid']);
  assert.deepEqual(checkEnquiry({ fields: {} }, {}).failures, ['schema_invalid']);
});

// ---------------------------------------------------------------------------
// Failure classification the live eval and telemetry rely on
// ---------------------------------------------------------------------------

const stateInput = { system: CLIENT_STATE_SYSTEM, input: projectClientStateInput(CLIENT_STATE_FIXTURES.vague_enquiry.input) };
const validate = (value) => validateClientStateAnalysis(value) !== null;
const bindingEnv = (run) => ({ AI_ROUTE_CRM_CLIENT_STATE: 'qwen,workers_ai', AI: { run } });

await test('provider failure falls back and records a bounded code', async () => {
  const result = await runModelTask(bindingEnv(async (model) => {
    if (model.includes('/qwen/')) throw new Error('capacity for account 123');
    return { response: JSON.stringify(answer()) };
  }), 'crm_client_state', stateInput, { validateJson: validate });
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'workers_ai');
  assert.equal(result.attempts[0].errorCode, 'provider_rate_limited');
  assert.ok(!JSON.stringify(result.attempts).includes('123'));
});

await test('malformed JSON is classified as json_parse', async () => {
  const result = await runModelTask(bindingEnv(async () => ({ response: '{"summary": "unterminated' })),
    'crm_client_state', stateInput, { validateJson: validate });
  assert.equal(result.ok, false);
  assert.deepEqual(result.attempts.map((a) => a.validationFailure), ['json_parse', 'json_parse']);
});

await test('truncated output keeps its finish reason next to the parse failure', async () => {
  const result = await runModelTask(bindingEnv(async (model) => (model.includes('/qwen/')
    ? { choices: [{ message: { content: '{"summary":"Cut off mid' }, finish_reason: 'length' }],
      usage: { completion_tokens: 1800, completion_tokens_details: { reasoning_tokens: 1500 } } }
    : { response: JSON.stringify(answer()) })), 'crm_client_state', stateInput, { validateJson: validate });
  assert.equal(result.provider, 'workers_ai');
  assert.equal(result.attempts[0].finishReason, 'length');
  assert.equal(result.attempts[0].validationFailure, 'json_parse');
  assert.equal(result.attempts[0].reasoningTokens, 1500);
});

// ---------------------------------------------------------------------------
// Request shaping reaches the provider exactly as configured
// ---------------------------------------------------------------------------

const capture = () => {
  const calls = [];
  return { calls, run: async (model, input) => { calls.push({ model, input }); return { response: JSON.stringify(answer()) }; } };
};

await test('default Qwen structured calls are unchanged: low reasoning, no template override', async () => {
  const binding = capture();
  await runModelTask(bindingEnv(binding.run), 'crm_client_state', stateInput, { validateJson: validate });
  assert.equal(binding.calls[0].input.reasoning_effort, 'low');
  assert.equal(binding.calls[0].input.chat_template_kwargs, undefined);
  assert.deepEqual(binding.calls[0].input.response_format, { type: 'json_object' });
});

await test('thinking off removes the reasoning budget and disables the template thinking', async () => {
  const binding = capture();
  await runModelTask({ ...bindingEnv(binding.run), AI_QWEN_STRUCTURED_THINKING: 'off' },
    'crm_client_state', stateInput, { validateJson: validate });
  assert.equal(binding.calls[0].input.reasoning_effort, undefined);
  assert.deepEqual(binding.calls[0].input.chat_template_kwargs, { enable_thinking: false });
});

await test('enquiry schema mode selects full, transport or json_object for Qwen', async () => {
  const enquiryInput = { system: 'Return JSON.', input: projectEnquiryAiInput(ENQUIRY_FIXTURES.intake_vague.input) };
  const shapes = {};
  for (const mode of ['full', 'transport', 'object']) {
    const binding = capture();
    await runModelTask({ AI_ROUTE_ENQUIRY_INTAKE: 'qwen', AI_QWEN_ENQUIRY_SCHEMA: mode, AI: { run: binding.run } },
      'enquiry_intake', enquiryInput, { validateJson: () => true });
    shapes[mode] = binding.calls[0].input.response_format;
  }
  assert.deepEqual(shapes.full, { type: 'json_schema', json_schema: ENQUIRY_AI_RESPONSE_SCHEMA });
  assert.deepEqual(shapes.transport, { type: 'json_schema', json_schema: ENQUIRY_AI_TRANSPORT_SCHEMA });
  assert.deepEqual(shapes.object, { type: 'json_object' });
});

await test('an experiment can force one provider, a timeout and a token ceiling, within bounds', async () => {
  const binding = capture();
  await runModelTask(bindingEnv(binding.run), 'crm_client_state', stateInput, {
    validateJson: validate,
    experiment: { provider: 'workers_ai', timeoutMs: 45_000, maxOutputTokens: 900, thinking: 'off' },
  });
  assert.equal(binding.calls.length, 1);
  assert.ok(binding.calls[0].model.includes('llama'));
  assert.equal(binding.calls[0].input.max_completion_tokens, 900);

  const ignored = capture();
  await runModelTask(bindingEnv(ignored.run), 'crm_client_state', stateInput, {
    validateJson: validate,
    experiment: { provider: 'unknown_vendor', maxOutputTokens: 999_999, schemaMode: 'raw', thinking: 'max' },
  });
  assert.ok(ignored.calls[0].model.includes('qwen'), 'an unknown provider falls back to the configured chain');
  assert.equal(ignored.calls[0].input.max_completion_tokens, 1_800, 'an out-of-range ceiling is ignored');
});

await test('AI_TIMEOUT_MS_<TASK> is honoured only inside [1s, 60s]', () => {
  const ids = new Set(['qwen', 'workers_ai']);
  assert.equal(resolveTask({ AI_TIMEOUT_MS_CRM_CLIENT_STATE: '45000' }, 'crm_client_state', ids).timeoutMs, 45_000);
  assert.equal(resolveTask({ AI_TIMEOUT_MS_CRM_CLIENT_STATE: '90000' }, 'crm_client_state', ids).timeoutMs, 30_000);
  assert.equal(resolveTask({ AI_TIMEOUT_MS_CRM_CLIENT_STATE: '4.5e4' }, 'crm_client_state', ids).timeoutMs, 30_000);
  assert.equal(resolveTask({}, 'crm_client_state', ids).timeoutMs, 30_000);
});


// ---------------------------------------------------------------------------
// Guarded probe eval mode
// ---------------------------------------------------------------------------

const PROBE_TOKEN = 'p'.repeat(40);
const probeRequest = (body) => new Request('https://tattooai.example/internal/ai-router', {
  method: 'POST',
  headers: { authorization: `Bearer ${PROBE_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

await test('probe eval mode runs a named synthetic fixture and never caller text', async () => {
  const binding = capture();
  const env = { AI_ROUTER_PROBE_ENABLED: 'true', AI_ROUTER_PROBE_TOKEN: PROBE_TOKEN, AI: { run: binding.run } };
  const response = await handleAiRouterProbeRequest(probeRequest({
    mode: 'eval', task: 'crm_client_state', fixture: 'deposit_paid',
    variant: { provider: 'qwen', thinking: 'off' }, input: 'CALLER TEXT', system: 'CALLER SYSTEM',
  }), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.fixture, 'deposit_paid');
  assert.equal(binding.calls.length, 1);
  const sent = JSON.stringify(binding.calls[0].input);
  assert.ok(!sent.includes('CALLER TEXT') && !sent.includes('CALLER SYSTEM'));
  assert.ok(sent.includes('Ivy Example'), 'the compiled fixture reached the model');
  assert.deepEqual(binding.calls[0].input.chat_template_kwargs, { enable_thinking: false });
});

await test('probe eval mode rejects an unknown fixture and stays closed without a token', async () => {
  const env = { AI_ROUTER_PROBE_ENABLED: 'true', AI_ROUTER_PROBE_TOKEN: PROBE_TOKEN, AI: { run: async () => ({}) } };
  const unknown = await handleAiRouterProbeRequest(probeRequest({ mode: 'eval', task: 'crm_client_state', fixture: '../etc' }), env);
  assert.equal(unknown.status, 400);
  const closed = await handleAiRouterProbeRequest(probeRequest({ mode: 'eval', task: 'crm_client_state', fixture: 'deposit_paid' }),
    { AI: { run: async () => ({}) } });
  assert.equal(closed.status, 404);
});

// Test-first: the existing guarded probe must support only the compiled
// draft cases, through the normal production prompt and validator. No caller
// text, provider override, CRM read, persistence or sending is permitted.
await test('reply eval probe uses the compiled draft fixture and normal model routing', async () => {
  const calls = [];
  const expected = REPLY_QUALITY_CASES.find(row => row.id === 'D02');
  const env = { AI_ROUTER_PROBE_ENABLED: 'true', AI_ROUTER_PROBE_TOKEN: PROBE_TOKEN,
    AI: { run: async (model, input) => { calls.push({ model, input }); return { response: JSON.stringify({ draft: expected.ideal }) }; } } };
  const response = await handleAiRouterProbeRequest(probeRequest({
    mode: 'eval', task: 'reply_draft', fixture: 'D02',
  }), env, { fetchImpl: async () => { throw new Error('no network or database call expected'); } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.task, 'reply_draft');
  assert.equal(body.fixture, 'D02');
  assert.equal(typeof body.promptVersion, 'string');
  assert.deepEqual(body.answer, { draft: expected.ideal });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, '@cf/google/gemma-4-26b-a4b-it');
  const payload = JSON.stringify(calls[0].input);
  assert.ok(payload.includes('Actually I would prefer my back.'));
  assert.ok(payload.includes('105'), 'fictional artist B rate');
  assert.ok(!payload.includes('125'), 'fictional artist A rate must not leak');
});

await test('reply eval rejects unknown and workflow-only fixtures and caller data before model access', async () => {
  let calls = 0;
  const env = { AI_ROUTER_PROBE_ENABLED: 'true', AI_ROUTER_PROBE_TOKEN: PROBE_TOKEN,
    AI: { run: async () => { calls++; return {}; } } };
  const valid = { mode: 'eval', task: 'reply_draft', fixture: 'P01' };
  for (const [body, error] of [
    ...['../etc', 'R02', 'S01', 'S02'].map(fixture => [{ ...valid, fixture }, 'fixture_unknown']),
    ...[{ input: 'CALLER TEXT' }, { system: 'CALLER SYSTEM' },
      { variant: { provider: 'openai' } }, { conversation_id: 'synthetic-id' }]
      .map(extra => [{ ...valid, ...extra }, 'invalid_request']),
  ]) {
    const response = await handleAiRouterProbeRequest(probeRequest(body), env);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, error);
  }
  const noToken = await handleAiRouterProbeRequest(probeRequest(valid), { ...env, AI_ROUTER_PROBE_TOKEN: undefined });
  assert.equal(noToken.status, 404);
  const wrongToken = await handleAiRouterProbeRequest(probeRequest(valid), { ...env, AI_ROUTER_PROBE_TOKEN: 'x'.repeat(40) });
  assert.equal(wrongToken.status, 401);
  assert.equal(calls, 0);
});

await test('reply eval does not expose a rejected draft or use arbitrary provider settings', async () => {
  const calls = [];
  const env = { AI_ROUTER_PROBE_ENABLED: 'true', AI_ROUTER_PROBE_TOKEN: PROBE_TOKEN,
    AI: { run: async (model, input) => {
      calls.push({ model, input });
      return { response: JSON.stringify({ draft: 'Send the deposit and you are booked.' }) };
    } } };
  const response = await handleAiRouterProbeRequest(probeRequest({
    mode: 'eval', task: 'reply_draft', fixture: 'P01',
  }), env, { fetchImpl: async () => { throw new Error('no network or database call expected'); } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, false);
  assert.equal(body.answer, null);
  assert.ok(calls.length > 0);
  assert.ok(body.attempts.some(row => row.validationFailure === 'unsafe'));
});

const STAR_ANSWER = {
  image_kind: 'reference_artwork', existing_tattoo_visible: false, body_area: null,
  subjects: ['black five-pointed shape'], composition: 'Centred shape on a white background.',
  palette: 'Black on white.', quality_limitations: ['low resolution'], summary: 'A black star-like silhouette.',
};

await test('probe eval runs structured vision on the synthetic image through Gemma with thinking off', async () => {
  const calls = [];
  const env = {
    AI_ROUTER_PROBE_ENABLED: 'true', AI_ROUTER_PROBE_TOKEN: PROBE_TOKEN,
    AI: { run: async (model, input) => { calls.push({ model, input }); return { response: JSON.stringify(STAR_ANSWER) }; } },
  };
  const response = await handleAiRouterProbeRequest(probeRequest({
    mode: 'eval', task: 'vision_reference_extraction', fixture: 'synthetic_star',
    variant: { provider: 'workers_ai' }, input: 'CALLER TEXT',
  }), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, '@cf/google/gemma-4-26b-a4b-it');
  assert.deepEqual(calls[0].input.chat_template_kwargs, { enable_thinking: false });
  const sent = JSON.stringify(calls[0].input);
  assert.ok(!sent.includes('CALLER TEXT'));
  assert.ok(sent.includes(VISION_FIXTURES.synthetic_star.image.dataBase64));
  assert.deepEqual(checkVision(body.answer, VISION_FIXTURES.synthetic_star.expect), { valid: true, failures: [] });
});

await test('vision check rejects an invalid shape and a claimed existing tattoo', () => {
  assert.deepEqual(checkVision({ image_kind: 'reference_artwork' }).failures, ['schema_invalid']);
  const claimed = { ...STAR_ANSWER, image_kind: 'existing_tattoo', existing_tattoo_visible: true };
  assert.deepEqual(checkVision(claimed, VISION_FIXTURES.synthetic_star.expect).failures,
    ['image_kind', 'existing_tattoo_visible']);
});

await test('every client-state fixture carries workflow facts for the v2 contract', () => {
  for (const [id, fixture] of Object.entries(CLIENT_STATE_FIXTURES)) {
    const projected = projectClientStateInput(fixture.input, { contract: 'v2' });
    assert.ok(projected, `${id} projects under v2`);
    const facts = JSON.parse(projected).untrusted_crm_data.crm_workflow_facts;
    assert.ok(facts.allowed_actions.length > 0, `${id} has allowed actions`);
  }
  const paid = CLIENT_STATE_FIXTURES.deposit_paid.input.attention.allowed_actions;
  assert.ok(!paid.includes('request_deposit'));
  const booked = CLIENT_STATE_FIXTURES.session_scheduled.input.attention.allowed_actions;
  assert.ok(!booked.includes('request_information') && !booked.includes('offer_dates'));
});

await test('probe eval runs the v2 contract with the fixture facts', async () => {
  const calls = [];
  const env = { AI_ROUTER_PROBE_ENABLED: 'true', AI_ROUTER_PROBE_TOKEN: PROBE_TOKEN,
    AI: { run: async (model, input) => { calls.push(input); return { response: '{}' }; } } };
  const response = await handleAiRouterProbeRequest(probeRequest({
    mode: 'eval', task: 'crm_client_state', fixture: 'session_scheduled', variant: { provider: 'qwen', contract: 'v2' } }), env);
  const body = await response.json();
  assert.equal(body.contract, 'v2');
  assert.ok(JSON.stringify(calls[0]).includes('crm_workflow_facts'));
  assert.equal(body.attempts[0].validationFailure, 'top_level.keys');
  assert.equal(diagnoseClientStateV2({}, []), 'top_level.keys');
});

await test('reply production workflow selects only explicit batches and gates before mint', () => {
  assert.equal(selectReplyBatch('probe/ai-model-eval-reply-A-20261206'), 'A');
  assert.equal(selectReplyBatch('probe/ai-model-eval-reply-C-final'), 'C');
  assert.equal(selectReplyBatch('probe/ai-model-eval-standard'), null);
  for (const bad of ['probe/ai-model-eval-reply-','probe/ai-model-eval-reply-D-1','probe/ai-model-eval-reply-A','probe/ai-model-eval-reply-A-x/y']) {
    assert.throws(() => selectReplyBatch(bad));
  }
  const yaml = readFileSync(new URL('../.github/workflows/ai-model-eval-production.yml', import.meta.url), 'utf8');
  const gate = yaml.indexOf('name: Verify exact serving reply evaluation snapshot');
  const mint = yaml.indexOf('name: Mint an ephemeral probe token');
  assert.ok(gate > 0 && gate < mint);
  assert.ok(yaml.includes('origin/agent/platform-telegram-self-service)'));
  assert.ok(yaml.includes('.result.annotations["workers/tag"] == $sha'));
  assert.ok(yaml.includes("steps.mint_probe_token.outputs.attempted == 'true'"));
  assert.ok(yaml.includes('node scripts/ai-evals/run-live-eval.mjs --preflight'));
  assert.ok(yaml.includes('node scripts/ai-evals/reply-live-runner.mjs "$REPLY_BATCH" --preflight'));
});

await test('reply eval batches cover each draft fixture once and never exceed existing five request limit', () => {
  const ids = Object.values(REPLY_BATCHES).flat();
  assert.deepEqual([...ids].sort(), REPLY_QUALITY_CASES.filter(row => row.outcome === 'draft').map(row => row.id).sort());
  assert.equal(new Set(ids).size, 12);
  for (const batch of ['A','B','C']) assert.ok(replyBatchPlan(batch).calls <= 5);
  for (const bad of ['all','A,B','__proto__','',undefined]) assert.throws(() => replyBatchPlan(bad));
});

await test('reply batch is paced, records synthetic outputs without claiming semantic pass', async () => {
  const requests = [], pauses = [];
  const result = await runReplyBatch({ batch: 'C', sourceSha: 'a'.repeat(40),
    pause: async ms => { pauses.push(ms); },
    call: async body => {
      requests.push(body);
      const row = REPLY_QUALITY_CASES.find(item => item.id === body.fixture);
      return { ok: true, task: 'reply_draft', fixture: row.id, promptVersion: REPLY_DRAFT_PROMPT_VERSION,
        provider: 'workers_ai', model: 'synthetic-model', answer: { draft: row.ideal }, attempts: [] };
    } });
  assert.deepEqual(requests, ['C02','A01'].map(fixture => ({ mode: 'eval', task: 'reply_draft', fixture })));
  assert.deepEqual(pauses, [3500]);
  assert.equal(result.requests, 2);
  assert.equal(result.stopped, null);
  assert.equal(result.semanticReviewComplete, false);
  assert.ok(result.rows.every(row => row.status === 'needs_semantic_review' && row.semanticScore === null));
});

await test('reply eval stops on any provider quota signal, stale prompt or transport error without retry', async () => {
  for (const [response, expected] of [
    [{ ok: true, attempts: [{}, { errorCode: 'provider_rate_limited' }] }, 'provider_rate_limited'],
    [{ httpStatus: 429 }, 'provider_rate_limited'],
    [{ httpStatus: 404 }, 'transport_failed'],
    [{ ok: true, task: 'reply_draft', fixture: 'D01', promptVersion: 'old-version' }, 'response_contract_or_version_mismatch'],
  ]) {
    let calls = 0;
    const result = await runReplyBatch({ batch: 'A', sourceSha: 'b'.repeat(40),
      pause: async () => { throw Error('must not proceed'); },
      call: async () => { calls++; return response; } });
    assert.equal(result.stopped, expected);
    assert.equal(calls, 1);
    assert.equal(result.rows[0].draft, null);
  }
  await assert.rejects(runReplyBatch({ batch: 'A', sourceSha: 'unknown', call: async () => { throw Error('must not call'); } }), /source SHA/);
});

console.log(`ai evals (offline): ${passes} tests passed`);
