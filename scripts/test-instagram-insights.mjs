#!/usr/bin/env node
// Reel insights route: off by default, artist-bound, read-only, token stays inside.
// Every credential, account and media id is synthetic. Nothing contacts Meta or Supabase.
import assert from 'node:assert/strict';
import worker from '../workers/instagram-production-entry.js';
import { __testing } from '../workers/instagram-production.js';
import { INSTAGRAM_SCOPES, sealToken } from '../workers/lib/instagram.js';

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
  vault.set(`instagram:token:${artist.id}`, await sealToken({
    v: 1, artist_id: artist.id, integration_key: `${artist.slug}-instagram`, instagram_user_id: artist.account,
    // Inside the refresh window: a read must still not refresh it.
    access_token: `${TOKEN}-${artist.slug}`, expires_at: Date.now() + 2 * day, ...overrides,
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
    const artist = ARTISTS.find(({ id }) => id === JSON.parse(init.body).p_artist_id);
    if (!managed.includes(artist.id)) return respond(403, { code: '42501' });
    return respond(200, [{ artist_id: artist.id, artist_slug: artist.slug, integration_key: `${artist.slug}-instagram`, instagram_user_id: artist.account, is_enabled: enabled }]);
  }
  assert.equal(url.origin, 'https://graph.instagram.com');
  assert.equal(init.method ?? 'GET', 'GET');
  const [, , mediaId, edge] = url.pathname.split('/');
  const owner = ARTISTS.find(({ reel }) => reel === mediaId);
  graph.push({ edge: edge ?? 'media', token: init.headers.Authorization, query: url.search });
  if (reply[edge ?? 'media']) return respond(...reply[edge ?? 'media']);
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
  return new URL((await response.json()).authorize_url).searchParams.get('scope').split(',');
}

const warn = console.warn;
console.warn = () => {};
for (const artist of ARTISTS) await seal(artist);

// Off: nothing is authorized or read, and the consent screen is unchanged.
// With the flag on, an ordinary messaging connection still asks for nothing new.
for (const [flag, insights] of [[undefined, true], ['false', true], ['true', undefined], ['true', 'true']]) {
  assert.deepEqual(await scopes(flag, insights), [...INSTAGRAM_SCOPES]);
}
assert.deepEqual(await scopes('true', true), [...INSTAGRAM_SCOPES, 'instagram_business_manage_insights']);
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
    { edge: 'media', token: `Bearer ${TOKEN}-${artist.slug}`, query: '?fields=id%2Cowner%2Ctimestamp%2Cmedia_type' },
    { edge: 'insights', token: `Bearer ${TOKEN}-${artist.slug}`, query: '?metric=views%2Creach%2Cshares%2Csaved%2Creels_skip_rate' },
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
await seal(VLADIMIR, { expires_at: Date.now() - 1 });
await refused([409, 'instagram_reconnect_required'], VLADIMIR);
await seal(VLADIMIR);

// Another account's Reel: insights are never requested.
assert.deepEqual(await call(VLADIMIR, { mediaId: KRISTINA.reel }), { status: 404, body: { error: 'instagram_reel_not_found' } });
assert.deepEqual(graph.map(({ edge }) => edge), ['media']);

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

// Schedule: off without both flags, exact ages, artist-bound, unproven posts never saved.
const now = Date.parse('2026-12-31T12:00:00Z');
const post = (artist, hours, captured_hours = []) => ({
  artist_id: artist.id, media_id: artist.reel, published_at: new Date(now - hours * day / 24).toISOString(), captured_hours,
});
let posts = [];
let saved = [];
const db = { rpc: async (name, args) => {
  if (name === 'service_list_due_reel_insights') return posts;
  if (name === 'service_list_instagram_maintenance_targets') {
    return ARTISTS.map((artist) => ({ artist_id: artist.id, integration_key: `${artist.slug}-instagram`, instagram_user_id: artist.account }));
  }
  assert.equal(name, 'service_record_reel_insights');
  saved.push([args.p_artist_id, args.p_media_id, args.p_age_hours, args.p_bundle.media.owner.id]);
  return null;
} };
const both = { INSTAGRAM_INSIGHTS_ENABLED: 'true', INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED: 'true' };
const tick = (flags = both) => {
  graph = [];
  saved = [];
  return __testing.runInsightsSchedule({ ...env, ...flags }, db, globalThis.fetch, now);
};
const log = console.log;
console.log = () => {};
posts = [post(VLADIMIR, 24.1), post(KRISTINA, 169)];
for (const flag of Object.keys(both)) assert.equal(await tick({ ...both, [flag]: 'false' }), null);
assert.deepEqual([graph, saved], [[], []]);
posts = [post(VLADIMIR, 24.1)];
assert.deepEqual(await tick(), { due: 1, saved: 0, empty: 0, failed: 1, codes: ['instagram_reel_unverified'] });
assert.deepEqual(saved, [], 'a generic VIDEO is never stored');
reply = {};
posts = [post(VLADIMIR, 24.1), post(KRISTINA, 169)];
assert.equal((await tick()).saved, 2);
assert.deepEqual(saved, [
  [VLADIMIR.id, VLADIMIR.reel, 24, VLADIMIR.account],
  [KRISTINA.id, KRISTINA.reel, 168, KRISTINA.account],
]);
posts = [post(VLADIMIR, 23.9), post(VLADIMIR, 50), post(VLADIMIR, 74.1), post(KRISTINA, 72.5, [24, 72])];
assert.equal((await tick()).due, 0, 'too early, between ages, too late, already read');
// The real client refuses the RPCs until their migration and allow-list entry exist.
assert.equal(await __testing.runInsightsSchedule({ ...env, ...both }, null, globalThis.fetch, now), null);
console.log = log;
assert.deepEqual(writes, [], 'the token vault is never written');
console.warn = warn;
console.log('instagram reel insights: ok');
