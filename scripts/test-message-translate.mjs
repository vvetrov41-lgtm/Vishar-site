import assert from 'node:assert/strict';
import { handleMessageTranslate, isMessageTranslatePath } from '../workers/routes/message-translate.js';
import { diagnoseReplyTranslation, messageTranslationTask } from '../workers/lib/ai/message-translation.js';

const origin = 'https://crm.vishartattoo.com';
const url = 'https://api.vishartattoo.com/crm/message-translate';
const conversation = '11111111-1111-4111-8111-111111111111';
const client = '22222222-2222-4222-8222-222222222222';
const token = 'test.operator.session.token.abcdefghijklmnopqrstuvwxyz';
const env = { MESSAGE_TRANSLATION_ENABLED: 'true',
  SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fake_for_unit_tests' };
const req = (body, headers = {}) => new Request(url, { method: 'POST', headers: {
  Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers,
}, body: JSON.stringify(body) });
const seen = (table, id) => async (input, options) => {
  const target = new URL(input);
  assert.equal(target.pathname, `/rest/v1/${table}`);
  assert.equal(target.searchParams.get('id'), `eq.${id}`);
  assert.equal(options.method, 'GET');
  assert.equal(options.headers.authorization, 'Bearer ' + token);
  return Response.json([{ id }]);
};
const never = async () => { throw new Error('must not be called'); };
let count = 0;
async function test(name, fn) { try { await fn(); count++; } catch (e) { console.error('FAIL ' + name, e); process.exitCode = 1; } }

await test('exact path only', () => {
  assert.equal(isMessageTranslatePath(new Request(url)), true);
  assert.equal(isMessageTranslatePath(new Request(url + '/x')), false);
});
await test('disabled unless the flag is exactly true, with no CORS on 404 probe', async () => {
  for (const value of [undefined, 'false', 'TRUE']) {
    const res = await handleMessageTranslate(new Request(url, { method: 'OPTIONS', headers: { Origin: origin } }),
      { ...env, MESSAGE_TRANSLATION_ENABLED: value });
    assert.equal(res.status, 404);
  }
});
await test('origin, auth and body are checked before any database or model call', async () => {
  const body = { conversation_id: conversation, target: 'ru', text: 'Hi' };
  assert.equal((await handleMessageTranslate(req(body, { Origin: 'https://evil.example' }), env, { fetchImpl: never, runTask: never })).status, 403);
  assert.equal((await handleMessageTranslate(req(body, { Authorization: 'bad' }), env, { fetchImpl: never, runTask: never })).status, 401);
  assert.equal((await handleMessageTranslate(req({ ...body, target: 'de' }), env, { fetchImpl: never, runTask: never })).status, 400);
  assert.equal((await handleMessageTranslate(req({ ...body, extra: 1 }), env, { fetchImpl: never, runTask: never })).status, 400);
  assert.equal((await handleMessageTranslate(req({ ...body, conversation_id: 'nope' }), env, { fetchImpl: never, runTask: never })).status, 400);
  assert.equal((await handleMessageTranslate(req({ conversation_id: conversation, client_id: client, target: 'ru', text: 'x' }), env, { fetchImpl: never, runTask: never })).status, 400);
  assert.equal((await handleMessageTranslate(req({ ...body, text: '   ' }), env, { fetchImpl: never, runTask: never })).status, 422);
  assert.equal((await handleMessageTranslate(req({ ...body, text: 'a'.repeat(4001) }), env, { fetchImpl: never, runTask: never })).status, 413);
});
await test('a record the session cannot see is refused before any model call', async () => {
  const empty = async () => Response.json([]);
  const res = await handleMessageTranslate(req({ conversation_id: conversation, target: 'ru', text: 'Hi' }), env, { fetchImpl: empty, runTask: never });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'access_denied');
  const denied = async () => new Response('{}', { status: 401 });
  assert.equal((await handleMessageTranslate(req({ client_id: client, target: 'en', text: 'Привет' }), env, { fetchImpl: denied, runTask: never })).status, 403);
});
await test('client text to Russian uses the enquiry translation task and checks', async () => {
  let call;
  const res = await handleMessageTranslate(req({ conversation_id: conversation, target: 'ru', text: 'Left forearm, 15 cm?' }), env, {
    fetchImpl: seen('communication_conversations', conversation),
    runTask: async (_env, task, payload, options) => {
      call = { task, payload };
      const json = { translation: 'Левое предплечье, 15 см?' };
      assert.equal(options.validateJson(json), true);
      return { ok: true, json };
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), origin);
  assert.deepEqual(await res.json(), { ok: true, translation: 'Левое предплечье, 15 см?' });
  assert.equal(call.task, 'enquiry_translation');
  assert.equal(JSON.parse(call.payload.input).source_text, 'Left forearm, 15 cm?');
});
await test('a translation that loses a fact is never returned', async () => {
  const res = await handleMessageTranslate(req({ conversation_id: conversation, target: 'ru', text: 'Left forearm, 15 cm' }), env, {
    fetchImpl: seen('communication_conversations', conversation),
    runTask: async () => ({ ok: true, json: { translation: 'Правое плечо, 20 см' } }),
  });
  assert.equal(res.status, 503);
});
await test('the artist reply to English is scoped by client and keeps numbers', async () => {
  const res = await handleMessageTranslate(req({ client_id: client, target: 'en', text: 'Привет! Сеанс 14 ноября, £140 в час' }), env, {
    fetchImpl: seen('clients', client),
    runTask: async (_env, _task, payload) => {
      assert.match(payload.system, /artist's reply/);
      return { ok: true, json: { translation: 'Hi! The session is on 14 November, £140 per hour' } };
    },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).translation, 'Hi! The session is on 14 November, £140 per hour');
});
await test('English reply checks', () => {
  assert.equal(diagnoseReplyTranslation({ translation: 'Hi, £140 per hour' }, 'Привет, £140 в час'), null);
  assert.equal(diagnoseReplyTranslation({ translation: 'Hi, £150 per hour' }, 'Привет, £140 в час'), 'fidelity.number');
  assert.equal(diagnoseReplyTranslation({ translation: 'Привет мир' }, 'Привет мир'), 'translation.not_english');
  assert.equal(diagnoseReplyTranslation({ translation: 'x', extra: 1 }, 'y'), 'top_level.keys');
  assert.equal(messageTranslationTask('en', 'Привет').validate({ translation: ' Hi ' }), 'Hi');
});

console.log(`message-translate: ${count} passed`);
