#!/usr/bin/env node
// Reels Lab in the connector: packages, separate consent, audio metadata and
// Trial Reels that are never sent twice. Everything is synthetic; the database
// rules themselves are tested in specs/reel-batches/candidate-test.sql.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../workers/instagram-production-entry.js';
import { __testing } from '../workers/instagram-production.js';
import { __testing as supabase } from '../workers/lib/instagram-supabase.js';
import { deleteToken, messagingAnchor, sealToken } from '../workers/lib/instagram.js';
import { handleReelLab, runReelPublishing } from '../workers/lib/reel-lab.js';
import { storePublishingToken, trialContainer } from '../workers/lib/reel-lab-meta.js';

const KEY = 'A'.repeat(43);
const artist = { id: 'a1111111-1111-4111-8111-111111111111', slug: 'vladimir', account: '17841400000000001' };
const other = { id: 'a2222222-2222-4222-8222-222222222222', slug: 'kristina', account: '17841400000000002' };
const PROFILE = 'c1111111-1111-4111-8111-111111111111';
const ITEM = 'd1111111-1111-4111-8111-111111111111';
const ATTEMPT = 'f1111111-1111-4111-8111-111111111111';
const BATCH = 'e1111111-1111-4111-8111-111111111111';
const sha = (value) => createHash('sha256').update(value).digest('hex');
const kv = (store) => ({ get: async (k) => store.get(k) ?? null, put: async (k, v) => void store.set(k, v), delete: async (k) => void store.delete(k) });
const vault = new Map();
const states = new Map();
const base = {
  SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co', SUPABASE_SECRET_KEY: 'synthetic-storage-key',
  INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY, INSTAGRAM_OAUTH_STATE: kv(states), INSTAGRAM_OAUTH_TOKENS: kv(vault),
};
const lab = { ...base, INSTAGRAM_REELS_LAB_ENABLED: 'true' };
const full = { ...lab, INSTAGRAM_REELS_PUBLISHING_ENABLED: 'true', FACEBOOK_LOGIN_APP_ID: '123456789',
  FACEBOOK_LOGIN_APP_SECRET: 'synthetic-facebook-secret', FACEBOOK_LOGIN_CONFIG_ID: '987654321' };
const messaging = (who) => ({ v: 1, artist_id: who.id, integration_key: `${who.slug}-instagram`, instagram_user_id: who.account,
  access_token: `synthetic-messaging-${who.slug}`, expires_at: Date.now() + 30 * 86400_000 });
for (const who of [artist, other]) vault.set(`instagram:token:${who.id}`, await sealToken(messaging(who), KEY));
const messagingBefore = vault.get(`instagram:token:${artist.id}`);

// Database stub: remembers calls, answers from `rpcs`.
let calls = [];
let rpcs = {};
const db = {
  verifyUser: async () => ({ id: PROFILE }),
  rpc: async (name, args) => {
    calls.push([name, args]);
    if (name === 'service_authorize_instagram_connection') {
      const who = [artist, other].find(({ id }) => id === args.p_artist_id);
      return [{ artist_id: who.id, artist_slug: who.slug, integration_key: `${who.slug}-instagram`, instagram_user_id: who.account, is_enabled: true }];
    }
    const answer = rpcs[name];
    return typeof answer === 'function' ? answer(args) : answer ?? null;
  },
};
const named = (name) => calls.filter(([called]) => called === name).map(([, args]) => args);

// Meta and Storage stub: first matching route answers.
let sent = [];
let routes = [];
const answer = (body, status = 200) => () => new Response(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), { status });
const net = async (input, init = {}) => {
  const url = new URL(input);
  const method = init.method ?? 'GET';
  sent.push({ method, url, token: init.headers?.Authorization, body: init.body });
  const route = routes.find(([m, part]) => m === method && url.href.includes(part));
  assert.ok(route, `unexpected request ${method} ${url.origin}${url.pathname}`);
  return route[2](url, init);
};
async function request(method, input, { env = lab, path = '/v1/reels/lab' } = {}) {
  calls = []; sent = [];
  const url = new URL(`https://instagram.vishartattoo.com${path}`);
  if (method === 'GET') for (const [k, v] of Object.entries(input)) url.searchParams.set(k, v);
  const response = await handleReelLab(new Request(url, {
    method, headers: { authorization: 'Bearer synthetic.session.token-abcdefgh', 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: JSON.stringify({ artist_id: artist.id, ...input }) } : {}),
  }), url, env, db, __testing.REEL_LAB_DEPS, net);
  return [response.status, await response.json()];
}

// Off means absent, on the real entry point too, and the draft's RPCs are not admitted yet.
assert.deepEqual(await request('GET', { artist_id: artist.id }, { env: base }), [404, { error: 'not_found' }]);
assert.equal(await runReelPublishing(base, db, net), null);
assert.equal([...supabase.BACKEND_RPCS].filter((name) => /reel_(batch|publication)/.test(name)).length, 0);
const preflight = await worker.fetch(new Request('https://instagram.vishartattoo.com/v1/reels/lab', { method: 'OPTIONS',
  headers: { origin: 'https://crm.vishartattoo.com', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } }), {}, {});
assert.equal(preflight.status, 204);

// Import: five files of this artist, identity derived again.
const videos = [1, 2, 3, 4, 5].map((n) => ({ position: n, variant_id: sha(`v${n}`), render_sha256: sha(`file ${n}`), file: `${n}.mp4`,
  bytes: 6, duration_ms: 9000, style: 'reveal_first', tempo_bpm: 80, caption: `Подпись ${n}`, cover_ms: 0 }));
const pack = (profile, items) => ({ format: 'vishar-reels-package/1', profile, items,
  package_id: sha([profile, ...items.map((i) => `${i.variant_id} ${i.render_sha256}`)].join('\n')) });
rpcs.service_import_reel_batch = BATCH;
assert.deepEqual(await request('POST', { action: 'import', manifest: pack('vladimir', videos) }), [200, { batch_id: BATCH }]);
assert.equal(named('service_import_reel_batch')[0].p_items.length, 5);
for (const bad of [pack('kristina', videos), pack('vladimir', videos.slice(1)), { ...pack('vladimir', videos), package_id: sha('x') },
  pack('vladimir', [videos[0], ...videos.slice(0, 4).map((v, i) => ({ ...v, position: i + 2 }))])]) {
  assert.deepEqual(await request('POST', { action: 'import', manifest: bad }), [400, { error: 'invalid_reel_request' }]);
  assert.equal(named('service_import_reel_batch').length, 0);
}

// Upload: what is stored is measured; a different file is removed, not accepted.
const path = `artists/${artist.id}/${BATCH}/${ITEM}/${ATTEMPT}.mp4`;
const row = { id: ITEM, path, bytes: 6, render_sha256: sha('file 1'), verified_at: null, has_object: false, audio: null, upload_attempt: ATTEMPT, object_version: 'synthetic-version' };
rpcs.service_reel_batch_item = () => row;
routes = [['POST', '/object/upload/sign/', answer({ url: `/object/upload/sign/reel-packages/${path}?token=t` })],
  ['GET', '/object/authenticated/', answer('file 1')], ['DELETE', '/object/reel-packages/', answer({})]];
const upload = await request('POST', { action: 'upload', item_id: ITEM });
assert.equal(new URL(upload[1].upload_url).pathname, `/storage/v1/object/upload/sign/reel-packages/${path}`);
assert.deepEqual(await request('POST', { action: 'uploaded', item_id: ITEM, attempt_id: ATTEMPT }), [200, { uploaded: true }]);
routes[1][2] = answer('file X');
assert.deepEqual(await request('POST', { action: 'uploaded', item_id: ITEM, attempt_id: ATTEMPT }), [422, { error: 'reel_file_mismatch' }]);
assert.equal(named('service_reel_batch_item').at(-1).p_event, 'upload_rejected');
assert.equal(named('service_reel_batch_item').at(-1).p_attempt, ATTEMPT);
assert.equal(named('service_reel_batch_item').at(-1).p_object_version, 'synthetic-version');
assert.ok(sent.every(({method}) => method !== 'DELETE'));
assert.equal(upload[1].attempt_id, ATTEMPT);

// Without the separate consent: honest status, no audio, no approval, no request to Meta.
rpcs.service_list_reel_batches = [];
rpcs.service_reel_consent_binding = { integration_id: ITEM, integration_updated_at: '2027-01-01T12:00:00Z' };
rpcs.service_record_reel_consent = true;
const status = async (env) => (await request('GET', { artist_id: artist.id }, { env }))[1].publishing.status;
assert.equal(await status(lab), 'off');
assert.equal(await status({ ...full, FACEBOOK_LOGIN_APP_SECRET: '' }), 'app_not_configured');
assert.equal(await status(full), 'consent_needed');
const audio = (input, env = full) => request('GET', { artist_id: artist.id, type: 'music', ...input }, { env, path: '/v1/reels/audio' });
assert.deepEqual(await audio({}), [409, { error: 'reel_publishing_consent_missing' }]);
assert.deepEqual(await request('POST', { action: 'approve', batch_id: BATCH, revision: 1 }, { env: full }), [409, { error: 'reel_publishing_unavailable' }]);
assert.equal(sent.length + named('service_approve_reel_batch').length, 0);

// Consent: single-use state, exact permissions, exact account, messaging untouched.
async function consent({ account = artist.account, granted = ['instagram_basic', 'instagram_content_publish'] } = {}) {
  const [code, started] = await request('POST', { action: 'consent' }, { env: full });
  assert.equal(code, 200);
  const authorize = new URL(started.authorize_url);
  assert.equal(authorize.searchParams.get('config_id'), '987654321');
  routes = [['GET', '/oauth/access_token', answer({ access_token: 'synthetic-facebook-user-token', expires_in: 5184000 })],
    ['GET', '/me/permissions', answer({ data: granted.map((permission) => ({ permission, status: 'granted' })) })],
    ['GET', '/me/accounts', answer({ data: [{ instagram_business_account: { id: account } }] })]];
  const url = new URL(authorize.searchParams.get('redirect_uri'));
  url.searchParams.set('state', authorize.searchParams.get('state'));
  url.searchParams.set('code', 'synthetic-code');
  const visit = async () => (await handleReelLab(new Request(url), url, full, db, __testing.REEL_LAB_DEPS, net)).status;
  const first = await visit();
  assert.equal(await visit(), 400); // the state was consumed
  return first;
}
assert.equal(await consent({ account: other.account }), 400);
assert.equal(await consent({ granted: ['instagram_basic'] }), 400);
assert.equal(await status(full), 'consent_needed');
assert.equal(await consent(), 200);
assert.equal(await status(full), 'consented');
assert.equal((await request('GET', { artist_id: other.id }, { env: full }))[1].publishing.status, 'consent_needed');
assert.equal(vault.get(`instagram:token:${artist.id}`), messagingBefore);

// Audio: Meta's order, metadata only, never the file link.
routes = [['GET', '/ig_audio', answer({ audio: [
  { audio_id: '587784541076604', title: 'Birthday Wish', display_artist: 'Shuba', duration_in_ms: 153760, audio_type: 'music',
    download_url: 'https://scontent.example/file', on_platform_audio_preview_link: 'https://www.instagram.com/reels/audio/1/' },
  { audio_id: '587784541076614', title: 'No preview', duration_in_ms: 5000, on_platform_audio_preview_link: 'https://evil.example/' }, {}] })]];
const [, found] = await audio({});
assert.deepEqual(found.tracks.map((t) => [t.audio_id, t.duration_ms, t.preview_url]), [
  ['587784541076604', 153760, 'https://www.instagram.com/reels/audio/1/'], ['587784541076614', 5000, null]]);
assert.ok(!JSON.stringify(found).includes('scontent') && found.trending === true);
assert.equal(sent[0].url.origin, 'https://graph.facebook.com');
assert.equal(sent[0].url.searchParams.get('user_id'), artist.account);
assert.equal(sent[0].token, 'Bearer synthetic-facebook-user-token');

// Save: the browser names a track, Meta supplies what is stored about it.
routes = [['GET', '/587784541076604', answer({ audio_id: '587784541076604', title: 'From Meta', duration_in_ms: 153760 })]];
rpcs.service_save_reel_batch = 2;
const edit = { id: ITEM, caption: 'Подпись', cover_ms: 10, scheduled_at: '2027-02-01T18:00:00Z', audio: { source: 'library', audio_id: '587784541076604', title: 'Invented' } };
assert.deepEqual(await request('POST', { action: 'save', batch_id: BATCH, revision: 1, items: [edit] }, { env: full }), [200, { revision: 2 }]);
assert.equal(named('service_save_reel_batch')[0].p_items[0].audio.title, 'From Meta');
rpcs.service_approve_reel_batch = () => { throw Object.assign(new Error('x'), { pgcode: '23P01' }); };
assert.deepEqual(await request('POST', { action: 'approve', batch_id: BATCH, revision: 2 }, { env: full }), [409, { error: 'reel_schedule_too_close' }]);

// Publishing. Each run claims one job and returns the recorded events.
assert.throws(() => trialContainer({ audio: { source: 'manual', title: 'x' } }));
const consentIdentity = named('service_approve_reel_batch').at(-1);
const job = { connection_anchor: consentIdentity.p_connection_anchor, consent_anchor: consentIdentity.p_consent_anchor,
  cleanup_paths: [path], claim_token: ITEM, item_id: ITEM, artist_id: artist.id, integration_key: 'vladimir-instagram', instagram_user_id: artist.account,
  path, caption: 'Подпись', cover_ms: 10, audio: { source: 'library', audio_id: '587784541076604' }, container_id: '17900000000000001',
  media_id: null, publish_started_at: '2027-01-02T10:00:00Z' };
const sign = ['POST', '/object/sign/', answer({ signedURL: `/object/sign/reel-packages/${path}?token=t` })];
const mediaRead = ['GET', '/18000000000000001?', answer({ id: '18000000000000001', timestamp: '2027-01-02T10:00:05+0000', media_product_type: 'REELS' })];
const container = (...codes) => ['GET', 'fields=status_code', () => answer({ status_code: codes.length > 1 ? codes.shift() : codes[0] })()];
async function tick(state, list, { env = full, who = {} } = {}) {
  calls = []; sent = []; routes = list;
  rpcs.service_claim_reel_publications = [{ ...job, state, ...who }];
  await runReelPublishing(env, db, net);
  return named('service_record_reel_publication').map((a) => (a.p_value ? [a.p_event, a.p_value] : [a.p_event]));
}
const publishes = () => sent.filter(({ url }) => url.pathname.endsWith('/media_publish')).length;
const create = (reply) => [sign, ['POST', `/${artist.account}/media`, reply]];

assert.deepEqual(await tick('scheduled', create(answer({ id: '17900000000000001' }))), [['container', '17900000000000001']]);
const posted = JSON.parse(sent.at(-1).body);
assert.deepEqual(posted.trial_params, { graduation_strategy: 'MANUAL' });
assert.deepEqual(posted.audio_configuration, { audio_id: '587784541076604', audio_volume: 100 });
assert.ok(posted.media_type === 'REELS' && posted.thumb_offset === 10 && !('share_to_feed' in posted));
// A refused Trial Reel fails; it is not retried as an ordinary one.
assert.deepEqual(await tick('scheduled', create(answer({ error: { code: 100 } }, 400))), [['failed', 'reel_meta_refused']]);
assert.equal(sent.filter(({ url }) => url.pathname.endsWith('/media')).length, 1);
assert.deepEqual(await tick('scheduled', create(answer('down', 500))), [['wait', 'reel_meta_unreachable']]);
assert.deepEqual(await tick('container', [container('IN_PROGRESS')]), [['wait', 'container_processing']]);

const publish = (reply) => ['POST', '/media_publish', reply];
assert.deepEqual(await tick('container', [container('FINISHED'), publish(answer({ id: '18000000000000001' })), mediaRead]),
  [['begin'], ['media', '18000000000000001'], ['confirmed', '2027-01-02T10:00:05.000Z']]);
assert.equal(publishes(), 1);
// Timeout, 5xx, an empty 200, or a refusal the container contradicts: unknown, one call only.
for (const reply of [() => { throw new Error('timeout'); }, answer('x', 502), answer({}), answer({ error: { code: 2 } }, 400)]) {
  assert.deepEqual(await tick('container', [container('FINISHED'), publish(reply)]), [['begin'], ['unknown']]);
  assert.equal(publishes(), 1);
}
assert.deepEqual(await tick('container', [container('FINISHED', 'PUBLISHED'), publish(answer({ error: { code: 100 } }, 400))]), [['begin'], ['unknown']]);
assert.deepEqual(await tick('container', [container('FINISHED'), publish(answer({ error: { code: 100 } }, 400))]), [['begin'], ['failed', 'reel_meta_refused']]);
// Unknown is only read: one exact match is accepted, two are not.
const post = (id) => ({ id, caption: 'Подпись', timestamp: '2027-01-02T10:00:05+0000', media_product_type: 'REELS' });
const recent = (...rows) => ['GET', `/${artist.account}/media?`, answer({ data: rows })];
assert.deepEqual(await tick('unknown', [container('PUBLISHED'), recent(post('18000000000000001')), mediaRead]),
  [['media', '18000000000000001'], ['confirmed', '2027-01-02T10:00:05.000Z']]);
assert.deepEqual(await tick('unknown', [container('PUBLISHED'), recent(post('18000000000000001'), post('18000000000000002'))]), [['unknown']]);
assert.deepEqual(await tick('unknown', [container('FINISHED')]), [['unknown']]);
assert.deepEqual(await tick('unknown', [container('EXPIRED')]), [['failed', 'container_not_published']]);
assert.ok(sent.every(({ method }) => method === 'GET'));
// The other artist's job cannot use this consent.
assert.deepEqual(await tick('container', [], { who: { artist_id: other.id, integration_key: 'kristina-instagram', instagram_user_id: other.account } }),
  [['wait', 'reel_publishing_consent_missing']]);
// With publishing off only closing and cleaning are asked for.
assert.deepEqual(await tick('cancelled', [['DELETE', '/object/reel-packages/', answer({})]], { env: lab }), [['cleaned']]);
assert.deepEqual(named('service_claim_reel_publications'), [{ p_limit: 3, p_publish: false }]);

// The exact same account can receive a new consent after the status read.
const beforeGrant = vault.get(`instagram:publishing-token:${artist.id}:${await messagingAnchor(messaging(artist))}`);
const rotatedStatus = ['GET', 'fields=status_code', async () => {
  await storePublishingToken(full, messaging(artist), { accessToken: 'synthetic-new-consent-token', expiresAt: Date.now() + 86400_000 });
  return answer({ status_code: 'FINISHED' })();
}];
assert.deepEqual(await tick('container', [rotatedStatus]), [['wait', 'reel_publishing_consent_missing']]);
assert.equal(publishes(), 0);
vault.set(`instagram:publishing-token:${artist.id}:${await messagingAnchor(messaging(artist))}`, beforeGrant);
// Disconnecting removes the consent of that connection.
await storePublishingToken(full, messaging(artist), { accessToken: 'synthetic-facebook-user-token', expiresAt: Date.now() + 86400_000 });
const key = `instagram:publishing-token:${artist.id}:${await messagingAnchor(messaging(artist))}`;
assert.ok(vault.has(key));
await deleteToken(full, artist.id);
assert.ok(!vault.has(key));
console.log('PASS reel lab: packages, consent, audio metadata, trial-only publishing without repeats');
