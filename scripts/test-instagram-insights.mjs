#!/usr/bin/env node
// Reel insights route: off by default, artist-bound, read-only, token stays inside.
// Every credential, account and media id is synthetic. Nothing contacts Meta or Supabase.
import assert from 'node:assert/strict';
import worker from '../workers/instagram-production-entry.js';
import { __testing } from '../workers/instagram-production.js';
import { INSTAGRAM_SCOPES, messagingAnchor, sealToken } from '../workers/lib/instagram.js';

const VLADIMIR = { id: 'a1111111-1111-4111-8111-111111111111', slug: 'vladimir', account: '17841400000000001', reel: '18000000000000001' };
const KRISTINA = { id: 'a2222222-2222-4222-8222-222222222222', slug: 'kristina', account: '17841400000000002', reel: '18000000000000002' };
const ARTISTS = [VLADIMIR, KRISTINA];
const KEY = 'A'.repeat(43);
const TOKEN = 'synthetic-long-lived-token';
const SESSION = 'synthetic.session.token-abcdefghijklmnop';
const day = 24 * 60 * 60 * 1000;

const vault = new Map();
const writes = [];
const kv = (store) => ({
  get: async (key) => store.get(key) ?? null,
  put: async (key, value) => { writes.push(key); store.set(key, value); },
  delete: async (key) => { writes.push(key); store.delete(key); },
});
async function seal(artist, overrides = {}) {
  const messaging = {
    v: 1, artist_id: artist.id, integration_key: `${artist.slug}-instagram`, instagram_user_id: artist.account,
    // Inside the refresh window: a read must still not refresh it.
    access_token: `${TOKEN}-${artist.slug}`, expires_at: Date.now() + 2 * day, ...overrides,
  };
  const anchor = await messagingAnchor(messaging);
  vault.set(`instagram:token:${artist.id}`, await sealToken(messaging, KEY));
  vault.set(`instagram:insights-token:${artist.id}:${anchor}`, await sealToken({
    ...messaging, connection_anchor: anchor, insights_granted: true,
    access_token: `synthetic-insights-token-${artist.slug}`,
  }, KEY));
}
const env = {
  VISHAR_ENVIRONMENT: 'production',
  SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
  SUPABASE_SECRET_KEY: ['sb', 'secret', 'synthetic_value_for_tests'].join('_'),
  SUPABASE_PUBLISHABLE_KEY: ['sb', 'publishable', 'synthetic_value_for_tests'].join('_'),
  INSTAGRAM_APP_ID: '123456789012345',
  INSTAGRAM_APP_SECRET: 'synthetic-instagram-app-secret',
  INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY,
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: 'synthetic-instagram-verify-token',
  INSTAGRAM_OAUTH_ENABLED: 'true',
  INSTAGRAM_OAUTH_STATE: kv(new Map()),
  INSTAGRAM_OAUTH_TOKENS: kv(vault),
};

let managed = ARTISTS.map((artist) => artist.id);
let enabled = true;
let reply = {};
let rpcs = [];
let graph = [];
const respond = (status, body) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if (url.pathname === '/auth/v1/user') return respond(200, { id: 'c1111111-1111-4111-8111-111111111111' });
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    rpcs.push(url.pathname.slice(13));
    if (rpcs.at(-1) === 'service_claim_reel_insights') return respond(200, []);
    if (rpcs.at(-1) === 'service_list_reel_insights') return respond(200, stored);
    const artist = ARTISTS.find(({ id }) => id === JSON.parse(init.body).p_artist_id);
    if (!managed.includes(artist.id)) return respond(403, { code: '42501' });
    return respond(200, [{ artist_id: artist.id, artist_slug: artist.slug, integration_key: `${artist.slug}-instagram`, instagram_user_id: artist.account, is_enabled: enabled }]);
  }
  assert.equal(url.origin, 'https://graph.instagram.com');
  assert.equal(init.method ?? 'GET', 'GET');
  const [, , mediaId, edge] = url.pathname.split('/');
  const owner = ARTISTS.find(({ reel }) => reel === mediaId);
  const route = mediaId === 'me' ? 'identity' : edge ?? 'media';
  graph.push({ edge: route, token: init.headers.Authorization, query: url.search });
  if (reply[route]) return respond(...reply[route]);
  if (route === 'identity') return respond(200, { id: '17841400000000099', user_id: VLADIMIR.account });
  if (!edge) return respond(200, { id: mediaId, owner: { id: owner.account }, media_type: 'VIDEO', timestamp: '2026-12-30T10:00:00+0000', caption: 'private' });
  return respond(200, { data: [
    { name: 'views', period: 'lifetime', values: [{ value: 900 }], id: `${mediaId}/insights/views/lifetime`, title: 'Views' },
    { name: 'reels_skip_rate', period: 'lifetime', values: [], id: `${mediaId}/insights/reels_skip_rate/lifetime` },
    { name: 'comments', period: 'lifetime', values: [{ value: 5 }], id: `${mediaId}/insights/comments/lifetime` },
  ], paging: { next: `https://graph.instagram.com/?access_token=${TOKEN}` } });
};

async function call(artist, { mediaId = artist.reel, flag = 'true', session = SESSION, method = 'GET' } = {}) {
  rpcs = [];
  graph = [];
  const response = await worker.fetch(new Request(
    `https://instagram.vishartattoo.com/v1/insights/reel?artist_id=${artist.id}&media_id=${mediaId}`,
    { method, headers: session ? { authorization: `Bearer ${session}` } : {} },
  ), { ...env, INSTAGRAM_INSIGHTS_ENABLED: flag }, {});
  const text = await response.text();
  assert.ok(!text.includes(TOKEN) && !text.includes('provider text'), 'no token or provider text leaves the Worker');
  return { status: response.status, body: response.status === 405 ? null : JSON.parse(text) };
}
async function scopes(flag, insights) {
  const response = await worker.fetch(new Request('https://instagram.vishartattoo.com/v1/connections/start', {
    method: 'POST',
    headers: { authorization: `Bearer ${SESSION}`, 'content-type': 'application/json' },
    body: JSON.stringify({ artist_id: VLADIMIR.id, insights }),
  }), { ...env, ...(flag ? { INSTAGRAM_INSIGHTS_ENABLED: flag } : {}) }, {});
  const body = await response.json();
  if (response.status !== 200) return { status: response.status, body };
  return { url: new URL(body.authorize_url), scopes: body.scopes };
}

const warn = console.warn;
console.warn = () => {};
for (const artist of ARTISTS) await seal(artist);

// Off: nothing is authorized or read, and the consent screen is unchanged.
// With the flag on, an ordinary messaging connection still asks for nothing new.
for (const flag of [undefined, 'false']) {
  assert.deepEqual(await scopes(flag, true), {status:409, body:{error:'instagram_insights_consent_unavailable'}});
}
for (const insights of [undefined, 'true', false]) {
  assert.deepEqual((await scopes('true', insights)).scopes, [...INSTAGRAM_SCOPES]);
}
assert.deepEqual((await scopes('true', true)).scopes, [...INSTAGRAM_SCOPES, 'instagram_business_manage_insights']);

// Explicit upgrade uses the real OAuth state and a separate credential;
// refusal/wrong account cannot mutate messaging, DB integration or webhook.
const beforeMessaging = vault.get(`instagram:token:${VLADIMIR.id}`);
const cbDb = {rpc: async (name,args) => {
  assert.equal(name, 'service_authorize_instagram_connection');
  assert.deepEqual(args, {p_profile_id:'c1111111-1111-4111-8111-111111111111',p_artist_id:VLADIMIR.id});
  return [{artist_id:VLADIMIR.id, integration_key:'vladimir-instagram',instagram_user_id:VLADIMIR.account,is_enabled:true}];
}};
async function consentCallback(permissions, account){
  const start = await scopes('true', true);
  const url = new URL('https://instagram.vishartattoo.com/oauth/instagram/callback?code=synthetic-code');
  url.searchParams.set('state',start.url.searchParams.get('state'));
  writes.length=0;
  const fake=async input=>{
    const u=new URL(typeof input==='string'?input:input.url);
    if(u.origin==='https://api.instagram.com')return respond(200,{data:[{access_token:'synthetic-short-lived',user_id:'17841400000000077',permissions}]});
    if(u.pathname.includes('access_token'))return respond(200,{access_token:'synthetic-consented-insights',expires_in:60*60*24*30});
    if(u.pathname.endsWith('/me'))return respond(200,{user_id:account,username:'synthetic'});
    assert.fail('unintended provider call');
  };
  const result=await __testing.oauthCallback(new Request(url),url,{...env,INSTAGRAM_INSIGHTS_ENABLED:'true'},cbDb,fake);
  assert.equal(vault.get(`instagram:token:${VLADIMIR.id}`),beforeMessaging);
  return result.status;
}
assert.equal(await consentCallback(INSTAGRAM_SCOPES.join(','),VLADIMIR.account),403);
assert.ok(writes.every(k=>k.startsWith('instagram:state:')));
assert.equal(await consentCallback([...INSTAGRAM_SCOPES,'instagram_business_manage_insights','instagram_business_content_publish'].join(','),VLADIMIR.account),403);
assert.ok(writes.every(k=>k.startsWith('instagram:state:')));
assert.equal(await consentCallback([...INSTAGRAM_SCOPES,'instagram_business_manage_insights'].join(','),KRISTINA.account),403);
assert.ok(writes.every(k=>k.startsWith('instagram:state:')));
assert.equal(await consentCallback([...INSTAGRAM_SCOPES,'instagram_business_manage_insights'].join(','),VLADIMIR.account),200);
assert.equal(writes.filter(k=>k.startsWith('instagram:insights-token:')).length,1);
// Restore synthetic fixture for the existing read-only scenarios below.
await seal(VLADIMIR);
writes.length = 0;
assert.equal((await call(VLADIMIR, { flag: 'false' })).status, 404);
assert.deepEqual([rpcs, graph], [[], []]);

// Each artist reads with their own token; the body is exactly the Reels Lab bundle.
for (const artist of ARTISTS) {
  const { status, body } = await call(artist);
  assert.equal(status, 200);
  assert.ok(Math.abs(Date.parse(body.captured_at) - Date.now()) < 60_000);
  delete body.captured_at;
  assert.deepEqual(body, {
    media: { id: artist.reel, owner: { id: artist.account }, timestamp: '2026-12-30T10:00:00+0000' },
    insights: { data: [
      { id: `${artist.reel}/insights/views/lifetime`, name: 'views', period: 'lifetime', values: [{ value: 900 }] },
      { id: `${artist.reel}/insights/reels_skip_rate/lifetime`, name: 'reels_skip_rate', period: 'lifetime', values: [] },
    ] },
  });
  assert.deepEqual(graph, [
    { edge: 'media', token: `Bearer synthetic-insights-token-${artist.slug}`, query: '?fields=id%2Cowner%2Ctimestamp%2Cmedia_type' },
    { edge: 'insights', token: `Bearer synthetic-insights-token-${artist.slug}`, query: '?metric=views%2Creach%2Cshares%2Csaved%2Creels_skip_rate' },
  ]);
}

// Refused before Meta is contacted.
const refused = async (expected, artist, options) => {
  const { status, body } = await call(artist, options);
  assert.deepEqual([status, body?.error, graph.length], [...expected, 0]);
};
await refused([405, undefined], VLADIMIR, { method: 'POST' });
await refused([401, 'session_required'], VLADIMIR, { session: null });
await refused([400, 'invalid_media_id'], VLADIMIR, { mediaId: 'me' });
managed = [VLADIMIR.id];
await refused([403, 'not_permitted'], KRISTINA);
managed = ARTISTS.map((artist) => artist.id);
enabled = false;
await refused([409, 'instagram_reconnect_required'], VLADIMIR);
enabled = true;
await seal(VLADIMIR, { instagram_user_id: KRISTINA.account });
await refused([409, 'instagram_reconnect_required'], VLADIMIR);
vault.set(`instagram:token:${VLADIMIR.id}`, await sealToken({
  v:1,artist_id:VLADIMIR.id,integration_key:'vladimir-instagram',instagram_user_id:VLADIMIR.account,
  access_token:'synthetic-new-messaging-token',expires_at:Date.now()+day,connection_anchor:'B'.repeat(43),
},KEY));
await refused([409,'instagram_reconnect_required'],VLADIMIR);
await seal(VLADIMIR,{ expires_at: Date.now() - 1 });
await refused([409, 'instagram_reconnect_required'], VLADIMIR);
await seal(VLADIMIR);

// Another account's Reel: an exact self-identity check cannot authorize it.
assert.deepEqual(await call(VLADIMIR, { mediaId: KRISTINA.reel }), { status: 404, body: { error: 'instagram_reel_not_found' } });
assert.deepEqual(graph.map(({ edge }) => edge), ['media', 'identity']);

// The refusal remains public 404; only a closed, non-provider enum is logged.
const metadata = { id: VLADIMIR.reel, owner: { id: VLADIMIR.account }, media_type: 'VIDEO', timestamp: '2026-12-30T10:00:00+0000' };
const diagnosticLogs = [];
console.warn = (...args) => diagnosticLogs.push(args);
try {
  for (const [replacement, expected] of [
    [{ id: 'private-id' }, 'media_id_missing_or_mismatch'],
    [{ owner: undefined }, 'owner_missing'],
    [{ owner: { id: 'private-owner' } }, 'owner_mismatch'],
    [{ media_type: 'private-type' }, 'media_type_mismatch'],
    [{ timestamp: 'private-timestamp' }, 'timestamp_invalid'],
  ]) {
    diagnosticLogs.length = 0;
    reply = { media: [200, { ...metadata, ...replacement, caption: 'private-caption' }] };
    assert.deepEqual(await call(VLADIMIR), { status: 404, body: { error: 'instagram_reel_not_found' } });
    assert.deepEqual(graph.map(({ edge }) => edge), ['media']);
    assert.deepEqual(diagnosticLogs, [[JSON.stringify({
      event: 'instagram_reel_insights_failed', code: 'instagram_reel_not_found', metadata_refusal: expected,
    })]]);
  }
} finally {
  console.warn = () => {};
  reply = {};
}

// A present different owner is accepted only if the same consent token
// independently attests both its app-scoped alias and exact bound professional ID.
const alias = '17841400000000099';
const aliasMedia = { ...metadata, owner: { id: alias } };
reply = { media: [200, aliasMedia], identity: [200, { id: alias, user_id: VLADIMIR.account }] };
const mapped = await call(VLADIMIR);
assert.equal(mapped.status, 200);
assert.deepEqual(mapped.body.media, { id: VLADIMIR.reel, owner: { id: VLADIMIR.account }, timestamp: metadata.timestamp });
assert.deepEqual(graph.map(({ edge }) => edge), ['media', 'identity', 'insights']);
assert.deepEqual(graph[1], { edge: 'identity', token: 'Bearer synthetic-insights-token-vladimir', query: '?fields=id%2Cuser_id' });
for (const identity of [
  [200, { id: alias, user_id: KRISTINA.account }],
  [200, { id: KRISTINA.account, user_id: VLADIMIR.account }],
  [200, { id: alias, user_id: Number(VLADIMIR.account) }],
  [200, { id: Number(alias), user_id: VLADIMIR.account }],
  [200, { id: alias }],
  [400, { error: { code: 190, message: 'provider text' } }],
]) {
  reply = { media: [200, aliasMedia], identity };
  assert.deepEqual(await call(VLADIMIR), { status: 404, body: { error: 'instagram_reel_not_found' } });
  assert.deepEqual(graph.map(({ edge }) => edge), ['media', 'identity']);
}
for (const invalid of [
  { id: KRISTINA.reel }, { media_type: 'IMAGE' }, { timestamp: 'invalid' }, { owner: undefined },
  { id: Number(VLADIMIR.reel) }, { owner: { id: Number(alias) } }, { timestamp: 2026 },
]) {
  reply = { media: [200, { ...aliasMedia, ...invalid }], identity: [200, { id: alias, user_id: VLADIMIR.account }] };
  assert.deepEqual(await call(VLADIMIR), { status: 404, body: { error: 'instagram_reel_not_found' } });
  assert.deepEqual(graph.map(({ edge }) => edge), ['media']);
}
// Even a numeric value that would stringify to the exact requested ID is
// not evidence: exercise the old direct-owner and media match independently.
const representable = String(Number(VLADIMIR.reel));
for (const invalid of [
  { id: Number(representable), owner: { id: VLADIMIR.account } },
  { id: representable, owner: { id: Number(VLADIMIR.account) } },
  { id: representable, owner: { id: VLADIMIR.account }, timestamp: 2026 },
  { id: Number(representable), owner: { id: alias } },
]) {
  reply = { media: [200, { ...metadata, ...invalid }], identity: [200, { id: alias, user_id: VLADIMIR.account }] };
  assert.deepEqual(await call(VLADIMIR, { mediaId: representable }), { status: 404, body: { error: 'instagram_reel_not_found' } });
  assert.deepEqual(graph.map(({ edge }) => edge), ['media']);
}
// Use a bound account that is itself an exactly stringified unsafe Number
// to prove the direct-owner coercion would have passed the old comparison.
const originalAccount = VLADIMIR.account;
try {
  VLADIMIR.account = String(Number(originalAccount));
  await seal(VLADIMIR);
  reply = { media: [200, { ...metadata, owner: { id: Number(VLADIMIR.account) } }] };
  assert.deepEqual(await call(VLADIMIR), { status: 404, body: { error: 'instagram_reel_not_found' } });
  assert.deepEqual(graph.map(({ edge }) => edge), ['media']);
} finally {
  VLADIMIR.account = originalAccount;
  await seal(VLADIMIR);
  reply = {};
}

// Meta failures are named by numeric code only.
for (const [status, code, expected, error] of [
  [400, 10, 409, 'instagram_insights_permission_missing'],
  [400, 190, 409, 'instagram_reconnect_required'],
  [400, 4, 429, 'instagram_rate_limited'],
  [500, 2, 502, 'instagram_insights_read_failed'],
]) {
  reply = { insights: [status, { error: { code, message: 'provider text' } }] };
  assert.deepEqual(await call(VLADIMIR), { status: expected, body: { error } });
  // Even a revoked token leaves the connection alone.
  assert.deepEqual(rpcs, ['service_authorize_instagram_connection']);
}

// Regression: an owned generic VIDEO with ordinary metrics is not proven to be a Reel.
const generic = { data: [{ name: 'views', period: 'lifetime', values: [{ value: 900 }], id: `${VLADIMIR.reel}/insights/views/lifetime` }] };
reply = { insights: [200, generic] };
assert.deepEqual(await call(VLADIMIR), { status: 422, body: { error: 'instagram_reel_unverified' } });

// Regression: the metric id must be exact, and a known metric may appear only once.
const entries = (...ids) => ({ data: ids.map(([name, id]) => ({ name, period: 'lifetime', values: [{ value: 1 }], id: `${VLADIMIR.reel}/insights/${id}` })) });
for (const malformed of [
  entries(['reels_skip_rate', 'views/lifetime']),
  entries(['reels_skip_rate', 'reels_skip_rate/day']),
  entries(['reels_skip_rate', 'reels_skip_rate/lifetime'], ['views', 'views/lifetime'], ['views', 'views/lifetime']),
]) {
  reply = { insights: [200, malformed] };
  assert.deepEqual(await call(VLADIMIR), { status: 502, body: { error: 'instagram_response_invalid' } });
}
reply = { insights: [200, generic] };

// Schedule: off without both flags, bound to the claimed account, unproven posts never recorded.
const slot = (artist, age_hours, account = artist.account) => ({
  claim_token: `claim-${artist.slug}`, artist_id: artist.id, integration_key: `${artist.slug}-instagram`,
  instagram_user_id: account, media_id: artist.reel, age_hours,
});
let slots = [];
let recorded = [];
const db = { rpc: async (name, args) => {
  if (name === 'service_claim_reel_insights') {
    assert.deepEqual(args, { p_limit: 5 });
    return slots;
  }
  assert.equal(name, 'service_record_reel_insights');
  recorded.push([args.p_claim_token, args.p_graph_version, args.p_bundle.media.owner.id]);
  return true;
} };
const both = { INSTAGRAM_INSIGHTS_ENABLED: 'true', INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED: 'true' };
const tick = (flags = both) => {
  graph = [];
  recorded = [];
  return __testing.runInsightsSchedule({ ...env, ...flags }, db);
};
const log = console.log;
console.log = () => {};
slots = [slot(VLADIMIR, 24)];
for (const flag of Object.keys(both)) assert.equal(await tick({ ...both, [flag]: 'false' }), null);
assert.deepEqual([graph, recorded], [[], []]);
assert.deepEqual(await tick(), { claimed: 1, recorded: 0, empty: 0, failed: 1, codes: ['instagram_reel_unverified'] });
assert.deepEqual(recorded, [], 'a generic VIDEO is never recorded');
reply = {};
slots = [slot(VLADIMIR, 24), slot(KRISTINA, 168)];
assert.equal((await tick()).recorded, 2);
assert.deepEqual(recorded, [['claim-vladimir', 'v25.0', VLADIMIR.account], ['claim-kristina', 'v25.0', KRISTINA.account]]);
slots = [slot(VLADIMIR, 24, KRISTINA.account)];
assert.deepEqual((await tick()).codes, ['instagram_reconnect_required']);
assert.deepEqual([graph, recorded], [[], []], 'the vault token must belong to the claimed account');
// The real client can claim an empty queue only through the reviewed RPC.
rpcs = [];
assert.deepEqual(await __testing.runInsightsSchedule({ ...env, ...both }), { claimed: 0, recorded: 0, empty: 0, failed: 0, codes: [] });
assert.deepEqual(rpcs, ['service_claim_reel_insights']);
assert.deepEqual(graph, []);
console.log = log;

// Receipts and stored readings: off without both flags, artist-bound, no vault, no Meta.
const stored = [{ media_id: VLADIMIR.reel, age_hours: 24, status: 'captured' }];
let failure = null;
let calls = [];
const receiptDb = {
  verifyUser: async () => ({ id: 'c1111111-1111-4111-8111-111111111111' }),
  rpc: async (name, args) => {
    calls.push([name, args]);
    if (name === 'service_authorize_instagram_connection') {
      const artist = ARTISTS.find(({ id }) => id === args.p_artist_id);
      if (!managed.includes(artist.id)) throw Object.assign(new Error('denied'), { pgcode: '42501' });
      return [{ artist_id: artist.id, integration_key: `${artist.slug}-instagram`, is_enabled: enabled }];
    }
    if (failure) throw Object.assign(new Error('private database text'), { pgcode: failure });
    return name === 'service_list_reel_insights' ? stored : true;
  },
};
const receipt = {
  artist_id: VLADIMIR.id, media_id: VLADIMIR.reel, published_at: '2026-12-30T10:00:00.123456+00:00',
  placement: 'trial', variant_id: 'a'.repeat(64), render_sha256: 'b'.repeat(64),
};
async function reels(method, input, { flags = both, session = SESSION, client = receiptDb } = {}) {
  calls = [];
  graph = [];
  const url = new URL('https://instagram.vishartattoo.com/v1/insights/reels');
  if (method !== 'POST') url.search = new URLSearchParams(input);
  const response = await __testing.reelReceipts(new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session}` } : {}) },
    ...(method === 'POST' ? { body: JSON.stringify(input) } : {}),
  }), url, { ...env, ...flags }, client);
  assert.deepEqual(graph, []);
  return [response.status, response.status === 405 ? null : await response.json()];
}
for (const flag of Object.keys(both)) {
  assert.deepEqual(await reels('GET', { artist_id: VLADIMIR.id }, { flags: { ...both, [flag]: 'false' } }), [404, { error: 'not_found' }]);
  assert.deepEqual(calls, []);
}
const own = { p_artist_id: VLADIMIR.id, p_media_id: VLADIMIR.reel };
assert.deepEqual(await reels('POST', { ...receipt, graduated_at: '2026-12-31T10:00:00Z' }), [200, { added: true }]);
assert.deepEqual(calls.slice(1), [
  ['service_register_reel_post', { ...own, p_published_at: receipt.published_at, p_placement: 'trial', p_variant_id: receipt.variant_id, p_render_sha256: receipt.render_sha256 }],
  ['service_record_reel_graduation', { ...own, p_graduated_at: '2026-12-31T10:00:00Z' }],
]);
assert.deepEqual(await reels('GET', { artist_id: VLADIMIR.id }), [200, { readings: stored }]);
assert.deepEqual(calls[1], ['service_list_reel_insights', { p_artist_id: VLADIMIR.id }]);
assert.deepEqual(await reels('DELETE', { artist_id: VLADIMIR.id, media_id: VLADIMIR.reel }), [200, { deleted: true }]);
assert.deepEqual(calls[1], ['service_delete_reel_post', own]);
// Disconnected: nothing is read or added, but own records can still be deleted.
enabled = false;
for (const [method, input] of [['GET', { artist_id: VLADIMIR.id }], ['POST', receipt]]) {
  assert.deepEqual(await reels(method, input), [409, { error: 'instagram_reconnect_required' }]);
  assert.equal(calls.length, 1);
}
assert.deepEqual(await reels('DELETE', { artist_id: VLADIMIR.id, media_id: VLADIMIR.reel }), [200, { deleted: true }]);
enabled = true;
// Refused before the database is asked anything.
for (const bad of [{ client_name: 'x' }, { caption: 'x' }, { access_token: 'x' }, { media_id: 1 }, { published_at: '2026-12-30T10:00:00' }, { placement: 'story' }, { variant_id: 'short' }, { placement: 'regular', graduated_at: '2026-12-31T10:00:00Z' }]) {
  assert.deepEqual(await reels('POST', { ...receipt, ...bad }), [400, { error: 'invalid_reel_receipt' }]);
  assert.deepEqual(calls, []);
}
assert.equal((await reels('PUT', { artist_id: VLADIMIR.id }))[0], 405);
assert.deepEqual(await reels('GET', { artist_id: VLADIMIR.id }, { session: null }), [401, { error: 'session_required' }]);
managed = [VLADIMIR.id];
for (const [method, input] of [['GET', { artist_id: KRISTINA.id }], ['POST', { ...receipt, artist_id: KRISTINA.id }], ['DELETE', { artist_id: KRISTINA.id, media_id: KRISTINA.reel }]]) {
  assert.deepEqual(await reels(method, input), [403, { error: 'not_permitted' }]);
  assert.equal(calls.length, 1, 'only the authorization RPC ran');
}
managed = ARTISTS.map((artist) => artist.id);
for (const [pgcode, status, error] of [['23505', 409, 'reel_receipt_conflict'], ['23503', 409, 'instagram_reconnect_required'], ['22023', 400, 'invalid_reel_receipt'], ['XX000', 503, 'reel_insights_unavailable']]) {
  failure = pgcode;
  assert.deepEqual(await reels('POST', receipt), [status, { error }]);
}
// Through the actual entry point with synthetic authorized data, use the exact mounted list RPC.
rpcs = [];
const mounted = await worker.fetch(new Request(`https://instagram.vishartattoo.com/v1/insights/reels?artist_id=${VLADIMIR.id}`, {
  headers: { authorization: `Bearer ${SESSION}` },
}), { ...env, ...both }, {});
assert.deepEqual([mounted.status, await mounted.json()], [200, { readings: stored }]);
assert.deepEqual(rpcs, ['service_authorize_instagram_connection', 'service_list_reel_insights']);
assert.deepEqual(writes, [], 'the token vault is never written');
// Manual-owned observation: exact current artist, same-token Reel proof,
// server timestamp only; no fake variant receipt or stored initial metrics.
let manualCalls = [];
const manualDb = {
  verifyUser: async () => ({ id: 'c1111111-1111-4111-8111-111111111111' }),
  rpc: async (name, args) => {
    manualCalls.push([name, args]);
    if (name === 'service_authorize_instagram_connection') {
      const artist = ARTISTS.find(({ id }) => id === args.p_artist_id);
      if (!artist || !managed.includes(artist.id)) throw Object.assign(new Error('denied'), { pgcode: '42501' });
      return [{ artist_id: artist.id, integration_key: `${artist.slug}-instagram`, instagram_user_id: artist.account, is_enabled: true }];
    }
    if (name === 'service_list_manual_reel_observations') return [{ media_id: VLADIMIR.reel, placement: 'unknown' }];
    return true;
  },
};
async function manual(method, input, { flags = both, fetcher = globalThis.fetch } = {}) {
  manualCalls = []; graph = [];
  const url = new URL('https://instagram.vishartattoo.com/v1/insights/reels/manual');
  if (method !== 'POST') url.search = new URLSearchParams(input);
  const req = new Request(url, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${SESSION}` },
    ...(method === 'POST' ? { body: JSON.stringify(input) } : {}),
  });
  const response = await __testing.manualReelObservations(req, url, { ...env, ...flags }, manualDb, fetcher);
  return [response.status, await response.json()];
}
const manualInput = { artist_id: VLADIMIR.id, media_id: VLADIMIR.reel };
assert.deepEqual(await manual('POST',manualInput,{flags:{...both,INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED:'false'}}),[404,{error:'not_found'}]);
assert.deepEqual([manualCalls,graph],[[],[]]);
assert.deepEqual(await manual('POST',{...manualInput,variant_id:'a'.repeat(64)}),[400,{error:'invalid_reel_receipt'}]);
assert.deepEqual([manualCalls,graph],[[],[]]);
const published = new Date(Date.now()-3600_000).toISOString();
reply = { media:[200,{id:VLADIMIR.reel,owner:{id:VLADIMIR.account},media_type:'VIDEO',timestamp:published}] };
assert.deepEqual(await manual('POST',manualInput),[200,{added:true}]);
assert.deepEqual(graph.map(x=>x.edge),['media','insights']);
assert.deepEqual(manualCalls.map(x=>x[0]),['service_authorize_instagram_connection','service_authorize_instagram_connection','service_register_manual_reel_observation']);
assert.deepEqual(manualCalls[2][1],{
  p_profile_id:'c1111111-1111-4111-8111-111111111111',p_artist_id:VLADIMIR.id,p_media_id:VLADIMIR.reel,
  p_published_at:published,p_integration_key:'vladimir-instagram',p_instagram_user_id:VLADIMIR.account,
});
assert.deepEqual(await manual('GET',{artist_id:VLADIMIR.id}),[200,{readings:[{media_id:VLADIMIR.reel,placement:'unknown'}]}]);
assert.deepEqual(graph,[]);
assert.deepEqual(await manual('DELETE',manualInput),[200,{deleted:true}]);
assert.deepEqual(graph,[]);
const baseFetcher=globalThis.fetch;
const revokeAfterProof=async(input,init)=>{
  const result=await baseFetcher(input,init);
  if (new URL(input).pathname.endsWith('/insights')) managed=[];
  return result;
};
assert.deepEqual(await manual('POST',manualInput,{fetcher:revokeAfterProof}),[403,{error:'not_permitted'}]);
assert.equal(manualCalls.some(x=>x[0]==='service_register_manual_reel_observation'),false);
managed=ARTISTS.map(x=>x.id);
reply={media:[200,{id:VLADIMIR.reel,owner:{id:KRISTINA.account},media_type:'VIDEO',timestamp:published}]};
assert.deepEqual(await manual('POST',manualInput),[404,{error:'instagram_reel_not_found'}]);
assert.deepEqual(graph.map(x=>x.edge),['media','identity']);
assert.equal(manualCalls.some(x=>x[0]==='service_register_manual_reel_observation'),false);
reply={};
assert.deepEqual(writes,[]);
console.warn = warn;
console.log('instagram reel insights: ok');
