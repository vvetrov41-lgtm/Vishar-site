#!/usr/bin/env node
// Synthetic only: the Clef shadow seam inside the v2 client-state job.
import assert from 'node:assert/strict';
import { processCrmAgentJob } from '../workers/lib/crm-agent.js';
import {
  ACCOUNT_USAGE_HOLD, ACCOUNT_USAGE_SQL, accountNeuronReader, hasNeuronHeadroom,
} from '../workers/lib/ai/clef-account-usage.js';
import { MAX_CALL_NEURONS, MAX_REQUEST_BYTES, runClefReplyShadow } from '../workers/lib/ai/clef-reply-shadow.js';

const JOB = {
  job_id: '33333333-3333-4333-8333-333333333333', lease_token: '44444444-4444-4444-8444-444444444444',
  job_type: 'refresh_client_ai_state',
  input: {
    client: { full_name: 'Synthetic Person' }, artist: { display_name: 'Studio' }, enquiries: [],
    crm_facts: { projects: [], sessions: [] }, reference_images: [], previous_brief: null,
    timeline: [{ source: 'communication', direction: 'inbound', text: 'Hi', occurred_at: '2026-09-23T10:00:00Z' }],
    attention: {
      last_speaker: 'client', reply_state: 'unknown', workflow_stage: 'new', deposit_state: 'none',
      has_future_tattoo_session: false, has_future_consultation: false, next_session_at: null,
      sla_state: 'ok', sla_reason: 'studio_reply_owed', waiting_on_candidate: 'artist',
      allowed_actions: ['artist_review', 'no_action'], conflicts: [],
    },
  },
};
const MESSAGE = '55555555-5555-4555-8555-555555555555';
const claim = { status: 'reserved', message_id: MESSAGE, relationship: 'new_contact',
  context_complete: true, dispatch_within_ms: 2000, has_upcoming_booking: false, has_confirmed_booking: false,
  deposit_outstanding: false, has_pending_booking: false, has_open_follow_up: false,
  turns: [{ speaker: 'client', text: 'Hi' }] };
const noul = (n) => ({ type: 'noul', noul: n });
const answer = { model: '@cf/cloudflare/clef-2', answers: {
  reply_needed: noul(0.95), closure: noul(0.05), new_enquiry: noul(0.05), existing_request: noul(0.05),
  potential_enquiry: noul(0.95), no_new_enquiry: noul(0.05),
} };

function harness(reservation = claim) {
  const calls = [];
  return { calls, supabase: { async rpc(name, args) {
    calls.push({ name, args });
    if (name.startsWith('service_reserve_clef_reply_shadow')) return reservation;
    return { status: name.includes('clef') ? 'recorded' : 'succeeded' };
  } } };
}
const env = (run) => ({ CRM_AGENT_ENABLED: 'true', CRM_AGENT_CONTRACT: 'v2', CLEF_REPLY_SHADOW: 'shadow', AI: { run } });
const snapshot = (at = Date.now(), over = {}) => ({ source: 'cloudflare_account_usage', aggregate: 'account_utc_day',
  utcDate: new Date(at).toISOString().slice(0, 10), usedNeurons: 0, sampling: 'none', completeThrough: at, observedAt: at, ...over });
const room = async () => snapshot();
const deps = { readNeuronHeadroom: room };
const runTask = async () => ({ ok: false, errorCode: 'all_providers_failed', attempts: [], routeSource: 'default', durationMs: 1 });

// Switch off: no RPC and no model call at all.
let h = harness();
let modelCalls = 0;
await runClefReplyShadow({ AI: { run: async () => { modelCalls += 1; } } }, JOB, h.supabase, {}, deps);
assert.deepEqual([h.calls.length, modelCalls], [0, 0]);

// The reader is held: the repository supplies none, and the worst case is fixed.
assert.deepEqual([await accountNeuronReader({})(), ACCOUNT_USAGE_HOLD, MAX_REQUEST_BYTES, MAX_CALL_NEURONS],
  [undefined, 'no_documented_exact_neuron_aggregate', 16384, 1430]);
// No proof of free room on the shared account: nothing is reserved or called.
const at = Date.UTC(2026, 11, 28, 12);
const proof = (over) => async () => snapshot(at, over);
for (const readNeuronHeadroom of [
  undefined, async () => null, async () => { throw new Error('unreadable'); },
  proof({ source: 'manual' }), proof({ aggregate: 'requests' }), proof({ sampling: 'adaptive' }),
  proof({ utcDate: '2026-12-27' }), proof({ usedNeurons: null }), proof({ usedNeurons: -1 }),
  proof({ completeThrough: undefined }), proof({ completeThrough: at - 61_000 }),
  proof({ observedAt: at - 61_000, completeThrough: at - 61_000 }), proof({ observedAt: at + 1 }),
  proof({ usedNeurons: 10000 - 5000 - MAX_CALL_NEURONS + 1 }),
]) {
  h = harness();
  await runClefReplyShadow(env(async () => { modelCalls += 1; }), JOB, h.supabase, {}, { readNeuronHeadroom, now: () => at });
  assert.deepEqual(h.calls, []);
}
// A total from before midnight UTC says nothing about today's allocation.
h = harness();
await runClefReplyShadow(env(async () => { modelCalls += 1; }), JOB, h.supabase, {},
  { readNeuronHeadroom: async () => snapshot(Date.UTC(2026, 11, 27, 23, 59, 30)), now: () => Date.UTC(2026, 11, 28, 0, 0, 10) });
assert.deepEqual([h.calls.length, modelCalls], [0, 0]);

// Not reserved, or a reservation that cannot be read: no model call.
for (const reservation of [null, { status: 'off' }, { status: 'replayed' }, { ...claim, message_id: 'x' },
  { ...claim, turns: [] }, { ...claim, dispatch_within_ms: undefined }, { ...claim, dispatch_within_ms: 2001 }, { ...claim, turns: [{ speaker: 'studio', text: 'Hello' }] }]) {
  h = harness(reservation);
  await runClefReplyShadow(env(async () => { modelCalls += 1; }), JOB, h.supabase, {}, deps);
  assert.deepEqual(h.calls.map((c) => c.name), ['service_reserve_clef_reply_shadow']);
}
assert.equal(modelCalls, 0);

// A reply that outlives the dispatch window is never sent to the model.
let clock = Date.now();
h = harness();
const slow = { async rpc(name, args) { clock += 2000; return h.supabase.rpc(name, args); } };
await runClefReplyShadow(env(async () => { modelCalls += 1; }), JOB, slow, {},
  { readNeuronHeadroom: async () => snapshot(clock), now: () => clock });
assert.deepEqual([h.calls.map((c) => c.name), modelCalls], [['service_reserve_clef_reply_shadow'], 0]);

// One call, both axes, and only bounded context leaves.
h = harness();
const requests = [];
await runClefReplyShadow(env(async (model, request) => { requests.push({ model, request }); return answer; }), JOB, h.supabase,
  { workflow_stage: 'new', waiting_on_candidate: 'artist', client_id: 'must-not-leak' }, deps);
assert.equal(requests.length, 1);
assert.equal(requests[0].model, '@cf/cloudflare/clef-2');
assert.equal(Object.keys(requests[0].request.questions).length, 6);
assert.deepEqual(Object.keys(requests[0].request.state).sort(),
  ['deposit_outstanding', 'has_confirmed_booking', 'has_open_follow_up', 'has_pending_booking', 'has_upcoming_booking',
    'relationship', 'turns', 'waiting_on_candidate', 'workflow_stage']);
assert.ok(!JSON.stringify(requests[0].request).includes('must-not-leak'));
assert.deepEqual([h.calls[1].args.p_reply_state, h.calls[1].args.p_enquiry_state], ['reply_required', 'potential_enquiry']);

// Missing turns: a confident closing answer still closes nothing.
const closing = { ...answer, answers: { ...answer.answers, reply_needed: noul(0.05), closure: noul(0.95),
  potential_enquiry: noul(0.05), no_new_enquiry: noul(0.95) } };
h = harness({ ...claim, context_complete: false, relationship: 'known_client', turns: [{ speaker: 'client', text: 'Thanks' }] });
await runClefReplyShadow(env(async () => closing), JOB, h.supabase, {}, deps);
assert.deepEqual([h.calls[1].args.p_reply_state, h.calls[1].args.p_enquiry_state], ['unclear', 'review']);

// An explicit "I will contact you when ready" closes the reply only with complete
// context and nothing open; a question is never closed.
for (const [text, over, expected] of [
  ["I'll get back to you when I'm ready.", {}, 'no_reply_needed'],
  ["I'll get back to you when I'm ready.", { context_complete: false }, 'unclear'],
  ["I'll get back to you when I'm ready.", { has_open_follow_up: true }, 'unclear'],
  ["I'll get back to you when I'm ready.", { deposit_outstanding: true }, 'unclear'],
  ["I'll get back to you when I'm ready.", { has_pending_booking: true }, 'unclear'],
  ["I'll get back to you when I'm ready, but what date is free?", {}, 'unclear'],
]) {
  h = harness({ ...claim, relationship: 'existing_enquiry', turns: [{ speaker: 'client', text }], ...over });
  const unsure = { ...answer, answers: { ...answer.answers, reply_needed: noul(0.5), closure: noul(0.5) } };
  await runClefReplyShadow(env(async () => unsure), JOB, h.supabase, {}, deps);
  assert.equal(h.calls[1].args.p_reply_state, expected, text);
}
h = harness({ ...claim, relationship: 'known_client', turns: [{ speaker: 'client', text: 'Did the payment arrive?' }] });
await runClefReplyShadow(env(async () => closing), JOB, h.supabase, {}, deps);
assert.equal(h.calls[1].args.p_reply_state, 'unclear');

// A confidently wrong "no reply needed" closes neither a request written without
// a question mark nor a deferral with something open. Plain thanks still close.
for (const [text, over, expected] of [
  ['Can you send the payment link', {}, 'unclear'],
  ['Could we move to Friday', {}, 'unclear'],
  ['Is Friday still free', {}, 'unclear'],
  ['Where do I come for my appointment', {}, 'unclear'],
  ['Thanks! Please send the address.', {}, 'unclear'],
  ['Можете прислать ссылку на оплату', {}, 'unclear'],
  ["I'll get back to you when I'm ready.", { has_open_follow_up: true }, 'unclear'],
  ["I'll get back to you when I'm ready.", { deposit_outstanding: true }, 'unclear'],
  ["I'll get back to you when I'm ready.", { has_pending_booking: true }, 'unclear'],
  ["I'll get back to you when I'm ready.", { has_upcoming_booking: true }, 'unclear'],
  ["I'll get back to you when I'm ready.", {}, 'no_reply_needed'],
  ['Thanks, see you Friday', { has_confirmed_booking: true }, 'no_reply_needed'],
  ['Great, thank you so much!', {}, 'no_reply_needed'],
]) {
  h = harness({ ...claim, relationship: 'known_client', turns: [{ speaker: 'client', text }], ...over });
  await runClefReplyShadow(env(async () => closing), JOB, h.supabase, {}, deps);
  assert.equal(h.calls[1].args.p_reply_state, expected, text);
}

// Over the size limit the oldest turns are dropped and the same hold applies.
const long = (speaker) => ({ speaker, text: 'я'.repeat(600) });
h = harness({ ...claim, relationship: 'known_client',
  turns: [long('client'), long('studio'), long('client'), long('studio'), { speaker: 'client', text: 'я'.repeat(2000) }] });
let sent;
await runClefReplyShadow(env(async (_model, request) => { sent = request; return closing; }), JOB, h.supabase, {}, deps);
assert.ok(new TextEncoder().encode(JSON.stringify(sent)).length <= MAX_REQUEST_BYTES);
assert.ok(sent.state.turns.length < 5 && sent.state.turns.at(-1).text.length === 2000);
assert.deepEqual([h.calls[1].args.p_reply_state, h.calls[1].args.p_enquiry_state], ['unclear', 'review']);

// Invalid, thrown and slow answers never read as closed or routine, and are not retried.
for (const run of [async () => ({ model: 'other' }), async () => { throw new Error('down'); }, () => new Promise(() => {})]) {
  h = harness();
  let calls = 0;
  await runClefReplyShadow(env((...args) => { calls += 1; return run(...args); }), JOB, h.supabase, {}, { ...deps, timeoutMs: 20 });
  assert.equal(calls, 1);
  // A first contact's greeting stays owed a reply without any model answer.
  assert.deepEqual([h.calls[1].args.p_reply_state, h.calls[1].args.p_enquiry_state], ['reply_required', 'potential_enquiry']);
}

// Inside the job: a failing shadow changes nothing in the incumbent outcome or its writes.
const stateAnswer = {
  summary: 'New contact said hello.',
  brief: {
    project_summary: 'No project yet.', placement: null, style: null, colour: null, size: null,
    cover_up_context: null, constraints: [], decisions_made: [], open_questions: [], promises_to_client: [],
    last_interaction: 'Said hello.',
    discussed: Object.fromEntries(['session_estimate', 'price', 'deposit', 'candidate_dates', 'confirmed_dates']
      .map((key) => [key, { value: null, status: 'not_discussed' }])),
  },
  reply_state: 'reply_required',
  next_action: { action_type: 'artist_review', reason: 'Look at the greeting.', priority: 'normal', missing_information: [] },
};
const stateTask = async () => ({ ok: true, json: stateAnswer, provider: 'qwen', model: '@cf/qwen/qwen3.8-27b',
  attempts: [], routeSource: 'default', durationMs: 1 });
const writes = (calls) => calls.filter((c) => !c.name.includes('clef') && c.name !== 'service_record_ai_run');
const plain = harness();
const before = await processCrmAgentJob({ CRM_AGENT_ENABLED: 'true', CRM_AGENT_CONTRACT: 'v2' }, JOB,
  { supabase: plain.supabase, runTask: stateTask });
const shadowed = harness();
const after = await processCrmAgentJob(env(async () => { throw new Error('down'); }), JOB,
  { supabase: shadowed.supabase, runTask: stateTask, ...deps });
assert.equal(after.outcome, before.outcome);
assert.deepEqual(writes(shadowed.calls), writes(plain.calls));
assert.ok(shadowed.calls.some((c) => c.name === 'service_record_clef_reply_shadow'));
// As production runs it, with no usage reader, the job never reaches the shadow.
const unproven = harness();
await processCrmAgentJob(env(async () => { modelCalls += 1; }), JOB, { supabase: unproven.supabase, runTask: stateTask });
assert.deepEqual([unproven.calls.filter((c) => c.name.includes('clef')).length, modelCalls], [0, 0]);
await processCrmAgentJob(env(async () => answer), JOB, { supabase: harness().supabase, runTask });
// The native reading is sampled and has no watermark, so the strict path refuses
// it; unreadable results are unknown. The pilot path asks only its own RPC.
const sql = (result) => ({ query: async ({ query, params }) => {
  assert.equal(query, ACCOUNT_USAGE_SQL);
  assert.equal(params.dayStart, `${params.observedAt.slice(0, 10)}T00:00:00.000Z`);
  return result;
} });
const reading = await accountNeuronReader({ ANALYTICS_SQL: sql({ rows: 1, data: [{ neurons: 12 }] }) })();
assert.deepEqual([reading.usedNeurons, reading.sampling, reading.completeThrough], [12, 'adaptive', null]);
assert.equal(hasNeuronHeadroom(reading, MAX_CALL_NEURONS, Date.now()), false);
const row = (value) => ({ rows: 1, data: [value] });
for (const bad of [{}, { rows: 0, data: [] }, { data: [{ neurons: 1 }] }, row({ neurons: null }), row({ neurons: '12' }),
  row({ neurons: -1 }), row({ neurons: 1, modelId: 'x' }), row({})]) {
  assert.equal(await accountNeuronReader({ ANALYTICS_SQL: sql(bad) })(), undefined);
}
const ticks = [Date.UTC(2026, 11, 28, 23, 59, 59), Date.UTC(2026, 11, 29, 0, 0, 1)];
assert.equal(await accountNeuronReader({ ANALYTICS_SQL: sql(row({ neurons: 1 })) }, () => ticks.shift())(), undefined);
h = harness();
await runClefReplyShadow({ ...env(async () => { throw new Error('unused'); }), ANALYTICS_SQL: sql(row({ neurons: 0 })) },
  JOB, h.supabase);
assert.deepEqual(h.calls, []);
for (const reservation of [{ status: 'off' }, { status: 'budget' }, { status: 'out_of_scope' }, claim]) {
  h = harness(reservation);
  let calls = 0;
  await runClefReplyShadow({ ...env(async () => { calls += 1; return answer; }), CLEF_REPLY_SHADOW: 'pilot' }, JOB, h.supabase);
  assert.equal(h.calls[0].name, 'service_reserve_clef_reply_shadow_residual');
  assert.equal(calls, reservation === claim ? 1 : 0);
}
// The separate trial asks and records only through its own RPCs, and a refusal
// never falls back to another admission.
for (const reservation of [{ status: 'off' }, { status: 'budget' }, { status: 'no_account_evidence' }, claim]) {
  h = harness(reservation);
  let calls = 0;
  await runClefReplyShadow({ ...env(async () => { calls += 1; return answer; }), CLEF_REPLY_SHADOW: 'trial' }, JOB, h.supabase);
  assert.deepEqual(h.calls.map((c) => c.name), reservation === claim
    ? ['service_reserve_clef_reply_shadow_trial', 'service_record_clef_reply_shadow_trial']
    : ['service_reserve_clef_reply_shadow_trial']);
  assert.equal(calls, reservation === claim ? 1 : 0);
}
console.log('Clef reply shadow tests passed.');
