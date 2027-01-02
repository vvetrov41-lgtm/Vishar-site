#!/usr/bin/env node
//
// Instagram connector tests: token custody, OAuth onboarding, outbound
// delivery and the shared communications drain.
//
// Every credential, account and message here is synthetic. Nothing contacts
// Meta or Supabase.
//
// The properties under test are the ones the CRM depends on being true:
// the browser cannot choose an artist, a provider account or a recipient; a
// token never leaves the connector; and Meta's messaging window is reported
// as an explicit state rather than retried into a wall.

import { accountHash, legacyRpcName } from './legacy-rpc-name.mjs';
import assert from 'node:assert/strict';
import {
  INSTAGRAM_SCOPES,
  InstagramError,
  authorizationUrl,
  loadToken,
  openToken,
  sealToken,
  sendInstagramMessage,
  storeToken,
} from '../workers/lib/instagram.js';
import {
  CommunicationsDrainError,
  drainCommunicationOutbox,
  validateClaimedJob,
  validateRoute,
} from '../workers/lib/communications-drain.js';
import {
  __testing as supabaseTesting,
  createInstagramSupabase,
} from '../workers/lib/instagram-supabase.js';
import worker, { __testing as workerTesting, enrichInstagramParticipants } from '../workers/instagram-production.js';

let passes = 0;
let failures = 0;

async function test(name, run) {
  try {
    await run();
    passes += 1;
  } catch (error) {
    failures += 1;
    console.error(`FAIL: ${name}`);
    console.error(error);
  }
}

const V_ARTIST = 'a1111111-1111-4111-8111-111111111111';
const K_ARTIST = 'a2222222-2222-4222-8222-222222222222';
const V_ACCOUNT = '17841400000000001';
const K_ACCOUNT = '17841400000000002';
const APP_SCOPED_USER = '10200000000000001';
const RECIPIENT = '9876543210001';
const OUTBOX_ID = 'b1111111-1111-4111-8111-111111111111';
const MESSAGE_ID = 'b2222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = 'b3333333-3333-4333-8333-333333333333';
// 32 zero bytes, base64url. Synthetic: this is not a key for anything.
const ENCRYPTION_KEY = 'A'.repeat(43);
const SESSION = 'synthetic.session.token-abcdefghijklmnop';
const TEST_PROFILE = 'c1111111-1111-4111-8111-111111111111';
// Assembled at runtime so the repository secret scanner is never asked to tell
// a fabricated key from a real one.
const SYNTHETIC_SECRET_KEY = ['sb', 'secret', 'synthetic_value_for_tests'].join('_');
const SYNTHETIC_PUBLISHABLE_KEY = ['sb', 'publishable', 'synthetic_value_for_tests'].join('_');

function kvDouble(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
  };
}

function env(overrides = {}) {
  return {
    VISHAR_ENVIRONMENT: 'production',
    SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
    SUPABASE_SECRET_KEY: SYNTHETIC_SECRET_KEY,
    SUPABASE_PUBLISHABLE_KEY: SYNTHETIC_PUBLISHABLE_KEY,
    INSTAGRAM_APP_ID: '123456789012345',
    INSTAGRAM_APP_SECRET: 'synthetic-instagram-app-secret',
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: 'synthetic-instagram-verify-token',
    INSTAGRAM_OAUTH_ENABLED: 'true',
    INSTAGRAM_OAUTH_STATE: kvDouble(),
    INSTAGRAM_OAUTH_TOKENS: kvDouble(),
    ...overrides,
  };
}

function tokenRecord(overrides = {}) {
  return {
    artist_id: V_ARTIST,
    integration_key: 'vladimir-instagram',
    instagram_user_id: V_ACCOUNT,
    access_token: 'synthetic-long-lived-token',
    expires_at: Date.now() + 50 * 24 * 60 * 60 * 1000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Token custody
// ---------------------------------------------------------------------------

await test('a sealed token round-trips and is not readable as plaintext', async () => {
  const sealed = await sealToken({ ...tokenRecord(), v: 1 }, ENCRYPTION_KEY);
  assert.ok(sealed.startsWith('v1.'));
  assert.ok(!sealed.includes('synthetic-long-lived-token'));
  const opened = await openToken(sealed, ENCRYPTION_KEY);
  assert.equal(opened.access_token, 'synthetic-long-lived-token');
  assert.equal(opened.instagram_user_id, V_ACCOUNT);
});

await test('a tampered envelope is refused', async () => {
  const sealed = await sealToken({ ...tokenRecord(), v: 1 }, ENCRYPTION_KEY);
  const parts = sealed.split('.');
  // Alter a significant base64url digit, never a possibly identical suffix.
  const ciphertext = parts[2];
  const changed = `${ciphertext[0] === 'A' ? 'B' : 'A'}${ciphertext.slice(1)}`;
  assert.notDeepEqual(Buffer.from(changed, 'base64url'), Buffer.from(ciphertext, 'base64url'));
  const tampered = `${parts[0]}.${parts[1]}.${changed}`;
  await assert.rejects(() => openToken(tampered, ENCRYPTION_KEY), InstagramError);
});

await test('an envelope sealed under a different key is refused', async () => {
  const sealed = await sealToken({ ...tokenRecord(), v: 1 }, ENCRYPTION_KEY);
  await assert.rejects(() => openToken(sealed, 'B'.repeat(43)), InstagramError);
});

await test('a token stored for one artist cannot be loaded as another', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const loaded = await loadToken(environment, V_ARTIST);
  assert.equal(loaded.artist_id, V_ARTIST);
  await assert.rejects(() => loadToken(environment, K_ARTIST), InstagramError);
});

await test('the token store keys are namespaced per artist', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  assert.deepEqual([...environment.INSTAGRAM_OAUTH_TOKENS.store.keys()], [
    `instagram:token:${V_ARTIST}`,
  ]);
});

// ---------------------------------------------------------------------------
// Authorization URL
// ---------------------------------------------------------------------------

await test('the authorization URL uses the documented Instagram Login endpoint', () => {
  const url = new URL(authorizationUrl({
    clientId: '123456789012345',
    redirectUri: workerTesting.REDIRECT_URI,
    state: 'A'.repeat(43),
  }));
  assert.equal(url.origin, 'https://www.instagram.com');
  assert.equal(url.pathname, '/oauth/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('force_reauth'), 'true');
  assert.equal(url.searchParams.has('force_authentication'), false);
  assert.equal(url.searchParams.get('scope'), INSTAGRAM_SCOPES.join(','));
  assert.equal(url.searchParams.get('redirect_uri'), workerTesting.REDIRECT_URI);
});

await test('mobile OAuth requires fresh professional-account authentication', () => {
  const url = new URL(authorizationUrl({
    clientId: '123456789012345',
    redirectUri: workerTesting.REDIRECT_URI,
    state: 'B'.repeat(43),
  }));
  assert.equal(url.searchParams.get('force_reauth'), 'true');
  assert.equal(url.searchParams.get('state'), 'B'.repeat(43));
});

await test('only the scopes this CRM needs are requested', () => {
  assert.deepEqual(INSTAGRAM_SCOPES, [
    'instagram_business_basic',
    'instagram_business_manage_messages',
  ]);
});

// ---------------------------------------------------------------------------
// Configuration gate
// ---------------------------------------------------------------------------

await test('a partially configured connector serves nothing', async () => {
  for (const missing of [
    'INSTAGRAM_APP_SECRET',
    'INSTAGRAM_TOKEN_ENCRYPTION_KEY',
    'INSTAGRAM_WEBHOOK_VERIFY_TOKEN',
    'SUPABASE_SECRET_KEY',
    'SUPABASE_PUBLISHABLE_KEY',
    'INSTAGRAM_OAUTH_TOKENS',
  ]) {
    const environment = env({ [missing]: undefined });
    assert.equal(workerTesting.configured(environment), false, missing);
    const response = await worker.fetch(
      new Request('https://instagram.vishartattoo.com/webhook?hub.mode=subscribe'),
      environment,
    );
    assert.equal(response.status, 404, missing);
  }
});

await test('a staging-shaped environment is refused', () => {
  assert.equal(
    workerTesting.configured(env({ SUPABASE_URL: 'https://gwaliusblwrzisrwnsvs.supabase.co' })),
    false,
  );
  assert.equal(workerTesting.configured(env({ VISHAR_ENVIRONMENT: 'staging' })), false);
});

await test('a secret-shaped value cannot be deployed as the Instagram app id', () => {
  assert.equal(
    workerTesting.configured(env({
      INSTAGRAM_APP_ID: 'a'.repeat(32),
    })),
    false,
  );
});

await test('the backend key must be safe to place in an HTTP header', () => {
  assert.equal(supabaseTesting.SECRET_KEY.test(SYNTHETIC_SECRET_KEY), true);
  assert.equal(supabaseTesting.SECRET_KEY.test(`${SYNTHETIC_SECRET_KEY}\nsecond-line`), false);
  assert.equal(supabaseTesting.SECRET_KEY.test('sb_secret_too-short'), false);
  assert.equal(
    workerTesting.configured(env({
      SUPABASE_SECRET_KEY: `${SYNTHETIC_SECRET_KEY}\nsecond-line`,
    })),
    false,
  );
});

await test('the Auth key must be a header-safe publishable key', () => {
  assert.equal(supabaseTesting.PUBLISHABLE_KEY.test(SYNTHETIC_PUBLISHABLE_KEY), true);
  assert.equal(supabaseTesting.PUBLISHABLE_KEY.test(`${SYNTHETIC_PUBLISHABLE_KEY}\nsecond-line`), false);
  assert.equal(supabaseTesting.PUBLISHABLE_KEY.test('sb_publishable_too-short'), false);
  assert.equal(
    workerTesting.configured(env({
      SUPABASE_PUBLISHABLE_KEY: `${SYNTHETIC_PUBLISHABLE_KEY}\nsecond-line`,
    })),
    false,
  );
});

await test('session Auth uses the publishable key while backend RPC keeps the secret key', async () => {
  const calls = [];
  const db = createInstagramSupabase(env(), async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) {
      return Response.json({ message: 'synthetic invalid session' }, { status: 401 });
    }
    return Response.json({ ok: true });
  });

  await assert.rejects(
    () => db.verifyUser(SESSION),
    (error) => error.code === 'instagram_session_invalid',
  );
  await db.rpc('service_authorize_instagram_connection', {
    p_profile_id: TEST_PROFILE,
    p_artist_id: V_ARTIST,
  });

  assert.equal(calls[0].init.headers.apikey, SYNTHETIC_PUBLISHABLE_KEY);
  assert.notEqual(calls[0].init.headers.apikey, SYNTHETIC_SECRET_KEY);
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[1].init.headers.apikey, SYNTHETIC_SECRET_KEY);
  assert.equal(calls[1].init.redirect, undefined);
});

await test('a stray 401 on a backend RPC is retried once, like the shared Supabase client', async () => {
  const calls = [];
  const statuses = [401, 200];
  const db = createInstagramSupabase(env(), async (url, init) => {
    calls.push({ url, init });
    const status = statuses.shift();
    return status === 200
      ? Response.json([{ ok: true }])
      : Response.json({ message: 'synthetic invalid key' }, { status });
  });
  const result = await db.rpc('service_list_instagram_maintenance_targets', {});
  assert.deepEqual(result, [{ ok: true }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.headers.apikey, SYNTHETIC_SECRET_KEY);
});

await test('a repeated 401 and other failures are not retried again', async () => {
  let count = 0;
  const unauthorised = createInstagramSupabase(env(), async () => {
    count += 1;
    return Response.json({ message: 'synthetic invalid key' }, { status: 401 });
  });
  await assert.rejects(
    () => unauthorised.rpc('service_list_instagram_maintenance_targets', {}),
    (error) => error.code === 'instagram_rpc_failed' && error.status === 401,
  );
  assert.equal(count, 2);

  let rejected = 0;
  const failing = createInstagramSupabase(env(), async () => {
    rejected += 1;
    return Response.json({ code: 'P0001', message: 'synthetic' }, { status: 400 });
  });
  await assert.rejects(() => failing.rpc('service_list_instagram_maintenance_targets', {}));
  assert.equal(rejected, 1);
});

await test('session verification distinguishes a fetch failure before Supabase responds', async () => {
  await assert.rejects(
    () => supabaseTesting.verifySession(
      'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
      SYNTHETIC_PUBLISHABLE_KEY,
      SESSION,
      async () => { throw new TypeError('synthetic fetch failure'); },
    ),
    (error) => error.code === 'instagram_session_verification_request_failed'
      && error.status === null,
  );
});

await test('session verification preserves a safe unexpected upstream status', async () => {
  await assert.rejects(
    () => supabaseTesting.verifySession(
      'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
      SYNTHETIC_PUBLISHABLE_KEY,
      SESSION,
      async () => Response.json({ message: 'synthetic upstream failure' }, { status: 502 }),
    ),
    (error) => error.code === 'instagram_session_verification_upstream_failed'
      && error.status === 502,
  );
});

await test('session verification rejects a successful response without a user id', async () => {
  await assert.rejects(
    () => supabaseTesting.verifySession(
      'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
      SYNTHETIC_PUBLISHABLE_KEY,
      SESSION,
      async () => Response.json({}),
    ),
    (error) => error.code === 'instagram_session_verification_response_invalid'
      && error.status === 200,
  );
});

await test('session verification keeps an Auth rejection as an expired session', async () => {
  await assert.rejects(
    () => supabaseTesting.verifySession(
      'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
      SYNTHETIC_PUBLISHABLE_KEY,
      SESSION,
      async (_url, init) => {
        assert.equal(init.headers.apikey, SYNTHETIC_PUBLISHABLE_KEY);
        assert.equal(init.headers.authorization, `Bearer ${SESSION}`);
        assert.equal(init.redirect, 'manual');
        return Response.json({ message: 'synthetic invalid session' }, { status: 401 });
      },
    ),
    (error) => error.code === 'instagram_session_invalid' && error.status === 401,
  );
});

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

function dbDouble({
  authorize = null,
  session = 'allow',
  throwOn = null,
  verifyErrorCode = 'instagram_session_verification_request_failed',
  verifyStatus = null,
  calls = [],
} = {}) {
  return {
    calls,
    async verifyUser(bearer) {
      calls.push({ name: 'verifyUser', bearer });
      if (throwOn === 'verifyUser') {
        const error = new Error(verifyErrorCode);
        error.code = verifyErrorCode;
        error.status = verifyStatus;
        throw error;
      }
      if (session === 'deny') {
        const error = new Error('instagram_session_invalid');
        error.code = 'instagram_session_invalid';
        error.status = 401;
        throw error;
      }
      return { id: TEST_PROFILE };
    },
    async rpc(name, args) { name = legacyRpcName(name, args, 'instagram');
      calls.push({ name, args });
      if (throwOn === name) {
        const error = new Error('synthetic_rpc_failure');
        error.code = 'instagram_rpc_unavailable';
        throw error;
      }
      if (name === 'service_authorize_instagram_connection') {
        if (authorize === 'deny') {
          const error = new Error('instagram_permission_denied');
          error.code = 'instagram_permission_denied';
          error.pgcode = '42501';
          error.status = 403;
          throw error;
        }
        return [authorize ?? {
          artist_id: args.p_artist_id,
          artist_slug: args.p_artist_id === K_ARTIST ? 'kristina' : 'vladimir',
          integration_key: args.p_artist_id === K_ARTIST ? 'kristina-instagram' : 'vladimir-instagram',
          instagram_user_id: null,
          is_enabled: false,
        }];
      }
      return { ok: true };
    },
  };
}

async function startConnection(body, { environment = env(), db = dbDouble(), auth = SESSION } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = `Bearer ${auth}`;
  const request = new Request('https://instagram.vishartattoo.com/v1/connections/start', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const url = new URL(request.url);
  return { response: await workerTesting.startConnection(request, url, environment, db), db, environment };
}

await test('starting a connection requires an operator session', async () => {
  const { response } = await startConnection({ artist_id: V_ARTIST }, { auth: null });
  assert.equal(response.status, 401);
});

await test('starting a connection verifies the CRM session before authorizing its artist', async () => {
  const { response, db, environment } = await startConnection({ artist_id: V_ARTIST });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.ok(payload.authorize_url.startsWith('https://www.instagram.com/oauth/authorize'));
  assert.equal(new URL(payload.authorize_url).searchParams.get('force_reauth'), 'true');

  const verified = db.calls.find((call) => call.name === 'verifyUser');
  assert.equal(verified.bearer, SESSION);
  const authorised = db.calls.find((call) => call.name === 'service_authorize_instagram_connection');
  assert.equal(authorised.args.p_profile_id, TEST_PROFILE);
  assert.equal(authorised.args.p_artist_id, V_ARTIST);
  assert.ok(db.calls.indexOf(verified) < db.calls.indexOf(authorised));

  // The state is bound to the artist the database returned, not to anything
  // the browser said beyond naming the artist.
  const [stateValue] = [...environment.INSTAGRAM_OAUTH_STATE.store.values()];
  const state = JSON.parse(stateValue);
  assert.equal(state.artist_id, V_ARTIST);
  assert.equal(state.integration_key, 'vladimir-instagram');
});

await test('an operator without integration rights is refused', async () => {
  const { response } = await startConnection(
    { artist_id: K_ARTIST },
    { db: dbDouble({ authorize: 'deny' }) },
  );
  assert.equal(response.status, 403);
});

await test('an expired or invalid CRM session is a 401, not an artist permission error', async () => {
  const { response } = await startConnection(
    { artist_id: V_ARTIST },
    { db: dbDouble({ session: 'deny' }) },
  );
  assert.equal(response.status, 401);
});

await test('an authorization backend failure is unavailable, not a false 403', async () => {
  const { response } = await startConnection(
    { artist_id: V_ARTIST },
    { db: dbDouble({ throwOn: 'service_authorize_instagram_connection' }) },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'authorization_backend_unavailable' });
});

await test('a Supabase Auth request failure remains distinct from the scope RPC', async () => {
  const { response } = await startConnection(
    { artist_id: V_ARTIST },
    { db: dbDouble({ throwOn: 'verifyUser' }) },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'session_verification_request_failed' });
});

await test('an unexpected Supabase Auth status remains distinct from a fetch failure', async () => {
  const { response } = await startConnection(
    { artist_id: V_ARTIST },
    {
      db: dbDouble({
        throwOn: 'verifyUser',
        verifyErrorCode: 'instagram_session_verification_upstream_failed',
        verifyStatus: 502,
      }),
    },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'session_verification_upstream_failed' });
});

await test('an invalid Supabase Auth payload has its own safe failure category', async () => {
  const { response } = await startConnection(
    { artist_id: V_ARTIST },
    {
      db: dbDouble({
        throwOn: 'verifyUser',
        verifyErrorCode: 'instagram_session_verification_response_invalid',
        verifyStatus: 200,
      }),
    },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'session_verification_response_invalid' });
});

await test('a browser cannot smuggle its own integration selector', async () => {
  const { response, environment, db } = await startConnection({
    artist_id: V_ARTIST,
    profile_id: 'c2222222-2222-4222-8222-222222222222',
    integration_key: 'kristina-instagram',
    instagram_user_id: K_ACCOUNT,
  });
  assert.equal(response.status, 200);
  const [stateValue] = [...environment.INSTAGRAM_OAUTH_STATE.store.values()];
  assert.equal(JSON.parse(stateValue).integration_key, 'vladimir-instagram');
  const authorised = db.calls.find((call) => call.name === 'service_authorize_instagram_connection');
  assert.equal(authorised.args.p_profile_id, TEST_PROFILE);
});

await test('a malformed artist id is refused before any database call', async () => {
  const db = dbDouble();
  const { response } = await startConnection({ artist_id: 'not-a-uuid' }, { db });
  assert.equal(response.status, 400);
  assert.equal(db.calls.length, 0);
});

await test('the onboarding route is closed while the connector is disabled', async () => {
  const { response } = await startConnection(
    { artist_id: V_ARTIST },
    { environment: env({ INSTAGRAM_OAUTH_ENABLED: 'false' }) },
  );
  assert.equal(response.status, 404);
});

// ---------------------------------------------------------------------------
// OAuth callback
// ---------------------------------------------------------------------------

function metaFetchDouble({
  permissions = 'instagram_business_basic,instagram_business_manage_messages',
  account = V_ACCOUNT,
  appScopedUserId = APP_SCOPED_USER,
  username = 'vladimir.synthetic',
  wrappedTokenResponse = true,
} = {}) {
  return async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://api.instagram.com/oauth/access_token')) {
      const token = {
        access_token: 'synthetic-short-lived',
        user_id: appScopedUserId,
        permissions,
      };
      return new Response(JSON.stringify(wrappedTokenResponse ? { data: [token] } : token), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/access_token?') || url.includes('grant_type=ig_exchange_token')) {
      return new Response(JSON.stringify({
        access_token: 'synthetic-long-lived',
        expires_in: 60 * 24 * 60 * 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/me?') || url.endsWith('/me')) {
      return new Response(JSON.stringify({
        user_id: account,
        username,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
}

async function seedState(environment, overrides = {}) {
  const state = 'S'.repeat(43);
  await environment.INSTAGRAM_OAUTH_STATE.put(`instagram:state:${state}`, JSON.stringify({
    v: 1,
    artist_id: V_ARTIST,
    artist_slug: 'vladimir',
    integration_key: 'vladimir-instagram',
    created_at: Date.now(),
    ...overrides,
  }));
  return state;
}

async function callback(state, { environment = env(), db = dbDouble(), fetchImpl = metaFetchDouble() } = {}) {
  const request = new Request(
    `https://instagram.vishartattoo.com/oauth/instagram/callback?code=synthetic-code&state=${state}`,
  );
  const url = new URL(request.url);
  return {
    response: await workerTesting.oauthCallback(request, url, environment, db, fetchImpl),
    db,
    environment,
  };
}

await test('an official wrapped Business Login response binds the token-verified professional account', async () => {
  const environment = env();
  const state = await seedState(environment);
  const { response, db } = await callback(state, { environment });
  assert.equal(response.status, 200);

  const bind = db.calls.find((call) => call.name === 'service_set_instagram_integration');
  assert.equal(bind.args.p_artist_id, V_ARTIST);
  assert.equal(bind.args.p_integration_key, 'vladimir-instagram');
  assert.equal(bind.args.p_instagram_user_id, V_ACCOUNT);
  assert.notEqual(APP_SCOPED_USER, V_ACCOUNT);
  // No token ever reaches the database.
  assert.ok(!JSON.stringify(bind.args).includes('synthetic-long-lived'));

  const stored = await loadToken(environment, V_ARTIST);
  assert.equal(stored.access_token, 'synthetic-long-lived');

  const body = await response.text();
  assert.ok(!body.includes('synthetic-long-lived'));
});

await test('a legacy bare token response remains accepted', async () => {
  const environment = env();
  const state = await seedState(environment);
  const { response } = await callback(state, {
    environment,
    fetchImpl: metaFetchDouble({ wrappedTokenResponse: false }),
  });
  assert.equal(response.status, 200);
});

await test('a malformed wrapped token response fails with a safe diagnostic reference', async () => {
  const environment = env();
  const state = await seedState(environment);
  const fetchImpl = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://api.instagram.com/oauth/access_token')) {
      return Response.json({ data: [] });
    }
    return new Response('{}', { status: 404 });
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  let response;
  try {
    ({ response } = await callback(state, { environment, fetchImpl }));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(response.status, 400);
  const body = await response.text();
  assert.ok(body.includes('instagram_oauth_response_invalid'));
  assert.ok(!body.includes('synthetic-short-lived'));
});

await test('the callback identifies an unreachable authorization-code exchange without leaking credentials', async () => {
  const environment = env();
  const state = await seedState(environment);
  const fetchImpl = async () => {
    throw new TypeError('synthetic network failure containing synthetic-short-lived');
  };
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  let response;
  try {
    ({ response } = await callback(state, { environment, fetchImpl }));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(response.status, 400);
  const body = await response.text();
  assert.ok(body.includes('instagram_code_exchange_unreachable'));
  assert.ok(warnings.some((line) => line.includes('instagram_code_exchange_unreachable')));
  assert.ok(!body.includes('synthetic-short-lived'));
  assert.ok(!warnings.join('\n').includes('synthetic-short-lived'));
});

await test('the callback identifies an unreachable long-lived-token exchange', async () => {
  const environment = env();
  const state = await seedState(environment);
  const upstream = metaFetchDouble();
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('grant_type=ig_exchange_token')) throw new TypeError('synthetic network failure');
    return upstream(input, init);
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  let response;
  try {
    ({ response } = await callback(state, { environment, fetchImpl }));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(response.status, 400);
  assert.ok((await response.text()).includes('instagram_long_token_exchange_unreachable'));
  assert.equal(environment.INSTAGRAM_OAUTH_TOKENS.store.size, 0);
});

await test('the callback identifies an unreachable account verification request', async () => {
  const environment = env();
  const state = await seedState(environment);
  const upstream = metaFetchDouble();
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('/me?') || url.endsWith('/me')) throw new TypeError('synthetic network failure');
    return upstream(input, init);
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  let response;
  try {
    ({ response } = await callback(state, { environment, fetchImpl }));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(response.status, 400);
  assert.ok((await response.text()).includes('instagram_account_verification_unreachable'));
  assert.equal(environment.INSTAGRAM_OAUTH_TOKENS.store.size, 0);
});

await test('an unexpected Meta redirect is reported without following it', async () => {
  const environment = env();
  const state = await seedState(environment);
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return new Response(null, {
      status: 302,
      headers: { location: 'https://unexpected.invalid/secret-path' },
    });
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  let response;
  try {
    ({ response } = await callback(state, { environment, fetchImpl }));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(response.status, 400);
  const body = await response.text();
  assert.ok(body.includes('instagram_code_exchange_redirected'));
  assert.ok(!body.includes('unexpected.invalid'));
  assert.equal(requests, 1);
});

await test('the state is single use', async () => {
  const environment = env();
  const state = await seedState(environment);
  await callback(state, { environment });
  const { response } = await callback(state, { environment });
  assert.equal(response.status, 400);
});

await test('an unknown state is refused', async () => {
  const { response } = await callback('Z'.repeat(43));
  assert.equal(response.status, 400);
});

await test('an expired state is refused', async () => {
  const environment = env();
  const state = await seedState(environment, { created_at: Date.now() - 3_600_000 });
  const { response } = await callback(state, { environment });
  assert.equal(response.status, 400);
});

await test('a connection without messaging permission is refused', async () => {
  const environment = env();
  const state = await seedState(environment);
  const { response, db } = await callback(state, {
    environment,
    fetchImpl: metaFetchDouble({ permissions: ['instagram_business_basic'] }),
  });
  assert.equal(response.status, 403);
  assert.ok(!db.calls.some((call) => call.name === 'service_set_instagram_integration'));
  assert.equal(environment.INSTAGRAM_OAUTH_TOKENS.store.size, 0);
});

await test('the App-scoped code-exchange ID is not mistaken for the webhook account ID', async () => {
  const environment = env();
  const state = await seedState(environment);
  const { response, db } = await callback(state, {
    environment,
    fetchImpl: metaFetchDouble({ appScopedUserId: K_ACCOUNT, account: V_ACCOUNT }),
  });
  assert.equal(response.status, 200);
  const bind = db.calls.find((call) => call.name === 'service_set_instagram_integration');
  assert.equal(bind.args.p_instagram_user_id, V_ACCOUNT);
  const stored = await loadToken(environment, V_ARTIST);
  assert.equal(stored.instagram_user_id, V_ACCOUNT);
  assert.notEqual(stored.instagram_user_id, K_ACCOUNT);
});

await test('the pinned-account guard uses the token-verified professional account ID', async () => {
  const environment = env({ INSTAGRAM_ACCOUNT_VLADIMIR: V_ACCOUNT });
  const state = await seedState(environment);
  const { response, db } = await callback(state, {
    environment,
    fetchImpl: metaFetchDouble({ appScopedUserId: K_ACCOUNT, account: V_ACCOUNT }),
  });
  assert.equal(response.status, 200);
  const bind = db.calls.find((call) => call.name === 'service_set_instagram_integration');
  assert.equal(bind.args.p_instagram_user_id, V_ACCOUNT);
});

await test('a pinned artist account refuses any other Instagram profile', async () => {
  const environment = env({ INSTAGRAM_ACCOUNT_VLADIMIR: K_ACCOUNT });
  const state = await seedState(environment);
  const { response, db } = await callback(state, { environment });
  assert.equal(response.status, 403);
  assert.ok(!db.calls.some((call) => call.name === 'service_set_instagram_integration'));
  assert.equal(environment.INSTAGRAM_OAUTH_TOKENS.store.size, 0);
});

await test('a database refusal rolls the stored token back', async () => {
  const environment = env();
  const state = await seedState(environment);
  const { response } = await callback(state, {
    environment,
    db: dbDouble({ throwOn: 'service_set_instagram_integration' }),
  });
  assert.equal(response.status, 400);
  assert.equal(environment.INSTAGRAM_OAUTH_TOKENS.store.size, 0);
});

await test('a user-cancelled authorization connects nothing', async () => {
  const environment = env();
  const request = new Request(
    'https://instagram.vishartattoo.com/oauth/instagram/callback?error=access_denied',
  );
  const db = dbDouble();
  const response = await workerTesting.oauthCallback(
    request, new URL(request.url), environment, db, metaFetchDouble(),
  );
  assert.equal(response.status, 400);
  assert.equal(db.calls.length, 0);
});

// ---------------------------------------------------------------------------
// Disconnect
// ---------------------------------------------------------------------------

await test('disconnect disables the route before destroying the token', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = dbDouble();
  const request = new Request('https://instagram.vishartattoo.com/v1/connections/disconnect', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SESSION}` },
    body: JSON.stringify({ artist_id: V_ARTIST }),
  });
  const response = await workerTesting.disconnect(request, new URL(request.url), environment, db);
  assert.equal(response.status, 200);

  const order = db.calls.map((call) => call.name);
  assert.ok(order.indexOf('service_authorize_instagram_connection') < order.indexOf('service_disable_instagram_integration'));
  assert.equal(environment.INSTAGRAM_OAUTH_TOKENS.store.size, 0);
});

await test('disconnect requires an operator session', async () => {
  const request = new Request('https://instagram.vishartattoo.com/v1/connections/disconnect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ artist_id: V_ARTIST }),
  });
  const response = await workerTesting.disconnect(request, new URL(request.url), env(), dbDouble());
  assert.equal(response.status, 401);
});

await test('connection status never returns the token itself', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = dbDouble({
    authorize: {
      artist_id: V_ARTIST,
      artist_slug: 'vladimir',
      integration_key: 'vladimir-instagram',
      instagram_user_id: V_ACCOUNT,
      is_enabled: true,
    },
  });
  const request = new Request(
    `https://instagram.vishartattoo.com/v1/connections/status?artist_id=${V_ARTIST}`,
    { headers: { authorization: `Bearer ${SESSION}` } },
  );
  const response = await workerTesting.connectionStatus(request, new URL(request.url), environment, db);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.ok(!body.includes('synthetic-long-lived-token'));
  const payload = JSON.parse(body);
  assert.equal(payload.connected, true);
  assert.ok(payload.token_expires_at);
});

// ---------------------------------------------------------------------------
// Outbound delivery
// ---------------------------------------------------------------------------

function claimedJob(overrides = {}) {
  return {
    outbox_id: OUTBOX_ID,
    artist_id: V_ARTIST,
    kind: 'instagram_message',
    channel: 'instagram',
    communication_message_id: MESSAGE_ID,
    conversation_id: CONVERSATION_ID,
    integration_key: 'vladimir-instagram',
    external_contact_id: RECIPIENT,
    body: 'Reply from the CRM',
    attempt_count: 0,
    max_attempts: 8,
    job_valid: true,
    ...overrides,
  };
}

function route(overrides = {}) {
  return {
    outbox_id: OUTBOX_ID,
    artist_id: V_ARTIST,
    kind: 'instagram_message',
    integration_type: 'instagram',
    provider: 'instagram_login',
    integration_key: 'vladimir-instagram',
    external_account_label: '@vladimir.synthetic',
    configuration: { instagram_user_id: V_ACCOUNT },
    ...overrides,
  };
}

function drainDouble({ jobs = [claimedJob()], routeRow = route() } = {}) {
  const calls = [];
  return {
    calls,
    async rpc(name, args) { name = legacyRpcName(name, args, 'instagram');
      calls.push({ name, args });
      if (name === 'claim_communication_outbox') return jobs;
      if (name === 'service_begin_communication_send') return { proceed: true };
      if (name === 'resolve_outbox_route') return [routeRow];
      return { changed: true };
    },
  };
}

await test('a claimed job is refused unless every routing field is coherent', () => {
  assert.throws(() => validateClaimedJob(claimedJob({ job_valid: false }), 'instagram'), CommunicationsDrainError);
  assert.throws(() => validateClaimedJob(claimedJob({ channel: 'whatsapp' }), 'instagram'), CommunicationsDrainError);
  assert.throws(() => validateClaimedJob(claimedJob({ external_contact_id: 'nope' }), 'instagram'), CommunicationsDrainError);
  assert.throws(() => validateClaimedJob(claimedJob({ body: '  ' }), 'instagram'), CommunicationsDrainError);
  assert.ok(validateClaimedJob(claimedJob(), 'instagram'));
});

await test('a route that disagrees with the job about the artist is refused', () => {
  const job = validateClaimedJob(claimedJob(), 'instagram');
  assert.throws(() => validateRoute(route({ artist_id: K_ARTIST }), job, 'instagram'));
  assert.throws(() => validateRoute(route({ integration_key: 'kristina-instagram' }), job, 'instagram'));
  assert.throws(() => validateRoute(route({ integration_type: 'whatsapp' }), job, 'instagram'));
  assert.ok(validateRoute(route(), job, 'instagram'));
});

await test('a delivered message acknowledges with the provider message id only', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = drainDouble();
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return new Response(JSON.stringify({ recipient_id: RECIPIENT, message_id: 'ig_mid_SENT000000001' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };

  const result = await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, fetchImpl),
    workerId: 'instagram-test-worker',
  });

  assert.deepEqual(result, { claimed: 1, succeeded: 1, failed: 0, unrecorded: 0 });
  assert.equal(sent[0].url, `https://graph.instagram.com/v25.0/${V_ACCOUNT}/messages`);
  assert.equal(sent[0].body.recipient.id, RECIPIENT);
  assert.equal(sent[0].auth, 'Bearer synthetic-long-lived-token');

  const ack = db.calls.find((call) => call.name === 'record_communication_outbox_result');
  assert.equal(ack.args.p_succeeded, true);
  assert.equal(ack.args.p_provider_message_id, 'ig_mid_SENT000000001');
  assert.equal(ack.args.accountFingerprint, accountHash('instagram', V_ACCOUNT));
});

await test('the recipient always comes from the claimed job, never from the queue payload', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  // A tampered outbox payload naming a different recipient must have no effect:
  // the drain only ever reads the recomputed claim projection.
  const db = drainDouble({ jobs: [claimedJob()] });
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ message_id: 'ig_mid_SENT000000002' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, fetchImpl),
    workerId: 'instagram-test-worker',
  });
  assert.equal(sent[0].recipient.id, RECIPIENT);
});

await test('a token issued for a different account cannot send from this route', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord({ instagram_user_id: K_ACCOUNT }));
  const db = drainDouble();
  const fetchImpl = async () => {
    throw new Error('the provider must not be contacted');
  };
  const result = await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, fetchImpl),
    workerId: 'instagram-test-worker',
  });
  assert.equal(result.failed, 1);
  const ack = db.calls.find((call) => call.name === 'record_communication_outbox_result');
  assert.equal(ack.args.p_error_code, 'instagram_token_binding_mismatch');
});

await test('Meta messaging window refusal is reported as its own explicit state', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = drainDouble();
  const fetchImpl = async () => new Response(JSON.stringify({
    error: {
      message: 'This message is sent outside of allowed window.',
      code: 10,
      error_subcode: 2534022,
    },
  }), { status: 400, headers: { 'content-type': 'application/json' } });

  const result = await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, fetchImpl),
    workerId: 'instagram-test-worker',
  });
  assert.equal(result.failed, 1);
  const ack = db.calls.find((call) => call.name === 'record_communication_outbox_result');
  assert.equal(ack.args.p_error_code, 'instagram_outside_messaging_window');
});

await test('a rejected credential is reported without leaking the provider body', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = drainDouble();
  const fetchImpl = async () => new Response(JSON.stringify({
    error: { message: 'Invalid OAuth access token for 447700900000', code: 190 },
  }), { status: 401, headers: { 'content-type': 'application/json' } });

  await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, fetchImpl),
    workerId: 'instagram-test-worker',
  });
  const ack = db.calls.find((call) => call.name === 'record_communication_outbox_result');
  assert.equal(ack.args.p_error_code, 'instagram_credentials_rejected');
  assert.ok(!JSON.stringify(ack.args).includes('447700900000'));
});

await test('an acknowledgement failure after a provider accept is reported as unrecorded', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = {
    calls: [],
    async rpc(name, args) { name = legacyRpcName(name, args, 'instagram');
      this.calls.push({ name, args });
      if (name === 'claim_communication_outbox') return [claimedJob()];
      if (name === 'service_begin_communication_send') return { proceed: true };
      if (name === 'resolve_outbox_route') return [route()];
      if (name === 'record_communication_outbox_result') throw new Error('synthetic ack failure');
      return {};
    },
  };
  const fetchImpl = async () => new Response(JSON.stringify({ message_id: 'ig_mid_SENT000000003' }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
  const result = await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, fetchImpl),
    workerId: 'instagram-test-worker',
  });
  assert.equal(result.unrecorded, 1);
  assert.equal(result.succeeded, 0);
});

await test('a job retried after an unrecorded send is dead-lettered, never resent', async () => {
  const calls = [];
  let delivered = 0;
  const db = {
    async rpc(name, args) { name = legacyRpcName(name, args, 'instagram');
      calls.push({ name, args });
      if (name === 'claim_communication_outbox') return [claimedJob()];
      if (name === 'resolve_outbox_route') return [route()];
      if (name === 'service_begin_communication_send') return { proceed: false, reason: 'send_result_unknown' };
      return { changed: true };
    },
  };
  const result = await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: async () => { delivered += 1; return { delivered: true, providerMessageId: 'ig_mid_SHOULDNOTSEND' }; },
    workerId: 'instagram-test-worker',
  });
  assert.equal(delivered, 0, 'the client must not receive the message twice');
  assert.equal(result.failed, 1);
  const ack = calls.find((call) => call.name === 'record_communication_outbox_result');
  assert.equal(ack.args.p_error_code, 'communication_send_result_unknown');
});

await test('a send is refused before the provider when the message is unusable', async () => {
  const results = await Promise.all([
    sendInstagramMessage({ accessToken: 't', instagramUserId: 'nope', recipientId: RECIPIENT, body: 'x' }),
    sendInstagramMessage({ accessToken: 't', instagramUserId: V_ACCOUNT, recipientId: 'nope', body: 'x' }),
    sendInstagramMessage({ accessToken: 't', instagramUserId: V_ACCOUNT, recipientId: RECIPIENT, body: '  ' }),
    sendInstagramMessage({ accessToken: '', instagramUserId: V_ACCOUNT, recipientId: RECIPIENT, body: 'x' }),
  ]);
  assert.deepEqual(results.map((result) => result.errorCode), [
    'instagram_account_invalid',
    'instagram_destination_invalid',
    'instagram_message_invalid',
    'instagram_token_missing',
  ]);
});

// ---------------------------------------------------------------------------
// Database credential surface
// ---------------------------------------------------------------------------

await test('the connector service credential can call only the intended RPCs', () => {
  assert.deepEqual([...supabaseTesting.BACKEND_RPCS].sort(), [
    'claim_communication_outbox',
    'record_communication_inbound_message',
    'record_communication_outbound_echo',
    'record_communication_outbox_result',
    'record_communication_read_receipt',
    'resolve_outbox_route',
    'service_apply_instagram_booking_card_action',
    'service_authorize_instagram_connection',
    'service_begin_communication_send',
    'service_claim_instagram_voice_recovery',
    'service_claim_reel_insights',
    'service_complete_instagram_voice_recovery',
    'service_delete_manual_reel_observation',
    'service_delete_reel_post',
    'service_disable_instagram_integration',
    'service_list_instagram_maintenance_targets',
    'service_list_manual_reel_observations',
    'service_list_reel_insights',
    'service_list_unenriched_participants',
    'service_queue_communication_media',
    'service_record_communication_echo_with_account',
    'service_record_communication_inbound_with_account',
    'service_record_instagram_webhook_delivery',
    'service_record_instagram_webhook_subscription',
    'service_record_outbox_result_with_account',
    'service_record_reel_graduation',
    'service_record_reel_insights',
    'service_register_manual_reel_observation',
    'service_register_reel_post',
    'service_resolve_instagram_booking_card_cancel_payload',
    'service_resolve_instagram_booking_card_payload',
    'service_resolve_instagram_lifecycle_payload',
    'service_resolve_instagram_route',
    'service_set_instagram_integration',
    'service_update_communication_participant',
  ]);
  assert.deepEqual([...supabaseTesting.USER_RPCS], []);
});

await test('the connector cannot use its service credential for CRM finance or user management', () => {
  for (const forbidden of [
    'create_manual_enquiry',
    'request_session_deposit',
    'link_communication_conversation_client',
    'create_enquiry_from_communication',
    'queue_communication_message',
  ]) {
    assert.ok(!supabaseTesting.BACKEND_RPCS.has(forbidden), forbidden);
    assert.ok(!supabaseTesting.USER_RPCS.has(forbidden), forbidden);
  }
});


// ---------------------------------------------------------------------------
// Booking cards over the existing Instagram transport
// ---------------------------------------------------------------------------

const CONFIRM = `booking_action:${'a'.repeat(64)}`;
const RESCHEDULE = `booking_action:${'b'.repeat(64)}`;

function cardPayload(overrides = {}) {
  return {
    is_booking_card: true,
    booking_card_id: 'b4444444-4444-4444-8444-444444444444',
    communication_message_id: MESSAGE_ID,
    artist_id: V_ARTIST,
    message_text: 'Hi Sam, your consultation with Vladimir is booked ✓',
    confirm_payload: CONFIRM,
    reschedule_payload: RESCHEDULE,
    delivery_allowed: true,
    ...overrides,
  };
}

function cardDrainDouble(payloadRow, { cancelPayload = null, lifecycleRow = null } = {}) {
  const calls = [];
  return {
    calls,
    async rpc(name, args) { name = legacyRpcName(name, args, 'instagram');
      calls.push({ name, args });
      if (name === 'claim_communication_outbox') return [claimedJob({ body: 'Your consultation is booked.' })];
      if (name === 'resolve_outbox_route') return [route()];
      if (name === 'service_resolve_instagram_booking_card_payload') return payloadRow ? [payloadRow] : [];
      if (name === 'service_resolve_instagram_booking_card_cancel_payload') return cancelPayload;
      if (name === 'service_resolve_instagram_lifecycle_payload') return [lifecycleRow ?? { is_lifecycle: false }];
      if (name === 'service_begin_communication_send') return { proceed: true };
      return { changed: true };
    },
  };
}

await test('quick replies follow the documented Instagram contract', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ message_id: 'ig_mid_CARD0000000001' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const sent = await sendInstagramMessage({
    accessToken: 't', instagramUserId: V_ACCOUNT, recipientId: RECIPIENT, body: 'Card',
    quickReplies: [{ title: "I'll be there", payload: CONFIRM }, { title: 'Need another time', payload: RESCHEDULE }],
    fetchImpl,
  });
  assert.equal(sent.delivered, true);
  assert.deepEqual(requests[0].message.quick_replies, [
    { content_type: 'text', title: "I'll be there", payload: CONFIRM },
    { content_type: 'text', title: 'Need another time', payload: RESCHEDULE },
  ]);
  for (const bad of [
    [{ title: 'A title that is far too long', payload: CONFIRM }],
    [{ title: 'Ok', payload: 'free-form' }],
    [],
  ]) {
    const refused = await sendInstagramMessage({
      accessToken: 't', instagramUserId: V_ACCOUNT, recipientId: RECIPIENT, body: 'Card',
      quickReplies: bad, fetchImpl: async () => { throw new Error('must not send'); },
    });
    assert.equal(refused.errorCode, 'instagram_message_invalid');
  }
});

await test('a booking card job sends the card text with two quick replies, never the timeline body', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = cardDrainDouble(cardPayload());
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ message_id: 'ig_mid_CARD0000000002' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const result = await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, fetchImpl),
    prepare: workerTesting.instagramPrepare(db),
    workerId: 'instagram-test-worker',
  });
  assert.equal(result.succeeded, 1);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].message.text, 'Hi Sam, your consultation with Vladimir is booked ✓');
  assert.deepEqual(bodies[0].message.quick_replies.map((reply) => reply.title), ["I'll be there", 'Need another time']);
  const order = db.calls.map((call) => call.name);
  assert.ok(order.indexOf('service_resolve_instagram_booking_card_payload') < order.indexOf('service_begin_communication_send'));
});

await test('new Instagram booking cards include a third cancellation quick reply', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const cancelPayload = `booking_action:${'c'.repeat(64)}`;
  const db = cardDrainDouble(cardPayload(), { cancelPayload });
  const bodies = [];
  const result = await drainCommunicationOutbox({
    supabase: db, channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ message_id: 'ig_mid_CARD0000000003' }), { status: 200,
        headers: { 'content-type': 'application/json' } });
    }),
    prepare: workerTesting.instagramPrepare(db),
    workerId: 'instagram-test-worker',
  });
  assert.equal(result.succeeded, 1);
  assert.deepEqual(bodies[0].message.quick_replies.map((x) => x.title),
    ["I'll be there", 'Need another time', 'Cancel booking']);
  assert.equal(bodies[0].message.quick_replies[2].payload, cancelPayload);
});

await test('Instagram lifecycle reminder carries three actions, not a raw timeline', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const body = 'Hi Sam, your appointment is tomorrow. Confirm: https://booking.example.test/';
  const db = cardDrainDouble(null, { lifecycleRow: {
    is_lifecycle: true,
    communication_message_id: MESSAGE_ID,
    artist_id: V_ARTIST,
    delivery_allowed: true,
    message_text: body,
    quick_replies: [
      { title: 'Confirm', payload: CONFIRM },
      { title: 'Reschedule', payload: RESCHEDULE },
      { title: 'Cancel booking', payload: `booking_action:${'c'.repeat(64)}` },
    ],
  } });
  const bodies = [];
  const result = await drainCommunicationOutbox({
    supabase: db, channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ message_id: 'ig_mid_LIFE000000002' }), { status: 200,
        headers: { 'content-type': 'application/json' } });
    }),
    prepare: workerTesting.instagramPrepare(db), workerId: 'instagram-test-worker',
  });
  assert.equal(result.succeeded, 1);
  assert.equal(bodies[0].message.text, body);
  assert.equal(bodies[0].message.quick_replies.length, 3);
  const order = db.calls.map(c => c.name);
  assert.ok(order.indexOf('service_resolve_instagram_lifecycle_payload') < order.indexOf('service_begin_communication_send'));
});

await test('Instagram lifecycle expired window fails before provider request', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = cardDrainDouble(null, { lifecycleRow: {
    is_lifecycle: true,communication_message_id: MESSAGE_ID,
    artist_id: V_ARTIST,delivery_allowed:false,
    message_text: 'Reminder',quick_replies:[],
  } });
  let posts = 0;
  const result = await drainCommunicationOutbox({
    supabase: db,channel:'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, async () => {
      posts += 1;return new Response('{}');
    }),
    prepare: workerTesting.instagramPrepare(db),workerId:'instagram-test-worker',
  });
  assert.equal(result.failed,1);
  assert.equal(posts,0);
  assert.ok(!db.calls.some(c => c.name==='service_begin_communication_send'));
  assert.equal(db.calls.find(c=>c.name==='record_communication_outbox_result').args.p_error_code,
    'instagram_lifecycle_window_closed');
});

await test('an obsolete booking card is closed without contacting Instagram', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = cardDrainDouble(cardPayload({ delivery_allowed: false }));
  let provider = 0;
  const result = await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, async () => { provider += 1; return new Response('{}'); }),
    prepare: workerTesting.instagramPrepare(db),
    workerId: 'instagram-test-worker',
  });
  assert.equal(provider, 0);
  assert.equal(result.failed, 1);
  assert.ok(!db.calls.some((call) => call.name === 'service_begin_communication_send'));
  const ack = db.calls.find((call) => call.name === 'record_communication_outbox_result');
  assert.equal(ack.args.p_error_code, 'instagram_booking_card_obsolete');
});

// Test actual drain/adapter with synthetic concurrent changes, no network.
for (const mode of ['disabled-before-post','restart-before-post','accepted-after-post','unknown-after-post']) {
 await test('manual booking Instagram race: '+mode,async()=>{
  const environment=env();
  await storeToken(environment,tokenRecord());
  let epoch=1,posts=0,begin=false;
  const original=cardPayload({message_text:'Your tattoo session is booked. No deposit recorded.'});
  const db=cardDrainDouble(original);
  const rpc=db.rpc.bind(db);
  db.rpc=async(name,args)=>{
    if(name==='service_resolve_instagram_booking_card_payload'){
      db.calls.push({name,args});
      return [{...original,delivery_allowed:epoch===1}];
    }
    if(name==='service_begin_communication_send'){
      begin=true;
      if(mode==='disabled-before-post')epoch=0;
      if(mode==='restart-before-post')epoch=2;
    }
    return rpc(name,args);
  };
  const result=await drainCommunicationOutbox({supabase:db,channel:'instagram',
    deliver:workerTesting.instagramDeliver(environment,db,async()=>{
      assert.equal(begin,true);posts++;epoch=2;
      if(mode==='unknown-after-post')throw Error('connection lost after POST');
      return Response.json({message_id:'ig_mid_MANUALRACE0001'});
    }),prepare:workerTesting.instagramPrepare(db),workerId:'instagram-test-worker'});
  const before=mode.endsWith('before-post');
  assert.equal(posts,before?0:1);
  const acks=db.calls.filter(c=>c.name==='record_communication_outbox_result');
  assert.equal(acks.length,1);
  assert.equal(acks[0].args.p_succeeded,!before&&mode!=='unknown-after-post');
  assert.equal(acks[0].args.p_error_code,before?'instagram_booking_card_obsolete':mode==='unknown-after-post'?'communication_send_result_unknown':null);
  assert.equal(result.succeeded,!before&&mode!=='unknown-after-post'?1:0);
 });
}

await test('an ordinary CRM reply still sends its own body with no quick replies', async () => {
  const environment = env();
  await storeToken(environment, tokenRecord());
  const db = cardDrainDouble({ ...cardPayload(), is_booking_card: false });
  const bodies = [];
  await drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: workerTesting.instagramDeliver(environment, db, async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ message_id: 'ig_mid_REPLY000000001' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }),
    prepare: workerTesting.instagramPrepare(db),
    workerId: 'instagram-test-worker',
  });
  assert.deepEqual(bodies[0].message, { text: 'Your consultation is booked.' });
});

await test('the outbound drain and enrichment ride the shared maintenance call only when switched on', async () => {
  const maintenanceRequest = () => new Request('https://instagram.internal/internal/instagram/maintain', { method: 'POST' });
  const url = new URL('https://instagram.internal/internal/instagram/maintain');
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (target, init = {}) => {
    const href = String(target);
    calls.push(href);
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await workerTesting.internalMaintenance(maintenanceRequest(), url, env({ INSTAGRAM_DRAIN_ENABLED: 'false' }));
    assert.ok(!calls.some((href) => href.includes('claim_communication_outbox')), 'drain off: nothing claimed');
    calls.length = 0;
    await workerTesting.internalMaintenance(maintenanceRequest(), url, env({ INSTAGRAM_DRAIN_ENABLED: 'true' }));
    assert.ok(calls.some((href) => href.includes('claim_communication_outbox')), 'drain on: the outbox is claimed');
    assert.ok(!calls.some((href) => href.includes('service_list_unenriched_participants')), 'enrichment off: not run');
    calls.length = 0;
    // The Worker has no cron trigger, so enrichment has to ride the same call.
    await workerTesting.internalMaintenance(maintenanceRequest(), url, env({ INSTAGRAM_ENRICHMENT_ENABLED: 'true' }));
    assert.ok(calls.some((href) => href.includes('service_list_unenriched_participants')), 'enrichment on: participants listed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test('enrichment reports unreadable profiles by failure code, never by id', async () => {
  const fetchImpl = async (target) => {
    const href = String(target);
    if (href.includes('service_list_unenriched_participants')) {
      return new Response(JSON.stringify([
        { artist_id: 'a1111111-1111-4111-8111-111111111111', integration_key: 'instagram', external_contact_id: '1234567890123456' },
        { artist_id: 'a1111111-1111-4111-8111-111111111111', integration_key: 'instagram', external_contact_id: '2234567890123456' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    // Every other call (token lookup, Graph) is refused.
    return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
  };
  const result = await enrichInstagramParticipants(env({ INSTAGRAM_ENRICHMENT_ENABLED: 'true' }), fetchImpl);
  assert.equal(result.considered, 2);
  assert.equal(result.enriched, 0);
  assert.equal(result.empty, 0);
  const codes = Object.keys(result.failures);
  assert.ok(codes.length >= 1, 'a failure code is reported');
  assert.equal(Object.values(result.failures).reduce((a, b) => a + b, 0), 2);
  for (const code of codes) assert.match(code, /^[a-z][a-z0-9_]{2,63}$/);
  assert.ok(!JSON.stringify(result).includes('1234567890123456'), 'no participant id in the summary');
});

console.log(`instagram connector: ${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
