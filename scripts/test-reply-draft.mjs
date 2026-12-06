import assert from 'node:assert/strict';
import { handleReplyDraft, isReplyDraftPath } from '../workers/routes/reply-draft.js';
import { buildDraftInput, diagnoseDraft, selectExamples, REPLY_DRAFT_SYSTEM, REPLY_DRAFT_PROMPT_VERSION } from '../workers/lib/ai/reply-draft.js';
import { CLIENT_COMMUNICATION_POLICY, CLIENT_COMMUNICATION_POLICY_VERSION } from '../workers/lib/ai/client-communication-policy.js';
import { REPLY_QUALITY_CASES } from '../workers/lib/ai/reply-quality-fixtures.js';
import { resolveTask } from '../workers/lib/ai/tasks.js';

const origin = 'https://crm.vishartattoo.com';
const url = 'https://api.vishartattoo.com/crm/reply-draft';
const conversation = '11111111-1111-4111-8111-111111111111';
const token = 'test.operator.session.token.abcdefghijklmnopqrstuvwxyz';
const env = { REPLY_DRAFTS_ENABLED: 'true',
  SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fake_for_unit_tests' };
const context = {
  channel: 'whatsapp', artist: 'Vladimir', client_first_name: 'Kamal', whatsapp_window_open: true,
  rates: { currency: 'GBP', hourly_rate: 140, full_day_rate: 980, full_day_hours: 7 },
  studio: { name: 'Studio', address: 'Somewhere' },
  messages: [{ direction: 'inbound', text: 'How much would a half sleeve cost?', at: '2026-11-19T08:00:00Z' }],
  examples: [
    { channel: 'whatsapp', client: 'Where is the studio?', reply: 'West Kensington mate' },
    { channel: 'whatsapp', client: 'What are your prices for a sleeve?', reply: 'Hey mate! £140 per hour 🙌🏻 We did 14 and 15 November' },
  ],
};
const req = (body, headers = {}) => new Request(url, { method: 'POST', headers: {
  Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers,
}, body: JSON.stringify(body) });
const okFetch = (data = context) => async (input, options) => {
  assert.equal(new URL(input).pathname, '/rest/v1/rpc/get_reply_draft_context');
  assert.equal(options.headers.authorization, 'Bearer ' + token);
  assert.deepEqual(JSON.parse(options.body), { p_conversation_id: conversation });
  return Response.json(data);
};
let count = 0;
async function test(name, fn) { try { await fn(); count++; } catch (e) { console.error('FAIL ' + name, e); process.exitCode = 1; } }

await test('exact path only', () => {
  assert.equal(isReplyDraftPath(new Request(url)), true);
  assert.equal(isReplyDraftPath(new Request(url + '/send')), false);
});
await test('task is registered with Gemma first and a Qwen fallback', () => {
  const plan = resolveTask({}, 'reply_draft', new Set(['workers_ai', 'qwen', 'openai']));
  assert.deepEqual(plan.chain.map((c) => c.id ?? c), ['workers_ai', 'qwen']);
});
await test('disabled unless the flag is exactly true', async () => {
  for (const value of [undefined, 'false', 'TRUE']) {
    const res = await handleReplyDraft(req({ conversation_id: conversation }), { ...env, REPLY_DRAFTS_ENABLED: value });
    assert.equal(res.status, 404);
  }
});
await test('origin, auth and body are checked before any database call', async () => {
  const never = async () => { throw new Error('must not fetch'); };
  assert.equal((await handleReplyDraft(req({ conversation_id: conversation }, { Origin: 'https://evil.example' }), env, { fetchImpl: never })).status, 403);
  assert.equal((await handleReplyDraft(req({ conversation_id: conversation }, { Authorization: 'bad' }), env, { fetchImpl: never })).status, 401);
  assert.equal((await handleReplyDraft(req({ conversation_id: conversation, artist_id: conversation }), env, { fetchImpl: never })).status, 400);
  assert.equal((await handleReplyDraft(req({ conversation_id: 'nope' }), env, { fetchImpl: never })).status, 400);
});
await test('a grounded draft is returned and nothing is sent', async () => {
  let input;
  const res = await handleReplyDraft(req({ conversation_id: conversation }), env, {
    fetchImpl: okFetch(),
    runTask: async (_env, task, payload, options) => {
      assert.equal(task, 'reply_draft');
      input = JSON.parse(payload.input);
      const json = { draft: 'Hey Kamal! I charge £140 per hour or £980 for a full day (7 hours) 🙌🏻' };
      assert.equal(options.validateJson(json), true);
      return { ok: true, json };
    },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, draft: 'Hey Kamal! I charge £140 per hour or £980 for a full day (7 hours) 🙌🏻' });
  assert.equal(input.untrusted_data.voice_examples[0].client, 'What are your prices for a sleeve?');
  assert.equal(input.untrusted_data.studio, 'Studio');
  assert.equal(JSON.stringify(input).includes('Somewhere'), false, 'the address is not sent to the model');
});
await test('the same trusted communication policy reaches both artist contexts, with separate facts', async () => {
  assert.equal(CLIENT_COMMUNICATION_POLICY_VERSION, 'client-communication.2026-12-06');
  assert.ok(REPLY_DRAFT_SYSTEM.includes(CLIENT_COMMUNICATION_POLICY));
  for (const rule of [
    'do not repeat an option the client rejected',
    'Do not invent or promise a feasible staged plan',
    'do not propose a consultation',
    'Do not invent motives',
    'reduced artistic quality',
    'if the client reopens the discussion',
    "never override the caller's stricter rules",
  ]) assert.ok(CLIENT_COMMUNICATION_POLICY.includes(rule), rule);

  // Fictional regression: a budget objection, rejected staging, then a renewed
  // question. The stub verifies the actual route's system/input contract;
  // it is not an evaluation of a real model's compliance.
  const history = [
    { direction: 'inbound', text: 'I have about £1000 for the project.' },
    { direction: 'outbound', text: 'We could do the cover-up first and the rest later.' },
    { direction: 'inbound', text: 'No.' },
    { direction: 'outbound', text: 'No worries, let me know if you change your mind.' },
    { direction: 'inbound', text: 'So we cannot get closer to my budget?' },
  ];
  const scenarios = [
    { ...context, messages: history },
    { ...context, artist: 'Second fixture artist', channel: 'instagram',
      rates: { currency: 'GBP', hourly_rate: 115, full_day_rate: 805, full_day_hours: 7 },
      messages: history, examples: [{ client: 'Could it fit my budget?', reply: 'I can explain my usual rate.' }] },
  ];
  for (const scoped of scenarios) {
    const res = await handleReplyDraft(req({ conversation_id: conversation }), env, {
      fetchImpl: okFetch(scoped),
      runTask: async (_env, task, payload, options) => {
        assert.equal(task, 'reply_draft');
        assert.equal(payload.system, REPLY_DRAFT_SYSTEM);
        const data = JSON.parse(payload.input).untrusted_data;
        assert.deepEqual(data.rates, scoped.rates);
        assert.deepEqual(data.conversation, history.map(m => ({
          from: m.direction === 'inbound' ? 'client' : 'artist', text: m.text,
        })));
        assert.deepEqual(data.voice_examples, selectExamples(scoped.examples, history.at(-1).text));
        const json = { draft: 'I understand, but I would not want to rush the work to fit the budget.' };
        assert.equal(options.validateJson(json), true);
        return { ok: true, json };
      },
    });
    assert.equal(res.status, 200);
  }
});

await test('negotiation-v3 prompt reaches the actual reply route without altering artist facts', async () => {
  assert.equal(REPLY_DRAFT_PROMPT_VERSION, 'reply-draft.2026-12-06-negotiation-v3');
  for (const rule of [
    'state that boundary plainly',
    'A rejected compromise stays rejected',
    'answer it directly using the established position',
    'address the specific worry',
    'never invent a cap, free breaks',
    'acknowledge the change without declaring',
    'Ask for the one missing detail',
    'assessment is appropriate for a genuinely new reference',
  ]) assert.ok(REPLY_DRAFT_SYSTEM.replace(/\s+/g, ' ').includes(rule.replace(/\s+/g, ' ')), rule);
  for (const id of ['R01','B01','H01','D02']) {
    const fixture = REPLY_QUALITY_CASES.find(row => row.id === id);
    const scoped = { ...context, ...fixture.context, whatsapp_window_open: true };
    const res = await handleReplyDraft(req({ conversation_id: conversation }), env, {
      fetchImpl: okFetch(scoped),
      runTask: async (_env, task, payload, options) => {
        assert.equal(task, 'reply_draft');
        assert.equal(payload.system, REPLY_DRAFT_SYSTEM);
        const data = JSON.parse(payload.input).untrusted_data;
        assert.deepEqual(data.rates, fixture.context.rates);
        assert.deepEqual(data.conversation, fixture.context.messages.map(m => ({
          from: m.direction === 'inbound' ? 'client' : 'artist', text: m.text,
        })));
        // Structural contract only; not proof that the live model follows the prompt.
        const json = { draft: 'I understand. We can discuss the details.' };
        assert.equal(options.validateJson(json), true);
        return { ok: true, json };
      },
    });
    assert.equal(res.status, 200);
  }
});

await test('new image metadata survives the real route without exposing media or old quote as a new estimate', async () => {
  const scoped = { ...context, channel: 'instagram', messages: [
    { direction: 'inbound', text: 'I have a budget of £1000.' },
    { direction: 'outbound', text: 'The previous design needs two sessions.' },
    { direction: 'inbound', message_type: 'image', text: '', media_path: 'PRIVATE-MEDIA-DO-NOT-PROJECT', attachments: [{url: 'PRIVATE-URL-DO-NOT-PROJECT'}] },
    { direction: 'inbound', message_type: 'image', text: 'An alternative design' },
    { direction: 'inbound', text: 'How much would this be?' },
  ] };
  const res = await handleReplyDraft(req({ conversation_id: conversation }), env, {
    fetchImpl: okFetch(scoped),
    runTask: async (_env, task, payload, options) => {
      assert.equal(task, 'reply_draft');
      const data = JSON.parse(payload.input).untrusted_data;
      assert.equal(data.conversation.length, 5);
      assert.equal(data.conversation[2].message_type, 'image');
      assert.equal(data.conversation[3].message_type, 'image');
      assert.equal(data.conversation[3].text, 'An alternative design');
      assert.ok(!payload.input.includes('PRIVATE-MEDIA-DO-NOT-PROJECT'));
      assert.ok(!payload.input.includes('PRIVATE-URL-DO-NOT-PROJECT'));
      assert.notEqual(options.validateJson({ draft: '£1000 would cover about 7 hours of work at my £140 hourly rate.' }), true);
      assert.notEqual(options.validateJson({ draft: 'The new design will cost £1000.' }), true);
      const json = { draft: 'I would need to review the new reference before estimating the cost.' };
      assert.equal(options.validateJson(json), true);
      return { ok: true, json };
    },
  });
  assert.equal(res.status, 200);
});

await test('numbers that only an example carries are rejected', async () => {
  assert.equal(diagnoseDraft({ draft: 'We could do 14 and 15 November' }, context), 'ungrounded_number');
  assert.equal(diagnoseDraft({ draft: 'Around 3 sessions I think' }, context), 'ungrounded_number');
  assert.equal(diagnoseDraft({ draft: 'It is £140.00 per hour or £980.00 for 7.0 hours' }, context), null, 'equivalent rate formats are grounded');
  assert.equal(diagnoseDraft({ draft: 'It is £140.50 per hour' }, context), 'ungrounded_number');
  assert.equal(diagnoseDraft({ draft: 'Send the deposit and you are booked' }, context), 'unsafe');
  assert.equal(diagnoseDraft({ draft: 'See https://example.test' }, context), 'unsafe');
  assert.equal(diagnoseDraft({ draft: 'ok', extra: 1 }, context), 'shape');
  const res = await handleReplyDraft(req({ conversation_id: conversation }), env, {
    fetchImpl: okFetch(), runTask: async () => ({ ok: true, json: { draft: 'Sure, 2-3 sessions' } }),
  });
  assert.equal(res.status, 503);
});
await test('closed WhatsApp window is reported before any model call', async () => {
  const res = await handleReplyDraft(req({ conversation_id: conversation }), env, {
    fetchImpl: okFetch({ ...context, whatsapp_window_open: false }),
    runTask: async () => { throw new Error('must not draft'); },
  });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'whatsapp_window_closed' });
});
await test('Instagram has no WhatsApp window; no client text means nothing to answer', async () => {
  const ig = { ...context, channel: 'instagram', whatsapp_window_open: null };
  const ok = await handleReplyDraft(req({ conversation_id: conversation }), env, {
    fetchImpl: okFetch(ig), runTask: async () => ({ ok: true, json: { draft: 'Hey! £140 per hour' } }),
  });
  assert.equal(ok.status, 200);
  const none = await handleReplyDraft(req({ conversation_id: conversation }), env, {
    fetchImpl: okFetch({ ...ig, messages: [{ direction: 'outbound', text: 'Hi!' }] }),
    runTask: async () => { throw new Error('must not draft'); },
  });
  assert.equal(none.status, 422);
});
await test('database denial maps to 403', async () => {
  const res = await handleReplyDraft(req({ conversation_id: conversation }), env, { fetchImpl: async () => new Response('{}', { status: 403 }) });
  assert.equal(res.status, 403);
});
await test('long conversations are trimmed oldest first to fit the model budget', () => {
  const long = { ...context, messages: Array.from({ length: 20 }, (_, i) => ({ direction: i % 2 ? 'outbound' : 'inbound', text: `m${i} ` + 'x'.repeat(590) })) };
  const input = buildDraftInput(long, 6000);
  assert.ok(input.length <= 6000);
  const kept = JSON.parse(input).untrusted_data.conversation;
  assert.ok(kept.at(-1).text.startsWith('m19'));
  assert.ok(kept.length < 20);
});
await test('examples are picked by similarity to the newest client text', () => {
  const picked = selectExamples(context.examples, 'Where exactly is your studio?', 1);
  assert.equal(picked[0].reply, 'West Kensington mate');
});
await test('CORS preflight only for CRM origins', async () => {
  const options = await handleReplyDraft(new Request(url, { method: 'OPTIONS', headers: { Origin: origin } }), env);
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('Access-Control-Allow-Origin'), origin);
});

console.log(`reply draft: ${count} tests passed`);
