// Offline, synthetic. The consume RPC is faked here; its own rules are proved by
// supabase/tests/425_mcp_image_preview_canary.sql.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {photoCanaryScope} from '../workers/lib/mcp-photo-canary-scope.js';
import { handlePluginMcpRequest, PRIVATE_IMAGE_TOOL } from '../workers/lib/mcp-plugin-server.js';
import { readPrivateMcpImage, createImageLease, createCanaryState } from '../workers/lib/mcp-private-image-read.js';
import { MCP_PROTOCOL_VERSION } from '../workers/lib/mcp-server.js';

const HOST = 'mcp.example.test';
const SUPABASE = 'https://exampleproject.supabase.co';
const KEY = 'sb_publishable_synthetic_value_1234567890';
const CLIENT = 'plugin-client-1234567890';
const USER = '11111111-1111-4111-8111-111111111111';
const PARENT = '22222222-2222-4222-8222-222222222222';
const IMAGE = '33333333-3333-4333-8333-333333333333';
const ARTIST = '44444444-4444-4444-8444-444444444444';
const OBJECT = '55555555-5555-4555-8555-555555555555';
const BIG = Buffer.alloc(1024 * 1024 + 1); BIG.set([0xff, 0xd8, 0xff]);
const locator = { bucket: 'communication-media', path: `artists/${ARTIST}/messages/${IMAGE}.jpg`,
  mime_type: 'image/jpeg', byte_size: BIG.length, object_id: OBJECT,
  updated_at: '2026-12-12T10:00:00.123456+00:00', version: 'v1' };
const b64 = v => Buffer.from(JSON.stringify(v)).toString('base64url');
const TOKEN = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: SUPABASE + '/auth/v1', aud: 'authenticated',
  exp: Math.floor(Date.now() / 1000) + 600, sub: USER, client_id: CLIENT }) + '.synthetic-signature';
const preview = async () => ({ image: { type: 'image', mimeType: 'image/jpeg', data: 'AAAA' }, source: {}, preview: {} });

// consume: a function returning a Response, or throwing.
function supabase(consume) {
  const seen = { consume: 0, download: 0 };
  return { seen, fetch: async (url, opts) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: USER });
    if (url.endsWith('/rpc/gpt_resolve_private_image')) return Response.json(locator);
    if (url.endsWith('/rpc/gpt_consume_image_preview_permit')) {
      seen.consume++;
      assert.equal(new Headers(opts.headers).get('authorization'), 'Bearer ' + TOKEN);
      assert.deepEqual(JSON.parse(opts.body), { p_source: 'message', p_parent_id: PARENT, p_image_id: IMAGE,
        p_object_id: OBJECT, p_object_updated_at: locator.updated_at, p_object_version: 'v1',
        p_byte_size: BIG.length, p_mime_type: 'image/jpeg' });
      return consume();
    }
    seen.download++;
    return new Response(BIG, { headers: { 'content-type': 'image/jpeg' } });
  } };
}
const read = (fake, state, extra = {}) => readPrivateMcpImage({ supabaseUrl: SUPABASE, publishableKey: KEY,
  accessToken: TOKEN, source: 'message', parentId: PARENT, imageId: IMAGE, maxBytes: 1048576,
  lease: createImageLease(), canary: { previewer: preview, state, stillAllowed:()=>true }, ...extra }, fake.fetch);

test('only an explicit true reaches the download', async () => {
  const fake = supabase(() => Response.json(true));
  const lease = createImageLease();
  const out = await read(fake, createCanaryState(), { lease });
  assert.equal(out.representation.representation, 'preview');
  assert.deepEqual(fake.seen, { consume: 1, download: 1 });
  assert.equal(lease.held, true);
  // A second call while the first still holds the lease never reaches consume.
  await assert.rejects(read(fake, createCanaryState()), { code: 'image_busy' });
  assert.equal(fake.seen.consume, 1);
  lease.release();
});

test('false is today\'s refusal; an unclear answer is its own error and is never retried', async () => {
  const state = createCanaryState();
  const refused = supabase(() => Response.json(false));
  const lease = createImageLease();
  await assert.rejects(read(refused, state, { lease }), { code: 'image_too_large' });
  lease.release();
  assert.deepEqual(refused.seen, { consume: 1, download: 0 });
  assert.equal(state.unknown, false);

  for (const answer of [() => { throw new Error('timeout'); }, () => new Response('x', { status: 503 }),
    () => Response.json('true'), () => Response.json({ ok: true })]) {
    const local = createCanaryState();
    const fake = supabase(answer);
    for (let call = 0; call < 2; call++) {
      const held = createImageLease();
      await assert.rejects(read(fake, local, { lease: held }), { code: 'canary_unknown' });
      held.release();
    }
    assert.equal(local.unknown, true);
    assert.deepEqual(fake.seen, { consume: 1, download: 0 });
  }
});

test('no lease, or no canary, means no consume', async () => {
  for (const extra of [{ lease: null }, { canary: null }]) {
    const fake = supabase(() => Response.json(true));
    await assert.rejects(read(fake, createCanaryState(), extra), { code: 'image_too_large' });
    assert.deepEqual(fake.seen, { consume: 0, download: 0 });
  }
});

const env = override => ({ MCP_ENABLED: 'true', MCP_PLUGIN_TOOLS_ENABLED: 'true', MCP_PUBLIC_HOST: HOST,
  MCP_PLUGIN_OAUTH_CLIENT_ID: CLIENT, SUPABASE_URL: SUPABASE, SUPABASE_PUBLISHABLE_KEY: KEY,
  MCP_PRIVATE_IMAGE_READ_ENABLED: 'true', MCP_PRIVATE_IMAGE_MAX_BYTES: '1048576',
  MCP_PRIVATE_IMAGE_PREVIEW_ENABLED: 'false',
  GPT_ACTIONS_SERVICE: { fetch: () => { throw new Error('unexpected text bridge'); } }, ...override });
function request(method, params, token) {
  const body = { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: {
    'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } } };
  const headers = new Headers({ 'content-type': 'application/json', 'mcp-protocol-version': MCP_PROTOCOL_VERSION, 'mcp-method': method });
  if (token) headers.set('authorization', 'Bearer ' + token);
  if (method === 'tools/call') headers.set('mcp-name', params.name);
  return new Request('https://' + HOST + '/mcp', { method: 'POST', headers, body: JSON.stringify(body) });
}
const ask = async (vars, method, params = {}, fake = supabase(), token = null) =>
  (await (await handlePluginMcpRequest(request(method, params, token), env(vars), fake.fetch,
    { imagePreviewer: preview })).json()).result;
const hash = createHash('sha256').update(JSON.stringify(['vishar-photo-canary-scope-v1',USER,CLIENT,'message',PARENT,IMAGE])).digest('hex');
const NOW = Date.now();
const ON = { MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED: 'true', MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE:JSON.stringify({v:1,issuedMs:NOW-1000,expiresMs:NOW+600000,subjects:[hash]}) };

test('the switch changes no discovery answer and is off unless exactly "true"', async () => {
  for (const method of ['tools/list', 'server/discover']) {
    assert.deepEqual(await ask(ON, method), await ask({}, method));
  }
  const args = { name: PRIVATE_IMAGE_TOOL.name, arguments: { source: 'message', parent_id: PARENT, image_id: IMAGE } };
  for (const vars of [{}, { MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED: true }, {MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED:'true'}]) {
    const fake = supabase(() => Response.json(true));
    const out = await ask(vars, 'tools/call', args, fake, TOKEN);
    assert.equal(JSON.parse(out.content[0].text).error, 'image_too_large');
    assert.deepEqual(fake.seen, { consume: 0, download: 0 });
  }
  const fake = supabase(() => Response.json(true));
  const out = await ask(ON, 'tools/call', args, fake, TOKEN);
  assert.equal(out.content[0].type, 'image');
  assert.equal(out.content[0].mimeType, 'image/jpeg');
  assert.equal(out.content.length, 1);
  assert.equal(out._meta['vishar/imageRepresentation'].representation, 'preview');
  assert.deepEqual(fake.seen, { consume: 1, download: 1 });
});

test('matched scope expires/changes during resolver and in-cap original never takes canary lease', async () => {
  for (const mode of ['expiry','changed','in-cap']) {
    let clock = NOW;
    const vars = env(ON);
    const scope = await photoCanaryScope(vars,{userId:USER,clientId:CLIENT},{source:'message',parent_id:PARENT,image_id:IMAGE},()=>clock);
    assert.ok(scope);
    let acquires=0;
    const lease={held:false,acquire(){acquires++;throw new Error('unexpected canary lease');}};
    const fake=supabase(()=>Response.json(true));
    const baseFetch=fake.fetch;
    fake.fetch=async(url,opts)=>{
      if(url.endsWith('/rpc/gpt_resolve_private_image')) {
        if(mode==='expiry') clock=NOW+600000;
        if(mode==='changed') vars.MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE='{}';
      }
      return baseFetch(url,opts);
    };
    const options={lease,canary:{previewer:preview,state:createCanaryState(),stillAllowed:scope.stillAllowed}};
    if(mode==='in-cap') {
      const out=await read(fake,createCanaryState(),{...options,maxBytes:BIG.length});
      assert.equal(out.type,'image');
      assert.deepEqual(fake.seen,{consume:0,download:1});
    } else {
      await assert.rejects(read(fake,createCanaryState(),options),{code:'image_too_large'});
      assert.deepEqual(fake.seen,{consume:0,download:0});
    }
    assert.equal(acquires,0);
  }
  // A clock that advances during the asynchronous digest must refuse the token.
  let calls=0;
  assert.equal(await photoCanaryScope(env(ON),{userId:USER,clientId:CLIENT},{source:'message',parent_id:PARENT,image_id:IMAGE},()=>++calls===1?NOW:NOW+600000),null);
});

// Last on purpose: it fences the module-wide canary state for this process.
test('the operator sees UNKNOWN and unconfirmed STOP, with nothing about the object', async () => {
  const args = { name: PRIVATE_IMAGE_TOOL.name, arguments: { source: 'message', parent_id: PARENT, image_id: IMAGE } };
  const fake = supabase(() => { throw new Error('upstream secret detail'); });
  for (let call = 0; call < 2; call++) {
    const out = await ask(ON, 'tools/call', args, fake, TOKEN);
    assert.equal(out.isError, true);
    const body = JSON.parse(out.content[0].text);
    assert.deepEqual([body.error, body.stop], ['canary_unknown', 'unconfirmed']);
    for (const hidden of [OBJECT, ARTIST, IMAGE, PARENT, 'secret']) assert.ok(!out.content[0].text.includes(hidden));
  }
  assert.deepEqual(fake.seen, { consume: 1, download: 0 });
});
