#!/usr/bin/env node
// Phase 3 narrow client-state contract (CRM_AGENT_CONTRACT=v2).
import assert from 'node:assert/strict';
import { REPLY_QUALITY_CASES } from '../workers/lib/ai/reply-quality-fixtures.js';
import { createHash } from 'node:crypto';
import { CLIENT_COMMUNICATION_POLICY } from '../workers/lib/ai/client-communication-policy.js';
import { processCrmAgentJob, projectClientStateInput, contractVersion, explicitClientContactBoundary } from '../workers/lib/crm-agent.js';
import {
  CLIENT_DRAFT_PROMPT_VERSION, CLIENT_DRAFT_SYSTEM, CLIENT_STATE_V2_PROMPT_VERSION, CLIENT_STATE_V2_SYSTEM,
  diagnoseClientStateV2, normalizeClientStateV2,
} from '../workers/lib/ai/client-state-schema.js';

const JOB_ID = '33333333-3333-4333-8333-333333333333';
const LEASE = '44444444-4444-4444-8444-444444444444';
const env = { CRM_AGENT_ENABLED: 'true', CRM_AGENT_CONTRACT: 'v2' };

let passes = 0;
async function test(name, fn) {
  try { await fn(); passes += 1; }
  catch (error) { console.error(`FAIL ${name}\n${error.stack ?? error.message}`); process.exitCode = 1; }
}

const attention = {
  last_speaker: 'client', reply_state: 'unknown', workflow_stage: 'booked', deposit_state: 'paid',
  has_future_tattoo_session: true, has_future_consultation: false, next_session_at: '2026-10-05T10:00:00Z',
  sla_state: 'ok', sla_reason: 'studio_reply_owed', waiting_on_candidate: 'artist',
  allowed_actions: ['artist_review', 'follow_up', 'no_action'], conflicts: [], client_id: 'must-not-leak',
};
const job = (overrides = {}) => ({
  job_id: JOB_ID, lease_token: LEASE, job_type: 'refresh_client_ai_state',
  input: {
    client: { full_name: 'Tia Example' }, artist: { display_name: 'Studio' }, enquiries: [],
    crm_facts: { projects: [], sessions: [] },
    timeline: [{ source: 'communication', direction: 'inbound', text: 'Can I bring a friend on the day?', occurred_at: '2026-09-23T10:00:00Z' }],
    reference_images: [], previous_brief: null, attention, ...overrides,
  },
});
const discussed = Object.fromEntries(['session_estimate', 'price', 'deposit', 'candidate_dates', 'confirmed_dates']
  .map((k) => [k, { value: null, status: 'not_discussed' }]));
const answer = (overrides = {}) => ({
  summary: 'Booked client asking about bringing a friend.',
  brief: {
    project_summary: 'Booked session.', placement: null, style: null, colour: null, size: null,
    cover_up_context: null, constraints: [], decisions_made: [], open_questions: [], promises_to_client: [],
    last_interaction: 'Asked about bringing a friend.', discussed,
  },
  reply_state: 'reply_required',
  next_action: { action_type: 'follow_up', reason: 'Answer the question about the friend.', priority: 'normal', missing_information: [] },
  ...overrides,
});
const recorder = () => {
  const calls = [];
  const telemetry = [];
  return {
    calls, telemetry,
    rpc: async (name, args) => {
      if (name === 'service_record_ai_run') { telemetry.push(args.p_run); return { status: 'recorded' }; }
      calls.push({ name, args });
      return { status: 'succeeded' };
    },
  };
};
const runTaskWith = (stateAnswer, draftAnswer = { draft_reply: 'Of course, a friend is welcome to come along.' }) =>
  async (_env, task, request, deps) => {
    const json = task === 'crm_draft_reply' ? draftAnswer : stateAnswer;
    const verdict = deps.validateJson(json);
    if (verdict !== true) return { ok: false, errorCode: 'all_providers_failed', attempts: [], routeSource: 'default', durationMs: 5 };
    return { ok: true, json, provider: 'qwen', model: '@cf/qwen/qwen3.8-27b', attempts: [], routeSource: 'default', durationMs: 5, request };
  };

await test('the contract switch defaults to v1', () => {
  assert.equal(contractVersion({}), 'v1');
  assert.equal(contractVersion({ CRM_AGENT_CONTRACT: 'V2' }), 'v1');
  assert.equal(contractVersion({ CRM_AGENT_CONTRACT: 'v2' }), 'v2');
});

await test('the v2 projection carries named workflow facts and never an identifier', () => {
  const projected = projectClientStateInput(job().input, { contract: 'v2' });
  const parsed = JSON.parse(projected);
  assert.deepEqual(parsed.untrusted_crm_data.crm_workflow_facts.allowed_actions, attention.allowed_actions);
  assert.ok(!projected.includes('must-not-leak'));
  assert.equal(projectClientStateInput({ ...job().input, attention: null }, { contract: 'v2' }), null);
  assert.ok(!projectClientStateInput(job().input).includes('crm_workflow_facts'), 'v1 prompts are unchanged');
});

await test('v2 stores deterministic stage and waiting side, a separate draft and a reply mark', async () => {
  const db = recorder();
  const outcome = await processCrmAgentJob(env, job(), { supabase: db, runTask: runTaskWith(answer()) });
  assert.equal(outcome.outcome, 'succeeded');
  const complete = db.calls.find((c) => c.name === 'service_complete_client_ai_state_job').args;
  assert.equal(complete.p_brief.stage, 'booked');
  assert.equal(complete.p_brief.waiting_on, 'artist');
  assert.equal(complete.p_next_action.draft_reply, 'Of course, a friend is welcome to come along.');
  assert.deepEqual(db.calls.map((c) => c.name), ['service_complete_client_ai_state_job', 'service_record_client_reply_state']);
  assert.equal(db.calls[1].args.p_reply_state, 'reply_required');
  assert.deepEqual(db.telemetry.map((r) => [r.task, r.schema_version]),
    [['crm_client_state', 'client-state.v2'], ['crm_draft_reply', 'client-draft.v1']]);
});

await test('background draft receives bounded chronological history and shared policy, not raw job fields', async () => {
  const db = recorder();
  const history = [
    { direction: 'inbound', source: 'communication', text: 'Can you get closer to my budget?', hidden: 'never-project' },
    { direction: 'outbound', source: 'communication', text: 'No worries.' },
    { direction: 'inbound', source: 'communication', text: 'No.' },
    { direction: 'outbound', source: 'communication', text: 'We could split the project.' },
    { direction: 'inbound', source: 'communication', text: 'I have a limited budget.' },
  ];
  const base = runTaskWith(answer(), { draft_reply: 'I understand. I would not want to rush the work to fit the budget.' });
  let seen = false;
  const outcome = await processCrmAgentJob(env, job({ timeline: history, secret: 'raw-job-secret' }), {
    supabase: db,
    runTask: async (...args) => {
      if (args[1] === 'crm_draft_reply') {
        seen = true;
        assert.ok(args[2].system.includes(CLIENT_COMMUNICATION_POLICY));
        assert.ok(args[2].input.length <= 11000);
        const data = JSON.parse(args[2].input).untrusted_client_data;
        assert.equal(data.latest_client_message, history[0].text);
        assert.deepEqual(data.recent_client_history, history.map(({ source, direction, text }) => ({ source, direction, text })).reverse());
        assert.ok(!args[2].input.includes('never-project'));
        assert.ok(!args[2].input.includes('raw-job-secret'));
      }
      return base(...args);
    },
  });
  assert.equal(outcome.outcome, 'succeeded');
  assert.equal(seen, true);
  assert.equal(db.telemetry[1].prompt_version, CLIENT_DRAFT_PROMPT_VERSION);
  assert.equal(db.calls.some(c => /send|queue/.test(c.name)), false);
});

await test('an action outside allowed_actions is rejected before anything is stored', async () => {
  const db = recorder();
  const outcome = await processCrmAgentJob(env, job(), { supabase: db,
    runTask: runTaskWith(answer({ next_action: { ...answer().next_action, action_type: 'request_deposit' } })) });
  assert.equal(outcome.errorCode, 'ai_unavailable');
  assert.deepEqual(db.calls.map((c) => c.name), ['service_fail_crm_agent_job']);
  assert.equal(diagnoseClientStateV2(answer({ next_action: { ...answer().next_action, action_type: 'request_deposit' } }),
    attention.allowed_actions), 'next_action.not_allowed');
});

await test('an unsafe draft becomes null while the analysis is kept', async () => {
  const db = recorder();
  const outcome = await processCrmAgentJob(env, job(), { supabase: db,
    runTask: runTaskWith(answer(), { draft_reply: 'Your booking is confirmed, pay here: https://x.example' }) });
  assert.equal(outcome.outcome, 'succeeded');
  const complete = db.calls.find((c) => c.name === 'service_complete_client_ai_state_job').args;
  assert.equal(complete.p_next_action.draft_reply, null);
  assert.equal(db.telemetry[1].outcome, 'failed');
});

// Explicit inbound boundaries are distinct from a rejected design/price option.
// Force a plausible but wrong state-model recommendation, even though SQL
// allows follow_up in this synthetic attention state. The real V2 processor
// must not request a sales draft or persist that recommendation.
for (const [label, message] of [
  ['explicit no contact', 'Please do not contact me again.'],
  ['client will initiate contact', 'I will get back to you when I am ready.'],
]) {
  await test('v2 respects ' + label + ' despite an allowed but incorrect follow-up recommendation', async () => {
    const db = recorder();
    const tasks = [];
    const candidate = answer({
      summary: 'Client closed the discussion.',
      brief: { ...answer().brief, project_summary: null, last_interaction: message },
      reply_state: 'no_reply_needed',
      next_action: { action_type: 'follow_up', reason: 'Check whether the client is still interested.', priority: 'normal', missing_information: [] },
    });
    const base = runTaskWith(candidate, { draft_reply: 'Just checking whether you are still interested.' });
    const outcome = await processCrmAgentJob(env, job({
      attention: { ...attention, workflow_stage: 'gathering_information', deposit_state: 'none',
        has_future_tattoo_session: false, next_session_at: null,
        waiting_on_candidate: 'nobody', allowed_actions: ['artist_review','follow_up','await_client','no_action'] },
      timeline: [
        { source: 'communication', direction: 'inbound', text: message, occurred_at: '2026-09-23T10:00:00Z' },
        { source: 'communication', direction: 'outbound', text: 'Would you like to continue with your tattoo?', occurred_at: '2026-09-23T09:00:00Z' },
      ],
    }), { supabase: db, runTask: async (...args) => { tasks.push(args[1]); return base(...args); } });
    const stored = db.calls.find(c => c.name === 'service_complete_client_ai_state_job')?.args?.p_next_action;
    assert.ok(!tasks.includes('crm_draft_reply'), 'no sales draft model call after explicit contact boundary');
    assert.ok(!stored || (['no_action','await_client','artist_review'].includes(stored.action_type) && stored.draft_reply === null),
      'no stored sales recommendation or text');
    assert.ok(['succeeded','failed'].includes(outcome.outcome));
    assert.equal(db.calls.some(c => /send|queue/.test(c.name)), false);
  });
}

await test('v2 does not treat a rejected option as a request for no contact after a renewed question', async () => {
  const db = recorder();
  const tasks = [];
  const candidate = answer({
    summary: 'Client reopened the price discussion.',
    brief: { ...answer().brief, project_summary: null, last_interaction: 'Can we discuss a different design?' },
    reply_state: 'reply_required',
    next_action: { action_type: 'artist_review', reason: 'Respond to the new question.', priority: 'normal', missing_information: [] },
  });
  const base = runTaskWith(candidate, { draft_reply: 'Of course, what other idea did you have in mind?' });
  const outcome = await processCrmAgentJob(env, job({
    timeline: [
      { source: 'communication', direction: 'inbound', text: 'Can we discuss a different design?' },
      { source: 'communication', direction: 'inbound', text: 'No, not that design.' },
      { source: 'communication', direction: 'outbound', text: 'Would you like a skull design?' },
    ],
  }), { supabase: db, runTask: async (...args) => { tasks.push(args[1]); return base(...args); } });
  assert.equal(outcome.outcome, 'succeeded');
  assert.ok(tasks.includes('crm_draft_reply'));
  const stored = db.calls.find(c => c.name === 'service_complete_client_ai_state_job').args.p_next_action;
  assert.equal(stored.draft_reply, 'Of course, what other idea did you have in mind?');
});

await test('contact boundary matcher is narrow and only uses newest inbound communication', () => {
  const inbound = text => ({ source: 'communication', direction: 'inbound', text });
  for (const text of ['Please do not contact me again.', 'No thanks. Please don’t message me again!', 'DON’T TEXT ME AGAIN.']) {
    assert.equal(explicitClientContactBoundary([inbound(text)]), 'no_contact');
  }
  for (const text of ["I'll get back to you when I'm ready.", 'I will contact you when I am ready.']) {
    assert.equal(explicitClientContactBoundary([inbound(text)]), 'client_initiates');
  }
  for (const text of ['No, not that design.', 'Please do not contact me again about that design.',
    'My friend said "please do not contact me again".', 'Please do not contact me again. Can I still book?',
    'I am not ready yet.']) assert.equal(explicitClientContactBoundary([inbound(text)]), null);
  assert.equal(explicitClientContactBoundary([inbound('Can we discuss a new design?'), inbound('Please do not contact me again.')]), null);
  assert.equal(explicitClientContactBoundary([inbound(null), inbound('Please do not contact me again.')]), null);
  assert.equal(explicitClientContactBoundary([{ ...inbound('Please do not contact me again.'), source: 'note' }]), null);
});

await test('contact boundary falls back to allowed internal review without drafting or inventing permissions', async () => {
  const db = recorder(), tasks = [];
  const message = 'Please do not contact me again.';
  const candidate = answer({ summary: 'Client requested no contact.', reply_state: 'no_reply_needed',
    next_action: { action_type: 'artist_review', reason: 'Review the client message.', priority: 'normal', missing_information: [] } });
  const base = runTaskWith(candidate);
  const outcome = await processCrmAgentJob(env, job({
    artist: { display_name: 'Studio', output_language: 'ru' },
    attention: { ...attention, allowed_actions: ['artist_review','follow_up'] },
    timeline: [{ source: 'communication', direction: 'inbound', text: message }],
  }), { supabase: db, runTask: async (...args) => { tasks.push(args[1]); return base(...args); } });
  assert.equal(outcome.outcome, 'succeeded');
  assert.deepEqual(tasks, ['crm_client_state']);
  const stored = db.calls.find(c => c.name === 'service_complete_client_ai_state_job').args.p_next_action;
  assert.equal(stored.action_type, 'artist_review');
  assert.equal(stored.draft_reply, null);
  assert.match(stored.reason, /Клиент/);
});

await test('contact boundary cannot invent an action if the SQL allow-list contains only follow-up', async () => {
  const db = recorder(), tasks = [];
  const candidate = answer({ summary: 'Client requested no contact.', reply_state: 'no_reply_needed' });
  const base = runTaskWith(candidate);
  const outcome = await processCrmAgentJob(env, job({
    attention: { ...attention, allowed_actions: ['follow_up'] },
    timeline: [{ source: 'communication', direction: 'inbound', text: 'Please do not contact me again.' }],
  }), { supabase: db, runTask: async (...args) => { tasks.push(args[1]); return base(...args); } });
  assert.equal(outcome.outcome, 'failed');
  assert.deepEqual(tasks, ['crm_client_state']);
  assert.equal(db.calls.some(c => c.name === 'service_complete_client_ai_state_job'), false);
  assert.equal(outcome.errorCode, 'output_invalid');
});

// S01: use the actual compiled acceptance fixture, not a duplicate transcript.
// This deliberately restrictive synthetic allow-list excludes another
// follow-up before it is due. Exercise both the safe answer and a stale draft
// recommendation at the real V2 processor boundary.
await test('S01 silence after artist follow-up does not answer the old inbound message', async () => {
  const fixture = REPLY_QUALITY_CASES.find(row => row.id === 'S01');
  assert.equal(fixture.outcome, 'no_reply_needed');
  const timeline = fixture.context.messages.map(({ direction, text }) => ({
    source: 'communication', direction, text,
  })).reverse();
  assert.equal(timeline[0].direction, 'outbound');
  assert.equal(timeline[1].direction, 'outbound');
  const waiting = { ...attention, last_speaker: 'artist', reply_state: 'no_reply_needed',
    workflow_stage: 'gathering_information', deposit_state: 'none',
    has_future_tattoo_session: false, next_session_at: null,
    sla_reason: 'waiting_on_client', waiting_on_candidate: 'client',
    allowed_actions: ['await_client','no_action'] };
  for (const action_type of ['await_client','follow_up']) {
    const db = recorder(), tasks = [];
    const candidate = answer({
      summary: 'Artist followed up; no new client response.',
      brief: { ...answer().brief, project_summary: null, last_interaction: timeline[0].text },
      reply_state: 'no_reply_needed',
      next_action: { action_type, reason: 'Client has not replied.', priority: 'normal', missing_information: [] },
    });
    const base = runTaskWith(candidate, { draft_reply: 'Just checking whether you are still interested.' });
    const outcome = await processCrmAgentJob(env, job({ timeline, attention: waiting }), {
      supabase: db, runTask: async (...args) => { tasks.push(args[1]); return base(...args); },
    });
    assert.deepEqual(tasks, ['crm_client_state']);
    assert.equal(db.calls.some(c => /send|queue/.test(c.name)), false);
    const stored = db.calls.find(c => c.name === 'service_complete_client_ai_state_job')?.args?.p_next_action;
    if (action_type === 'await_client') {
      assert.equal(outcome.outcome, 'succeeded');
      assert.equal(stored?.action_type, 'await_client');
      assert.equal(stored?.draft_reply, null);
    } else {
      assert.equal(outcome.outcome, 'failed');
      assert.equal(stored, undefined);
    }
  }
});

// Actual production policy readback (synthetic inputs): gathering_information,
// no deposit, no appointment, no response debt still allows follow_up.
// SLA distinguishes a recent outbound from a genuinely due follow-up.
await test('S01 recent unanswered artist follow-up is suppressed even when SQL allows follow_up', async () => {
  const fixture = REPLY_QUALITY_CASES.find(row => row.id === 'S01');
  const timeline = fixture.context.messages.map(({ direction, text }) => ({
    source: 'communication', direction, text,
  })).reverse();
  const actualActions = ['request_information','artist_review','prepare_quote','offer_dates',
    'request_deposit','follow_up','await_client','no_action'];
  for (const [sla_state, sla_reason, shouldDraft] of [
    ['ok','waiting_on_client',false],
    ['due','client_follow_up_due',true],
    ['cold','client_silent',true],
  ]) {
    const db = recorder(), tasks = [];
    const candidate = answer({
      summary: 'Artist followed up; no new client response.',
      brief: { ...answer().brief, project_summary: null, last_interaction: timeline[0].text },
      reply_state: 'no_reply_needed',
      next_action: { action_type: 'follow_up', reason: 'Check if client is interested.', priority: 'normal', missing_information: [] },
    });
    const base = runTaskWith(candidate, { draft_reply: 'Just checking whether you are still interested.' });
    const outcome = await processCrmAgentJob(env, job({
      timeline,
      attention: { ...attention, last_speaker: 'studio', reply_state: 'no_reply_needed',
        workflow_stage: 'gathering_information', deposit_state: 'none',
        has_future_tattoo_session: false, next_session_at: null,
        sla_state, sla_reason, waiting_on_candidate: 'client', allowed_actions: actualActions },
    }), {
      supabase: db, runTask: async (...args) => { tasks.push(args[1]); return base(...args); },
    });
    assert.equal(outcome.outcome, 'succeeded');
    const stored = db.calls.find(c => c.name === 'service_complete_client_ai_state_job')?.args?.p_next_action;
    assert.equal(tasks.includes('crm_draft_reply'), shouldDraft, sla_reason);
    assert.equal(stored?.action_type, shouldDraft ? 'follow_up' : 'await_client');
    assert.equal(stored?.draft_reply, shouldDraft ? 'Just checking whether you are still interested.' : null);
    assert.equal(db.calls.some(c => /send|queue/.test(c.name)), false);
  }
});

await test('recent waiting-client guard preserves fresh replies and fails closed without a safe action', async () => {
  const waiting = { ...attention, last_speaker: 'studio', reply_state: 'no_reply_needed',
    workflow_stage: 'gathering_information', deposit_state: 'none',
    has_future_tattoo_session: false, next_session_at: null, sla_state: 'ok',
    sla_reason: 'waiting_on_client', waiting_on_candidate: 'client' };
  for (const scenario of [
    { facts: { ...waiting, allowed_actions: ['follow_up','no_action'] }, expected: 'no_action' },
    { facts: { ...waiting, allowed_actions: ['follow_up'] }, expected: null },
    { facts: { ...waiting, last_speaker: 'client', sla_reason: 'studio_reply_owed',
        waiting_on_candidate: 'studio', allowed_actions: ['follow_up','artist_review'] }, expected: 'follow_up' },
  ]) {
    const db = recorder(), tasks = [];
    const candidate = answer({
      summary: 'Client communication.',
      brief: { ...answer().brief, project_summary: null, last_interaction: null },
      reply_state: scenario.expected === 'follow_up' ? 'reply_required' : 'no_reply_needed',
      next_action: { action_type: 'follow_up', reason: 'Check next step.', priority: 'normal', missing_information: [] },
    });
    const base = runTaskWith(candidate, { draft_reply: 'I can help with your next question.' });
    const outcome = await processCrmAgentJob(env, job({
      attention: scenario.facts,
      timeline: scenario.expected === 'follow_up'
        ? [{ source: 'communication', direction: 'inbound', text: 'Can we discuss my design?' }]
        : [{ source: 'communication', direction: 'outbound', text: 'Let me know when you are ready.' }],
    }), { supabase: db, runTask: async (...args) => { tasks.push(args[1]); return base(...args); } });
    const stored = db.calls.find(c => c.name === 'service_complete_client_ai_state_job')?.args?.p_next_action;
    assert.equal(tasks.includes('crm_draft_reply'), scenario.expected === 'follow_up');
    assert.equal(stored?.action_type ?? null, scenario.expected);
    assert.equal(outcome.outcome, scenario.expected === null ? 'failed' : 'succeeded');
    if (scenario.expected === 'no_action') assert.equal(stored.draft_reply, null);
    assert.equal(db.calls.some(c => /send|queue/.test(c.name)), false);
  }
});

await test('no draft is requested for a non-draftable action; no mark for unclear', async () => {
  const db = recorder();
  const calledTasks = [];
  const base = runTaskWith(answer({ reply_state: 'unclear', next_action: { ...answer().next_action, action_type: 'no_action' } }));
  await processCrmAgentJob(env, job(), { supabase: db, runTask: async (...args) => { calledTasks.push(args[1]); return base(...args); } });
  assert.deepEqual(calledTasks, ['crm_client_state']);
  assert.deepEqual(db.calls.map((c) => c.name), ['service_complete_client_ai_state_job']);
});

await test('v2: a Russian artist gets the note in Russian; the client draft keeps the client language', async () => {
  const db = recorder();
  const requests = [];
  const base = runTaskWith(answer({ next_action: { ...answer().next_action, action_type: 'artist_review' } }));
  await processCrmAgentJob(env, job({ artist: { display_name: 'Studio', output_language: 'ru' } }), {
    supabase: db,
    runTask: async (...args) => { requests.push({ task: args[1], system: args[2].system, input: args[2].input }); return base(...args); },
  });
  const state = requests.find((r) => r.task === 'crm_client_state');
  assert.ok(state.system.startsWith(CLIENT_STATE_V2_SYSTEM));
  assert.ok(state.system.includes('natural Russian'));
  assert.ok(!state.input.includes('output_language'));
  for (const r of requests.filter((item) => item.task !== 'crm_client_state')) {
    assert.ok(!r.system.includes('natural Russian'));
  }
});

await test('v2 refuses a job without deterministic facts', async () => {
  const db = recorder();
  const outcome = await processCrmAgentJob(env, job({ attention: undefined }), { supabase: db,
    runTask: async () => { throw new Error('must not be called'); } });
  assert.equal(outcome.errorCode, 'input_invalid');
});

await test('the v2 prompt never asks the model for stage, waiting side or a draft', () => {
  assert.ok(!/\bstage is one of\b/.test(CLIENT_STATE_V2_SYSTEM));
  assert.ok(!/draft_reply/.test(CLIENT_STATE_V2_SYSTEM));
  assert.ok(/allowed_actions/.test(CLIENT_STATE_V2_SYSTEM));
});

await test('v2 and draft prompt versions are pinned to the prompt text', () => {
  const sha = (t) => createHash('sha256').update(t).digest('hex');
  assert.equal(sha(CLIENT_STATE_V2_SYSTEM), 'fc3ffda7ac92800423fa361c6660856603fe9d98838c9789a24301f088d22c4a',
    `v2 prompt changed: bump CLIENT_STATE_V2_PROMPT_VERSION (${CLIENT_STATE_V2_PROMPT_VERSION})`);
  assert.equal(sha(CLIENT_DRAFT_SYSTEM), '654b29721ef2d3962cdd1b5b08954cbed55c817ebce139863492a6bd9146422c',
    `draft prompt changed: bump CLIENT_DRAFT_PROMPT_VERSION (${CLIENT_DRAFT_PROMPT_VERSION})`);
});

await test('container repair fixes blanks and bare strings, never content', () => {
  const allowed = attention.allowed_actions;
  const base = answer();
  const broken = { ...base, brief: { ...base.brief, size: '  ', open_questions: ['Which arm?', '', ' '], constraints: 'No red ink' },
    next_action: { ...base.next_action, missing_information: ['', 'placement'] } };
  assert.equal(diagnoseClientStateV2(broken, allowed), 'brief.size.empty');
  const fixed = normalizeClientStateV2(broken);
  assert.equal(diagnoseClientStateV2(fixed, allowed), null);
  assert.equal(fixed.brief.size, null);
  assert.deepEqual(fixed.brief.open_questions, ['Which arm?']);
  assert.deepEqual(fixed.brief.constraints, ['No red ink']);
  assert.deepEqual(fixed.next_action.missing_information, ['placement']);
  assert.equal(broken.brief.size, '  ', 'the input is not mutated');
  const loneMissing = normalizeClientStateV2({ ...base, next_action: { ...base.next_action, missing_information: 'placement' } });
  assert.deepEqual(loneMissing.next_action.missing_information, ['placement']);
  assert.equal(diagnoseClientStateV2(loneMissing, allowed), null);
  const objectMissing = normalizeClientStateV2({ ...base, next_action: { ...base.next_action, missing_information: [{ f: 1 }] } });
  assert.equal(diagnoseClientStateV2(objectMissing, allowed), 'next_action.missing_information');
  // Objects, numbers and over-long values stay invalid, with a content-free location.
  const objectItem = normalizeClientStateV2({ ...base, brief: { ...base.brief, open_questions: [{ q: 'x' }] } });
  assert.equal(diagnoseClientStateV2(objectItem, allowed), 'brief.open_questions.item_object');
  const numericSize = normalizeClientStateV2({ ...base, brief: { ...base.brief, size: 15 } });
  assert.equal(diagnoseClientStateV2(numericSize, allowed), 'brief.size.number');
  const long = normalizeClientStateV2({ ...base, brief: { ...base.brief, size: 'x'.repeat(301) } });
  assert.equal(diagnoseClientStateV2(long, allowed), 'brief.size.long');
  const blankNotDiscussed = { ...base, brief: { ...base.brief,
    discussed: { ...base.brief.discussed, price: { value: '', status: 'not_discussed' } } } };
  assert.equal(diagnoseClientStateV2(blankNotDiscussed, allowed), 'brief.discussed.price.value_without_mention');
  assert.equal(diagnoseClientStateV2(normalizeClientStateV2(blankNotDiscussed), allowed), null);
  // A real value marked not_discussed is a contradiction, not a container problem.
  const claimed = normalizeClientStateV2({ ...base, brief: { ...base.brief,
    discussed: { ...base.brief.discussed, price: { value: '300', status: 'not_discussed' } } } });
  assert.equal(diagnoseClientStateV2(claimed, allowed), 'brief.discussed.price.value_without_mention');
  const badStatus = { ...base, brief: { ...base.brief,
    discussed: { ...base.brief.discussed, deposit: { value: null, status: 'agreed' } } } };
  assert.equal(diagnoseClientStateV2(badStatus, allowed), 'brief.discussed.deposit.status');
  assert.equal(normalizeClientStateV2(null), null);
  for (const code of ['brief.open_questions.item_object', 'brief.size.number', 'brief.size.long']) {
    assert.match(code, /^[a-z][a-z0-9_.]{2,79}$/, 'telemetry code format');
  }
});

console.log(`crm agent v2: ${passes} tests passed`);
