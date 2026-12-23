// Draft target test (isolated copy). A write tool such as crm_approve_email_draft or crm_send_communication_reply
// can fail in three different ways before anything is queued, and the operator must be told which one it was:
//   1. the plugin token is rejected or expired       -> sign in again (OAuth challenge), request not submitted;
//   2. the sign-in check itself gave no verdict      -> try again later, NO OAuth challenge, request not submitted;
//      only a definite 401/403 from Supabase Auth, or another user's id, rejects a token;
//   3. the action service transport fails after submit-> outcome unknown, writes are never retried.
// Synthetic values only; no network; the action service and the Auth lookup are in-memory fakes.
import assert from 'node:assert/strict';
import { handlePluginMcpRequest } from '../workers/lib/mcp-plugin-server.js';
import { MCP_PROTOCOL_VERSION } from '../workers/lib/mcp-server.js';

const PUBLISHABLE = 'sb_publishable_synthetic_value_1234567890';
const USER = '11111111-1111-4111-8111-111111111111';
const DRAFT = '22222222-2222-4222-8222-222222222222';
const CLIENT = 'plugin-client-1234567890';
const SUPABASE = 'https://exampleproject.supabase.co';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const token = (o = {}) => `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
  iss: `${SUPABASE}/auth/v1`, aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, sub: USER, client_id: CLIENT, ...o,
})}.synthetic-signature`;
const env = (actionService) => ({ MCP_ENABLED: 'true', MCP_PLUGIN_TOOLS_ENABLED: 'true', MCP_PUBLIC_HOST: 'mcp.vishartattoo.com',
  MCP_PLUGIN_OAUTH_CLIENT_ID: CLIENT, SUPABASE_URL: SUPABASE, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE, GPT_ACTIONS_SERVICE: actionService });
const call = (accessToken, name = 'crm_approve_email_draft', args = { email_message_id: DRAFT }) => {
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: {
    'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } } };
  const headers = new Headers({ 'content-type': 'application/json', 'mcp-protocol-version': MCP_PROTOCOL_VERSION, 'mcp-method': 'tools/call', 'mcp-name': name });
  if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);
  return new Request('https://mcp.vishartattoo.com/mcp', { method: 'POST', headers, body: JSON.stringify(body) });
};
async function run(accessToken, authFetch, service = null) {
  let actionCalls = 0;
  const actionService = service ?? { async fetch() { actionCalls += 1; return Response.json({ ok: true }); } };
  const counted = service ? { async fetch(r) { actionCalls += 1; return service.fetch(r); } } : actionService;
  const response = await handlePluginMcpRequest(call(accessToken), env(counted), authFetch);
  const payload = await response.json();
  return { response, result: payload.result, error: JSON.parse(payload.result.content[0].text), actionCalls,
    challenge: payload.result._meta?.['mcp/www_authenticate'] };
}
const lookup = (status) => async () => (status === 200 ? Response.json({ id: USER }) : new Response(null, { status }));

// 1. Rejected or expired: sign-in challenge, nothing submitted.
for (const [label, accessToken, authFetch] of [
  ['expired claim', token({ exp: Math.floor(Date.now() / 1000) - 1 }), async () => { throw new Error('must not look up'); }],
  ['revoked (Auth 401)', token(), lookup(401)],
  ['forbidden (Auth 403)', token(), lookup(403)],
  ['token for another user', token(), async () => Response.json({ id: '33333333-3333-4333-8333-333333333333' })],
]) {
  const r = await run(accessToken, authFetch);
  assert.equal(r.error.error, 'authentication_required', label);
  assert.equal(r.result.isError, true, label);
  assert(Array.isArray(r.challenge) && r.challenge.length === 1, `${label}: OAuth challenge present`);
  assert.equal(r.actionCalls, 0, `${label}: nothing submitted`);
}

// 2. The sign-in check itself failed: not an expired authorization. No challenge, nothing submitted, retry later.
for (const [label, authFetch] of [
  ['Auth lookup throws (transport)', async () => { throw new TypeError('network down'); }],
  ['Auth lookup 500', lookup(500)],
  ['Auth lookup 503', lookup(503)],
  ['Auth lookup 429', lookup(429)],
  ['Auth lookup 200 with an unreadable body', async () => new Response('<html>gateway</html>', { status: 200 })],
  ['Auth lookup 302 redirect (manual redirect mode)', async () => new Response(null, { status: 302, headers: { location: 'https://auth.example.invalid/login' } })],
  ['Auth lookup 400', lookup(400)],
  ['Auth lookup 404', lookup(404)],
  ['Auth lookup 408', lookup(408)],
  ['Auth lookup 200 {}', async () => Response.json({})],
  ['Auth lookup 200 null', async () => Response.json(null)],
  ['Auth lookup 200 blank id', async () => Response.json({ id: '   ' })],
  ['Auth lookup 200 non-string id', async () => Response.json({ id: 42 })],
]) {
  const r = await run(token(), authFetch);
  assert.equal(r.error.error, 'auth_service_unavailable', label);
  assert.equal(r.result.isError, true, label);
  assert.equal(r.challenge, undefined, `${label}: must not push the operator into a new sign-in`);
  assert.match(r.error.message, /not submitted/i, label);
  assert.doesNotMatch(JSON.stringify(r.error), /expired|invalid|authentication/i, label);
  assert.equal(r.actionCalls, 0, `${label}: nothing submitted`);
  assert.equal(JSON.stringify(r.result).includes(PUBLISHABLE), false, `${label}: no key in the answer`);
}

// 3. Real transport failure after the request was submitted: a write is attempted once, never retried,
// and the answer is the action-service error, not an authentication error.
{
  let attempts = 0;
  const r = await run(token(), lookup(200), { async fetch() { attempts += 1; throw new TypeError('binding closed'); } });
  assert.equal(attempts, 1, 'a write is never retried');
  assert.equal(r.error.error, 'action_service_unavailable');
  assert.equal(r.challenge, undefined);
}

// 4. A bad envelope with a token that cannot be checked is an HTTP-level answer; it must not claim the token is invalid.
{
  const bad = new Request('https://mcp.vishartattoo.com/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token()}` }, body: JSON.stringify({ not: 'jsonrpc' }) });
  const down = await handlePluginMcpRequest(bad.clone(), env({ async fetch() { throw new Error('no'); } }), async () => { throw new TypeError('network down'); });
  assert.equal(down.status, 503);
  assert.equal(down.headers.get('www-authenticate'), null);
  assert.equal((await down.json()).error, 'auth_service_unavailable');
  const dead = { async fetch() { throw new Error('no'); } };
  for (const noVerdict of [
    async () => new Response(null, { status: 302, headers: { location: 'https://auth.example.invalid/login' } }),
    async () => Response.json({}),
  ]) {
    const r = await handlePluginMcpRequest(bad.clone(), env(dead), noVerdict);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('www-authenticate'), null);
    assert.equal((await r.json()).error, 'auth_service_unavailable');
  }
  for (const verdict of [lookup(401), lookup(403), async () => Response.json({ id: '33333333-3333-4333-8333-333333333333' })]) {
    const rejected = await handlePluginMcpRequest(bad.clone(), env(dead), verdict);
    assert.equal(rejected.status, 401);
    assert.match(rejected.headers.get('www-authenticate') || '', /^Bearer /);
  }
}

// 5. The private image tools sit behind the same gate: without a confirmed sign-in nothing is read from the CRM.
for (const [name, args] of [
  ['crm_view_original_image', { source: 'enquiry', parent_id: DRAFT, image_id: DRAFT }],
  ['crm_list_conversation_images', { conversation_id: DRAFT }],
]) {
  for (const [authAnswer, expected, challenged] of [
    [lookup(200), 'image_unavailable', false],
    [lookup(401), 'authentication_required', true],
    [lookup(503), 'auth_service_unavailable', false],
  ]) {
    const reads = [];
    const authFetch = async (input, init) => {
      if (String(input).endsWith('/auth/v1/user')) return authAnswer(input, init);
      reads.push(String(input));
      return new Response(null, { status: 404 });
    };
    const response = await handlePluginMcpRequest(call(token(), name, args),
      { ...env({ async fetch() { throw new Error('no action service for image reads'); } }),
        MCP_PRIVATE_IMAGE_READ_ENABLED: 'true', MCP_PRIVATE_IMAGE_MAX_BYTES: '1000000' }, authFetch);
    const { result } = await response.json();
    assert.equal(JSON.parse(result.content[0].text).error, expected, name);
    assert.equal(Boolean(result._meta?.['mcp/www_authenticate']), challenged, `${name}: ${expected}`);
    assert.equal(reads.length > 0, expected === 'image_unavailable', `${name}: reads only after a confirmed sign-in`);
  }
}

console.log('MCP plugin auth lookup status tests passed: rejected vs unverifiable sign-in vs post-submit transport failure.');
