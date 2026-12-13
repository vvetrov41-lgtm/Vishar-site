import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CalendarConnectorError,
  encryptTokenRecord,
} from '../workers/lib/google-calendar.js';
import {
  GOOGLE_CONTACTS_SCOPE,
  buildGoogleContact,
  createGoogleContactsProvider,
  validateGoogleContactsRoute,
  validateGoogleContactsTokenScope,
} from '../workers/lib/google-contacts.js';
import { drainGoogleContactsOutbox } from '../workers/lib/google-contacts-drain.js';
import { __testing as oauth } from '../workers/calendar-oauth.js';
import { recoverVerifiedGoogleContacts, drainGoogleContactsRecoveryChecks } from '../workers/lib/google-contacts-recovery.js';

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

function base64Url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

const encryptionKey = base64Url(Uint8Array.from({ length: 32 }, (_, index) => index));
const artistId = 'a1111111-1111-4111-8111-111111111111';
const clientId = 'b1111111-1111-4111-8111-111111111111';

function job(overrides = {}) {
  return {
    outbox_id: 'c1111111-1111-4111-8111-111111111111',
    artist_id: artistId,
    kind: 'google_contact_create',
    client_id: clientId,
    attempt_count: 0,
    max_attempts: 8,
    client_display_name: 'Safe Client',
    phone_normalized: '+447700900123',
    email_normalized: 'client@example.test',
    job_valid: true,
    ...overrides,
  };
}

function route(outboxId = job().outbox_id, overrides = {}) {
  return {
    outbox_id: outboxId,
    artist_id: artistId,
    kind: 'google_contact_create',
    integration_type: 'calendar',
    provider: 'google',
    integration_key: 'google_calendar_vladimir',
    external_account_label: 'vvetrov41@gmail.com',
    configuration: {
      calendar_id: 'primary',
      oauth_scope: 'calendar.events',
      connection_mode: 'worker_oauth',
      artist_slug: 'vladimir',
      google_contacts_sync: true,
      presentation: {
        event_visibility: 'public',
        event_display_name: 'Vladimir',
        event_color_id: '9',
      },
      ...(overrides.configuration || {}),
    },
    ...overrides,
  };
}

await test('Google OAuth explicitly requests Contacts and rejects a token without it', () => {
  assert.ok(oauth.OAUTH_SCOPE.split(/\s+/).includes(GOOGLE_CONTACTS_SCOPE));
  assert.equal(oauth.GOOGLE_CONTACTS_SCOPE, GOOGLE_CONTACTS_SCOPE);
  assert.throws(
    () => oauth.requireGoogleContactsScope('openid email https://www.googleapis.com/auth/calendar.events'),
    (error) => error.code === 'google_contacts_scope_missing' && error.status === 409,
  );
  assert.doesNotThrow(() => oauth.requireGoogleContactsScope(
    `openid email https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`,
  ));
});

await test('contact payload is minimal and contains only approved CRM fields', () => {
  const projected = buildGoogleContact(job());
  assert.equal(projected.phone, '+447700900123');
  assert.deepEqual(projected.body, {
    names: [{ unstructuredName: 'Safe Client' }],
    phoneNumbers: [{ value: '+447700900123', type: 'mobile' }],
    emailAddresses: [{ value: 'client@example.test' }],
  });
  const serialized = JSON.stringify(projected.body);
  for (const forbidden of ['enquiry', 'project', 'message', 'tattoo', 'payment', 'notes']) {
    assert.equal(serialized.toLowerCase().includes(forbidden), false);
  }
});

await test('route and token validation fail closed until Contacts capability and scope exist', () => {
  assert.equal(validateGoogleContactsRoute(route(), job()).alias, 'vladimir');
  const disabledRoute = route();
  disabledRoute.configuration.google_contacts_sync = false;
  assert.throws(
    () => validateGoogleContactsRoute(disabledRoute, job()),
    (error) => error.code === 'google_contacts_not_enabled',
  );
  assert.throws(
    () => validateGoogleContactsTokenScope({
      scope: 'https://www.googleapis.com/auth/calendar.events',
    }),
    (error) => error.code === 'google_contacts_scope_missing',
  );
  assert.equal(
    validateGoogleContactsTokenScope({
      scope: `https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`,
    }).scope.includes(GOOGLE_CONTACTS_SCOPE),
    true,
  );
});

await test('People 403 responses preserve only safe provider reason classification', async () => {
  for (const [reason, expectedCode] of [
    ['SERVICE_DISABLED', 'google_contacts_provider_rejected'],
    ['ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'google_contacts_scope_missing'],
    ['SOME_OTHER_REASON', 'google_contacts_permission_denied'],
    ['RATE_LIMIT_EXCEEDED', 'google_contacts_provider_unavailable'],
    ['USER_RATE_LIMIT_EXCEEDED', 'google_contacts_provider_unavailable'],
  ]) {
    const provider = createGoogleContactsProvider({
      accessToken: 'access-token',
      sleepImpl: async () => {},
      fetchImpl: async () => Response.json({
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: 'provider text must not become an internal error code',
          details: [{
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason,
            domain: 'googleapis.com',
            metadata: {
              service: 'people.googleapis.com',
              consumer: 'projects/redacted',
            },
          }],
        },
      }, { status: 403 }),
    });

    await assert.rejects(
      provider.warmSearch(),
      (error) => error instanceof CalendarConnectorError && error.code === expectedCode,
    );
  }
});

await test('People 4xx diagnostics expose only HTTP and canonical Google status', async () => {
  const provider = createGoogleContactsProvider({
    accessToken: 'access-token',
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      const parsed = new URL(String(url));
      if (!parsed.pathname.endsWith('/people:createContact')) {
        return Response.json({ results: [] });
      }
      return Response.json({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'sensitive provider text must never enter the machine error code',
        },
      }, { status: 400 });
    },
  });

  await assert.rejects(
    provider.createContact(job()),
    (error) => (
      error instanceof CalendarConnectorError
      && error.code === 'google_contacts_provider_rejected_http_400_invalid_argument'
      && !error.code.includes('sensitive')
    ),
  );
});

await test('People search warms first and exact E.164 match suppresses create', async () => {
  const calls = [];
  const provider = createGoogleContactsProvider({
    accessToken: 'access-token',
    sleepImpl: async () => {},
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(String(url));
      calls.push({ pathname: parsed.pathname, query: parsed.searchParams.get('query'), method: init.method || 'GET' });
      if (parsed.pathname.endsWith('/people:searchContacts') && parsed.searchParams.get('query') === '') {
        return Response.json({ results: [] });
      }
      if (parsed.pathname.endsWith('/people:searchContacts')) {
        return Response.json({
          results: [{
            person: {
              phoneNumbers: [{ value: '07700 900123', canonicalForm: '+447700900123' }],
            },
          }],
        });
      }
      throw new Error('create must not be called');
    },
  });

  assert.equal(await provider.hasExactPhone('+447700900123'), true);
  assert.deepEqual(calls.map((call) => [call.pathname, call.query]), [
    ['/v1/people:searchContacts', ''],
    ['/v1/people:searchContacts', '+447700900123'],
  ]);
});

await test('People exact-phone search treats omitted empty results as no match', async () => {
  const calls = [];
  const provider = createGoogleContactsProvider({
    accessToken: 'access-token',
    sleepImpl: async () => {},
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(String(url));
      calls.push({
        pathname: parsed.pathname,
        query: parsed.searchParams.get('query'),
        method: init.method || 'GET',
      });
      if (parsed.pathname.endsWith('/people:searchContacts')) {
        return Response.json({});
      }
      if (parsed.pathname.endsWith('/people:createContact')) {
        return Response.json({ resourceName: 'people/new-contact' });
      }
      throw new Error('unexpected People API request');
    },
  });

  assert.equal(await provider.hasExactPhone('+447700900123'), false);
  await provider.createContact(job());
  assert.deepEqual(calls.map((call) => [call.pathname, call.query, call.method]), [
    ['/v1/people:searchContacts', '', 'GET'],
    ['/v1/people:searchContacts', '+447700900123', 'GET'],
    ['/v1/people:createContact', null, 'POST'],
  ]);
});

await test('People create sends the minimal body and ambiguous POST outcome is retryable-as-unknown', async () => {
  let captured = null;
  const provider = createGoogleContactsProvider({
    accessToken: 'access-token',
    sleepImpl: async () => {},
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(String(url));
      if (parsed.pathname.endsWith('/people:createContact')) {
        captured = JSON.parse(init.body);
        return Response.json({ resourceName: 'people/c1' });
      }
      return Response.json({ results: [] });
    },
  });
  await provider.createContact(job());
  assert.deepEqual(captured, buildGoogleContact(job()).body);

  const ambiguous = createGoogleContactsProvider({
    accessToken: 'access-token',
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      if (String(url).includes('people:createContact')) {
        return Response.json({ error: 'upstream' }, { status: 503 });
      }
      return Response.json({ results: [] });
    },
  });
  await assert.rejects(
    ambiguous.createContact(job()),
    (error) => error instanceof CalendarConnectorError
      && error.code === 'google_contacts_create_result_unknown',
  );
});

await test('People create retries an explicit 400 once with the minimal documented payload', async () => {
  const createCalls = [];
  const provider = createGoogleContactsProvider({
    accessToken: 'access-token',
    sleepImpl: async () => {},
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(String(url));
      if (!parsed.pathname.endsWith('/people:createContact')) {
        return Response.json({ results: [] });
      }

      createCalls.push({
        personFields: parsed.searchParams.get('personFields'),
        body: JSON.parse(init.body),
      });
      if (createCalls.length === 1) {
        return Response.json({
          error: {
            code: 400,
            status: 'INVALID_ARGUMENT',
            message: 'rejected primary create payload',
          },
        }, { status: 400 });
      }
      return Response.json({ resourceName: 'people/fallback' });
    },
  });

  await provider.createContact(job());

  assert.equal(createCalls.length, 2);
  assert.deepEqual(createCalls[0], {
    personFields: 'metadata,names,phoneNumbers,emailAddresses',
    body: buildGoogleContact(job()).body,
  });
  assert.deepEqual(createCalls[1], {
    personFields: 'names,phoneNumbers',
    body: {
      names: [{ givenName: 'Safe Client' }],
      phoneNumbers: [{ value: '+447700900123' }],
    },
  });
});

await test('drain creates once and treats the same phone in the same artist batch as existing', async () => {
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: `https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`,
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey);

  const second = job({
    outbox_id: 'c2222222-2222-4222-8222-222222222222',
    client_id: 'b2222222-2222-4222-8222-222222222222',
    client_display_name: 'Same Phone Client',
  });
  const rpcCalls = [];
  const peopleCalls = [];
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-secret',
    CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
    CALENDAR_OAUTH_TOKENS: {
      get: async (key) => key === `artist:${artistId}` ? tokenEnvelope : null,
    },
  };

  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      rpcCalls.push({ name, args });
      if (name === 'claim_google_contact_outbox') return Response.json([job(), second]);
      if (name === 'resolve_outbox_route') return Response.json([route(args.p_outbox_id)]);
      if (name === 'record_google_contact_outbox_result') return Response.json({ status: 'succeeded' });
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'access-token' });
    }
    if (value.includes('people:searchContacts')) {
      const parsed = new URL(value);
      peopleCalls.push({ kind: 'search', query: parsed.searchParams.get('query') });
      return Response.json({ results: [] });
    }
    if (value.includes('people:createContact')) {
      peopleCalls.push({ kind: 'create', body: JSON.parse(init.body) });
      return Response.json({ resourceName: 'people/generated' });
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainGoogleContactsOutbox(env, {
    fetchImpl,
    sleepImpl: async () => {},
    workerId: 'google-contacts-test',
  });

  assert.equal(result.claimed, 2);
  assert.equal(result.created, 1);
  assert.equal(result.existing, 1);
  assert.equal(peopleCalls.filter((call) => call.kind === 'create').length, 1);
  assert.equal(peopleCalls.filter((call) => call.kind === 'search').length, 2);
  const acks = rpcCalls.filter((call) => call.name === 'record_google_contact_outbox_result');
  assert.equal(acks.length, 2);
  assert.equal(acks[0].args.p_result_code, 'created');
  assert.equal(acks[1].args.p_result_code, 'existing');
});

await test('lost success acknowledgement retries only the same acknowledgement', async () => {
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: `https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`,
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey);

  let ackCount = 0;
  const rpcCalls = [];
  const peopleCalls = [];
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-secret',
    CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
    CALENDAR_OAUTH_TOKENS: {
      get: async (key) => key === `artist:${artistId}` ? tokenEnvelope : null,
    },
  };

  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      rpcCalls.push({ name, args });
      if (name === 'claim_google_contact_outbox') return Response.json([job()]);
      if (name === 'resolve_outbox_route') return Response.json([route(args.p_outbox_id)]);
      if (name === 'record_google_contact_outbox_result') {
        ackCount += 1;
        if (ackCount <= 1) return Response.json({}, { status: 503 });
        return Response.json({ status: 'succeeded' });
      }
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'access-token' });
    }
    if (value.includes('people:searchContacts')) {
      const parsed = new URL(value);
      peopleCalls.push({ kind: 'search', query: parsed.searchParams.get('query') });
      return Response.json({ results: [] });
    }
    if (value.includes('people:createContact')) {
      peopleCalls.push({ kind: 'create', body: JSON.parse(init.body) });
      return Response.json({ resourceName: 'people/generated' });
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainGoogleContactsOutbox(env, {
    fetchImpl,
    sleepImpl: async () => {},
    workerId: 'google-contacts-test',
  });

  assert.equal(result.claimed, 1);
  assert.equal(result.created, 1);
  assert.equal(result.existing, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.alreadySucceeded, 0);
  assert.equal(peopleCalls.filter((call) => call.kind === 'create').length, 1);
  assert.equal(peopleCalls.filter((call) => call.kind === 'search').length, 2);
  const acks = rpcCalls.filter((call) => call.name === 'record_google_contact_outbox_result');
  assert.equal(acks.length, 2);
  assert.equal(acks[0].args.p_result_code, 'created');
  assert.deepEqual(acks[1].args, acks[0].args);
});

await test('unconfirmed success acknowledgements retain the delayed unknown-result classification', async () => {
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: `https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`,
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey);

  let ackCount = 0;
  const rpcCalls = [];
  const peopleCalls = [];
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-secret',
    CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
    CALENDAR_OAUTH_TOKENS: {
      get: async (key) => key === `artist:${artistId}` ? tokenEnvelope : null,
    },
  };

  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      rpcCalls.push({ name, args });
      if (name === 'claim_google_contact_outbox') return Response.json([job()]);
      if (name === 'resolve_outbox_route') return Response.json([route(args.p_outbox_id)]);
      if (name === 'record_google_contact_outbox_result') {
        ackCount += 1;
        if (ackCount <= 2) return Response.json({}, { status: 503 });
        return Response.json({ status: 'failed' });
      }
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'access-token' });
    }
    if (value.includes('people:searchContacts')) {
      const parsed = new URL(value);
      peopleCalls.push({ kind: 'search', query: parsed.searchParams.get('query') });
      return Response.json({ results: [] });
    }
    if (value.includes('people:createContact')) {
      peopleCalls.push({ kind: 'create', body: JSON.parse(init.body) });
      return Response.json({ resourceName: 'people/generated' });
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainGoogleContactsOutbox(env, {
    fetchImpl,
    sleepImpl: async () => {},
    workerId: 'google-contacts-test',
  });

  assert.equal(result.claimed, 1);
  assert.equal(result.created, 0);
  assert.equal(result.existing, 0);
  assert.equal(result.failed, 1);
  assert.equal(result.alreadySucceeded, 0);
  assert.equal(peopleCalls.filter((call) => call.kind === 'create').length, 1);
  assert.equal(peopleCalls.filter((call) => call.kind === 'search').length, 2);
  const acks = rpcCalls.filter((call) => call.name === 'record_google_contact_outbox_result');
  assert.equal(acks.length, 3);
  assert.equal(acks[0].args.p_result_code, 'created');
  assert.deepEqual(acks[1].args, acks[0].args);
  assert.equal(acks[2].args.p_error_code, 'google_contacts_create_result_unknown');
});

await test('lost acknowledgement never reports a confirmed succeeded row as failed', async () => {
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: `https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`,
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey);

  let ackCount = 0;
  const rpcCalls = [];
  const peopleCalls = [];
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-secret',
    CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
    CALENDAR_OAUTH_TOKENS: {
      get: async (key) => key === `artist:${artistId}` ? tokenEnvelope : null,
    },
  };

  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      rpcCalls.push({ name, args });
      if (name === 'claim_google_contact_outbox') return Response.json([job()]);
      if (name === 'resolve_outbox_route') return Response.json([route(args.p_outbox_id)]);
      if (name === 'record_google_contact_outbox_result') {
        ackCount += 1;
        if (ackCount <= 2) return Response.json({}, { status: 503 });
        return Response.json({ status: 'succeeded' });
      }
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'access-token' });
    }
    if (value.includes('people:searchContacts')) {
      const parsed = new URL(value);
      peopleCalls.push({ kind: 'search', query: parsed.searchParams.get('query') });
      return Response.json({ results: [] });
    }
    if (value.includes('people:createContact')) {
      peopleCalls.push({ kind: 'create', body: JSON.parse(init.body) });
      return Response.json({ resourceName: 'people/generated' });
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainGoogleContactsOutbox(env, {
    fetchImpl,
    sleepImpl: async () => {},
    workerId: 'google-contacts-test',
  });

  assert.equal(result.claimed, 1);
  assert.equal(result.created, 0);
  assert.equal(result.existing, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.alreadySucceeded, 1);
  assert.equal(peopleCalls.filter((call) => call.kind === 'create').length, 1);
  assert.equal(peopleCalls.filter((call) => call.kind === 'search').length, 2);
  const acks = rpcCalls.filter((call) => call.name === 'record_google_contact_outbox_result');
  assert.equal(acks.length, 3);
  assert.equal(acks[0].args.p_result_code, 'created');
  assert.deepEqual(acks[1].args, acks[0].args);
  assert.equal(acks[2].args.p_error_code, 'google_contacts_create_result_unknown');
});

await test('drain defers a second same-phone POST after an ambiguous first create', async () => {
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: `https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`,
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey);

  const second = job({
    outbox_id: 'c2222222-2222-4222-8222-222222222222',
    client_id: 'b2222222-2222-4222-8222-222222222222',
    client_display_name: 'Same Phone Client',
  });
  const rpcCalls = [];
  const peopleCalls = [];
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-secret',
    CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
    CALENDAR_OAUTH_TOKENS: {
      get: async (key) => key === `artist:${artistId}` ? tokenEnvelope : null,
    },
  };

  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      rpcCalls.push({ name, args });
      if (name === 'claim_google_contact_outbox') return Response.json([job(), second]);
      if (name === 'resolve_outbox_route') return Response.json([route(args.p_outbox_id)]);
      if (name === 'record_google_contact_outbox_result') return Response.json({ status: args.p_succeeded ? 'succeeded' : 'failed' });
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'access-token' });
    }
    if (value.includes('people:searchContacts')) {
      const parsed = new URL(value);
      peopleCalls.push({ kind: 'search', query: parsed.searchParams.get('query') });
      return Response.json({ results: [] });
    }
    if (value.includes('people:createContact')) {
      peopleCalls.push({ kind: 'create', body: JSON.parse(init.body) });
      return Response.json({ error: 'ambiguous' }, { status: 503 });
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainGoogleContactsOutbox(env, {
    fetchImpl,
    sleepImpl: async () => {},
    workerId: 'google-contacts-test',
  });

  assert.equal(result.claimed, 2);
  assert.equal(result.created, 0);
  assert.equal(result.existing, 0);
  assert.equal(result.failed, 2);
  assert.equal(peopleCalls.filter((call) => call.kind === 'create').length, 1);
  assert.equal(peopleCalls.filter((call) => call.kind === 'search').length, 2);
  const acks = rpcCalls.filter((call) => call.name === 'record_google_contact_outbox_result');
  assert.equal(acks.length, 2);
  for (const ack of acks) {
    assert.equal(ack.args.p_succeeded, false);
    assert.equal(ack.args.p_error_code, 'google_contacts_create_result_unknown');
  }
});

await test('People 408 search is retryable and 408 create has an unknown outcome', async () => {
  const provider = createGoogleContactsProvider({
    accessToken: 'access-token',
    sleepImpl: async () => {},
    fetchImpl: async () => Response.json({}, { status: 408 }),
  });
  await assert.rejects(provider.warmSearch(), (error) => error.code === 'google_contacts_provider_unavailable');
  await assert.rejects(provider.createContact(job()), (error) => error.code === 'google_contacts_create_result_unknown');
});

await test('invalid claimed state is acknowledged without provider routing or Google traffic', async () => {
  const calls = [];
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
  };
  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (!value.includes('/rest/v1/rpc/')) throw new Error('provider must not be called');
    const name = value.split('/').pop();
    calls.push(name);
    if (name === 'claim_google_contact_outbox') {
      return Response.json([job({ job_valid: false })]);
    }
    if (name === 'record_google_contact_outbox_result') {
      const args = JSON.parse(init.body || '{}');
      assert.equal(args.p_succeeded, true);
      assert.equal(args.p_result_code, 'skipped_invalid');
      return Response.json({ status: 'succeeded' });
    }
    throw new Error(`unexpected RPC ${name}`);
  };
  const result = await drainGoogleContactsOutbox(env, {
    fetchImpl,
    sleepImpl: async () => {},
    workerId: 'google-contacts-test',
  });
  assert.equal(result.skippedInvalid, 1);
  assert.deepEqual(calls, ['claim_google_contact_outbox', 'record_google_contact_outbox_result']);
});

function contactsPgTapSchemaGate(sql) {
  assert.ok(!sql.includes('$contacts_test_candidate$') && !sql.includes('$contacts_test_fixture$'));
  return "-- The installed schema is tested in place. Before promotion, load the\n-- candidate only if none of its related tables or RPCs exist.\ndo $contacts_test_fixture$\ndeclare v_objects integer;\nbegin\n  select (to_regclass('crm_private.google_contacts_oauth_generations') is not null)::integer +\n    (to_regclass('crm_private.google_contacts_recovery_receipts') is not null)::integer +\n    (to_regclass('crm_private.google_contacts_send_intents') is not null)::integer +\n    (to_regprocedure('crm_private.google_contacts_current_integration(uuid,text,text)') is not null)::integer +\n    (to_regprocedure('public.register_google_contacts_oauth_generation(uuid,text,text,timestamptz,uuid,uuid)') is not null)::integer +\n    (to_regprocedure('public.read_google_contacts_oauth_binding(uuid,text,text,uuid)') is not null)::integer +\n    (to_regprocedure('public.inspect_google_contacts_oauth_connection(uuid,text)') is not null)::integer +\n    (to_regprocedure('public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamptz,uuid,uuid)') is not null)::integer +\n    (to_regprocedure('public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)') is not null)::integer +\n    (to_regprocedure('public.claim_google_contacts_recovery_checks(integer)') is not null)::integer +\n    (to_regprocedure('public.record_google_contacts_recovery_check_failure(uuid,uuid,text)') is not null)::integer +\n    (to_regprocedure('crm_private.google_contacts_intent_context(uuid,text,text,text,uuid,timestamptz)') is not null)::integer +\n    (to_regprocedure('public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean)') is not null)::integer +\n    (to_regprocedure('public.finish_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)') is not null)::integer +\n    (to_regprocedure('public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)') is not null)::integer +\n    (to_regprocedure('public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text)') is not null)::integer into v_objects;\n  if v_objects = 0 then\n    execute $contacts_test_candidate$\n" + sql + "\n$contacts_test_candidate$;\n  elsif v_objects <> 16 then\n    raise exception 'Google Contacts fixture found a partial installed schema' using errcode='55000';\n  end if;\nend;\n$contacts_test_fixture$;\n";
}

await test('dual-mode recovery pgTAP harness matches its fixture and candidate sources', () => {
  const sql = readFileSync(new URL('../specs/whatsapp-google-contact-sync/oauth-recovery-candidate.sql', import.meta.url), 'utf8');
  const fixture = readFileSync(new URL('../specs/whatsapp-google-contact-sync/oauth-recovery-candidate-test.sql', import.meta.url), 'utf8');
  const generated = readFileSync(new URL('../supabase/tests/google_contacts_oauth_recovery_candidate.sql', import.meta.url), 'utf8');
  assert.equal(generated, "-- Generated from the Google Contacts recovery fixture/candidate sources.\n-- Uses the complete installed schema or bootstraps a wholly absent candidate in the test transaction.\n" + fixture.replace('\\ir oauth-recovery-candidate.sql\n', () => contactsPgTapSchemaGate(sql)));
});

await test('dual-mode send-intent pgTAP harness matches its fixture and candidate sources', () => {
  const sql = readFileSync(new URL('../specs/whatsapp-google-contact-sync/send-intent-candidate.sql', import.meta.url), 'utf8');
  const fixture = readFileSync(new URL('../specs/whatsapp-google-contact-sync/send-intent-candidate-test.sql', import.meta.url), 'utf8');
  const generated = readFileSync(new URL('../supabase/tests/google_contacts_send_intent_candidate.sql', import.meta.url), 'utf8');
  const recovery = readFileSync(new URL('../specs/whatsapp-google-contact-sync/oauth-recovery-candidate.sql', import.meta.url), 'utf8');
  assert.equal(generated, "-- Generated from the Google Contacts send intent fixture/candidate sources.\n-- Uses the complete installed schema or bootstraps a wholly absent candidate in the test transaction.\n" + fixture.replace('\\ir oauth-recovery-candidate.sql\n\\ir send-intent-candidate.sql\n', () => contactsPgTapSchemaGate(recovery + '\n' + sql)));
});

// Synthetic trusted-binding adapter; no live Google or Supabase calls.
async function recoveryFixture(overrides = {}) {
  const expected = {
    artistId, integrationKey: 'google_calendar_vladimir',
    accountEmail: 'recovery@example.test',
    generation: 'd1111111-1111-4111-8111-111111111111',
  };
  const binding = { ...expected, enabled: true,
    bindingUpdatedAt: '2026-12-09T10:00:00.000Z', observedAt: '2026-12-09T10:00:01.000Z' };
  const envelope = await encryptTokenRecord({
    refreshToken: 'synthetic-refresh', accountEmail: expected.accountEmail,
    scope: GOOGLE_CONTACTS_SCOPE, oauthGeneration: expected.generation,
    ...overrides.record,
  }, encryptionKey);
  let kvReads = 0;
  let bindingReads = 0;
  const calls = [];
  const proofs = [];
  return { calls, proofs, expected, run: () => recoverVerifiedGoogleContacts({
    env: {
      CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
      GOOGLE_OAUTH_CLIENT_ID: 'synthetic-client',
      GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-oauth-secret',
      CALENDAR_OAUTH_TOKENS: { get: async key => {
        assert.equal(key, 'artist:' + artistId + ':contacts:' + expected.generation);
        kvReads++;
        return kvReads === 2 && overrides.rotateEnvelope ? 'changed-envelope' : envelope;
      } },
    },
    expected,
    readBinding: async () => {
      bindingReads++;
      return { ...binding, ...(bindingReads === 1 ? overrides.before : overrides.after) };
    },
    recover: async proof => { proofs.push(proof); return 3; },
    fetchImpl: async (url, options) => {
      calls.push([String(url), options.method || 'GET']);
      assert.equal(options.redirect, 'manual');
      assert.ok(options.signal);
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return Response.json(overrides.refresh || { access_token: 'synthetic-access' },
          { status: overrides.refreshStatus || 200 });
      }
      if (String(url).includes('openidconnect.googleapis.com')) {
        assert.equal(options.headers.Authorization, 'Bearer synthetic-access');
        return Response.json(overrides.user || { email: expected.accountEmail, email_verified: true });
      }
      if (String(url).includes('people.googleapis.com/v1/people/me/connections')) {
        assert.equal(options.headers.Authorization, 'Bearer synthetic-access');
        return Response.json(overrides.contacts || { totalPeople: 0 },
          { status: overrides.contactsStatus || 200 });
      }
      throw Error('Unexpected provider operation');
    },
  }) };
}

await test('fresh same-generation refresh and read-only People proof calls recovery once', async () => {
  const f = await recoveryFixture();
  assert.equal(await f.run(), 3);
  assert.equal(f.proofs.length, 1);
  assert.deepEqual(Object.keys(f.proofs[0]).sort(),
    ['accountEmail','artistId','bindingUpdatedAt','generation','integrationKey','verifiedAt'].sort());
  assert.equal(f.proofs[0].generation, f.expected.generation);
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every(([url,method]) => method === 'GET' || url.includes('oauth2.googleapis.com/token')));
});

for (const [name, options, code, maxCalls] of [
  ['stale encrypted generation', { record: { oauthGeneration: 'old-generation' } }, 'google_contacts_recovery_binding_changed', 0],
  ['missing Contacts scope', { record: { scope: 'openid email' } }, 'google_contacts_scope_missing', 0],
  ['changed starting binding', { before: { enabled: false } }, 'google_contacts_recovery_binding_changed', 0],
  ['revoked refresh token', { refresh: { error: 'invalid_grant' }, refreshStatus: 400 }, 'calendar_oauth_expired', 1],
  ['wrong Google account', { user: { email: 'other@example.test', email_verified: true } }, 'google_account_mismatch', 2],
  ['unverified Google account', { user: { email: 'recovery@example.test', email_verified: false } }, 'google_account_mismatch', 2],
  ['People permission denied', { contactsStatus: 403 }, 'google_contacts_recovery_probe_failed', 3],
  ['malformed People payload', { contacts: {} }, 'google_contacts_recovery_probe_failed', 3],
  ['redirected refresh', { refreshStatus: 302 }, 'google_contacts_provider_unavailable', 1],
  ['redirected People read', { contactsStatus: 302 }, 'google_contacts_provider_unavailable', 3],
  ['temporary People failure', { contactsStatus: 503 }, 'google_contacts_provider_unavailable', 3],
  ['rotated encrypted envelope', { rotateEnvelope: true }, 'google_contacts_recovery_binding_changed', 3],
  ['changed ending generation', { after: { generation: 'different-generation' } }, 'google_contacts_recovery_binding_changed', 3],
  ['changed ending binding timestamp', { after: { bindingUpdatedAt: '2026-12-09T10:00:00.500Z' } }, 'google_contacts_recovery_binding_changed', 3],
]) {
  await test('OAuth recovery rejects ' + name, async () => {
    const f = await recoveryFixture(options);
    await assert.rejects(f.run(), error => error.code === code);
    assert.equal(f.calls.length, maxCalls);
    assert.equal(f.proofs.length, 0);
  });
}


// Exercise the actual drain with a shared synthetic durable permit store.
// This proves overlapping JS calls respect the receipt contract; it does not
// replace an independent concurrent PostgreSQL-session test.
async function fencedDrainFixture(options = {}) {
  const generation = 'd3333333-3333-4333-8333-333333333333';
  const intentId = 'd5555555-5555-4555-8555-555555555555';
  const binding = {
    artistId, integrationKey: 'google_calendar_vladimir',
    accountEmail: route().external_account_label, generation,
    bindingUpdatedAt: '2026-12-09T10:00:00.000Z', enabled: true,
  };
  const envelope = await encryptTokenRecord({
    refreshToken: 'test-refresh', accountEmail: binding.accountEmail,
    scope: 'https://www.googleapis.com/auth/calendar.events ' + GOOGLE_CONTACTS_SCOPE,
    oauthGeneration: options.legacy ? undefined : generation,
  }, encryptionKey);
  const env = {
    GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED: 'true',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    GOOGLE_OAUTH_CLIENT_ID: 'test-client',
    GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-oauth-secret',
    CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
    CALENDAR_OAUTH_TOKENS: { get: async key => {
      assert.equal(key,'artist:'+artistId+':contacts:'+generation);
      return envelope;
    } },
  };
  const calls = [];
  let claimed = 0, permit = false, created = 0, positive = options.positive === true;
  let clock = 0;
  const leaseDeadlines = new Map();
  let finishFailure = options.finishFailure === true;
  let reserveFailure = options.reserveFailure === true;
  let createStatus = options.createStatus || 200;
  let enteredCreate, releaseCreate;
  const entered = new Promise(resolve => { enteredCreate = resolve; });
  const release = new Promise(resolve => { releaseCreate = resolve; });
  const second = job({ outbox_id:'c2222222-2222-4222-8222-222222222222', client_id:'b2222222-2222-4222-8222-222222222222' });
  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop(), args = JSON.parse(init.body || '{}');
      calls.push({ name, args });
      clock += options.delayMs || 0;
      if (name === 'claim_google_contact_outbox') {
        const index = claimed++;
        leaseDeadlines.set(args.p_worker_id,clock + args.p_lease_seconds*1000);
        return Response.json(options.claims ? options.claims(index, args) : [index === 0 ? job() : second]);
      }
      if (name === 'resolve_outbox_route') return Response.json([route(args.p_outbox_id)]);
      if (name === 'record_google_contact_outbox_result') return Response.json({ status: args.p_succeeded ? 'succeeded' : 'failed' });
      assert.equal(init.redirect, 'manual');
      if (name === 'inspect_google_contacts_oauth_connection') return Response.json({
        ...binding, integrationId:'d6666666-6666-4666-8666-666666666666',
        generation:options.legacy ? null : generation,
      });
      if (name === 'read_google_contacts_oauth_binding') return Response.json({
        ...binding, generation:options.stale ? 'retired' : generation,
        observedAt:'2026-12-09T10:00:01.000Z',
      });
      assert.equal(args.p_generation, generation);
      if (options.enforceLease && args.p_worker_id && clock >= leaseDeadlines.get(args.p_worker_id)) {
        return Response.json({}, {status:409});
      }
      if (name === 'fail_google_contact_send') {
        if(options.rotateBeforeComplete) return Response.json({}, {status:409});
        return Response.json({status:'failed'});
      }
      if (name === 'prepare_google_contact_send') {
        if (args.p_observed_existing && positive) { permit = true; return Response.json({ status:'existing' }); }
        if (permit) return Response.json({ status:'blocked' });
        permit = true;
        clock += options.reserveDelayMs || 0;
        if (reserveFailure) { reserveFailure = false; throw new Error('lost reservation receipt'); }
        return Response.json({ status:'reserved', intent_id:intentId });
      }
      if (name === 'complete_google_contact_send') {
        assert.equal(args.p_intent_id,args.p_result_code==='created'?intentId:null);
        if (finishFailure) { finishFailure = false; throw new Error('lost finish receipt'); }
        if(options.rotateBeforeComplete) return Response.json({}, {status:409});
        return Response.json({status:'succeeded'});
      }
      if (name === 'finish_google_contact_send') {
        assert.equal(args.p_intent_id, intentId);
        if (args.p_disposition === 'definitive_rejection') permit = false;
        return Response.json(true);
      }
      throw Error('unexpected RPC');
    }
    clock += options.delayMs || 0;
    if (value === 'https://oauth2.googleapis.com/token') return Response.json({ access_token:'test-access' });
    if (value.includes('people:searchContacts')) return Response.json({ results:positive ? [{ person:{ phoneNumbers:[{value:job().phone_normalized}] } }] : [] });
    if (value.includes('people:createContact')) {
      assert.equal(init.redirect, 'manual');
      created++;
      clock += options.createDelayMs || 0;
      enteredCreate();
      if (options.overlap) await release;
      const status = createStatus;
      createStatus = 200;
      return Response.json(status === 200 ? {resourceName:'people/test'} : {error:{status:'RESOURCE_EXHAUSTED'}}, {status});
    }
    throw Error('unexpected provider call');
  };
  return { calls, entered, release: releaseCreate, get created(){return created;}, positive:()=>{positive=true;},
    run: (workerId, limit=1) => drainGoogleContactsOutbox(env, { fetchImpl, sleepImpl:async(ms)=>{clock += options.delayMs ? ms : 0;}, workerId, limit, nowImpl:()=>clock }) };
}

await test('fenced drain allows exactly one create across overlapping workers', async () => {
  const f = await fencedDrainFixture({ overlap:true });
  const a = f.run('fence-worker-a');
  const first = await Promise.race([f.entered.then(()=> 'entered'),a.then(()=> 'ended')]);
  assert.equal(first,'entered','first worker must reach provider create');
  let b;
  try { b = await f.run('fence-worker-b'); }
  finally { f.release(); }
  assert.equal((await a).created,1);
  assert.equal(b.failed,1);
  assert.equal(f.created,1);
  assert.equal(b.results[0].errorCode,'google_contacts_create_result_unknown');
});
await test('lost reservation receipt never permits a POST or fallback', async () => {
  const f = await fencedDrainFixture({ reserveFailure:true });
  assert.equal((await f.run('fence-worker-a')).failed,1);
  assert.equal((await f.run('fence-worker-b')).failed,1);
  assert.equal(f.created,0);
});
await test('lost finish acknowledgement keeps durable fence and positive search settles it', async () => {
  const f = await fencedDrainFixture({ finishFailure:true });
  assert.equal((await f.run('fence-worker-a')).failed,1);
  assert.equal((await f.run('fence-worker-b')).failed,1);
  assert.equal(f.created,1);
  f.positive();
  assert.equal((await f.run('fence-worker-c')).existing,1);
  assert.equal(f.created,1);
});
await test('definitive provider rate limit releases only the reserved attempt', async () => {
  const f = await fencedDrainFixture({createStatus:429});
  assert.equal((await f.run('fence-worker-a')).results[0].errorCode,'google_contacts_provider_unavailable');
  assert.equal((await f.run('fence-worker-b')).created,1);
  assert.equal(f.created,2);
});
await test('ambiguous provider 503 never releases the permit', async () => {
  const f = await fencedDrainFixture({createStatus:503});
  assert.equal((await f.run('fence-worker-a')).failed,1);
  assert.equal((await f.run('fence-worker-b')).failed,1);
  assert.equal(f.created,1);
  assert.equal(f.calls.filter(x=>x.name==='finish_google_contact_send').length,0);
});
await test('rotation after People create prevents legacy success acknowledgement',async()=>{
  const f=await fencedDrainFixture({rotateBeforeComplete:true});
  const result=await f.run('fence-worker-a');
  assert.equal(result.unrecorded,1);
  assert.equal(f.created,1);
  assert.equal(f.calls.filter(x=>x.name==='complete_google_contact_send').length,1);
  assert.equal(f.calls.filter(x=>x.name==='fail_google_contact_send').length,1);
  assert.equal(f.calls.filter(x=>x.name==='record_google_contact_outbox_result').length,0);
  await f.run('fence-worker-b');
  assert.equal(f.created,1);
});
await test('fenced success uses atomic completion, never legacy success RPC',async()=>{
  const f=await fencedDrainFixture();
  assert.equal((await f.run('fence-worker-a')).created,1);
  assert.equal(f.calls.filter(x=>x.name==='complete_google_contact_send').length,1);
  assert.equal(f.calls.filter(x=>x.name==='record_google_contact_outbox_result'&&x.args.p_succeeded).length,0);
});
await test('current temporary failure uses fenced failure RPC only',async()=>{
  const f=await fencedDrainFixture({createStatus:503});
  assert.equal((await f.run('fence-worker-a')).failed,1);
  const failures=f.calls.filter(x=>x.name==='fail_google_contact_send');
  assert.equal(failures.length,1);
  assert.equal(failures[0].args.p_error_code,'google_contacts_create_result_unknown');
  assert.equal(f.calls.filter(x=>x.name==='record_google_contact_outbox_result').length,0);
});
await test('missing or stale generation prevents any fenced provider create', async () => {
  for (const options of [{legacy:true},{stale:true}]) {
    const f = await fencedDrainFixture(options);
    assert.equal((await f.run('fence-worker-a')).unrecorded,1);
    assert.equal(f.created,0);
    assert.equal(f.calls.filter(x=>x.name==='record_google_contact_outbox_result').length,0);
    assert.equal(f.calls.filter(x=>x.name==='prepare_google_contact_send').length,0);
  }
});



function distinctClaim(index) {
  return job({outbox_id:'c2222222-2222-4222-8222-'+String(index+1).padStart(12,'0')});
}

await test('fenced drain claims one job at a time and stops at the admission deadline', async () => {
  const f = await fencedDrainFixture({positive:true,delayMs:8000,
    claims:index=>index<6?[distinctClaim(index)]:[]});
  const result=await f.run('fence-worker-a',6);
  const claims=f.calls.filter(x=>x.name==='claim_google_contact_outbox');
  assert.ok(result.claimed>0 && result.claimed<6);
  assert.equal(result.existing,result.claimed);
  assert.equal(result.unrecorded,0);
  assert.ok(claims.every(x=>x.args.p_limit===1));
  const names=f.calls.map(x=>x.name);
  for(let i=1;i<names.length;i++) if(names[i]==='claim_google_contact_outbox') {
    assert.equal(names[i-1],'complete_google_contact_send');
  }
});

await test('fenced drain retains the count cap with a frozen clock',async()=>{
  const f=await fencedDrainFixture({positive:true,claims:index=>[distinctClaim(index)]});
  const result=await f.run('fence-worker-a',3);
  assert.equal(result.claimed,3);
  assert.equal(result.existing,3);
  assert.equal(f.calls.filter(x=>x.name==='claim_google_contact_outbox').length,3);
});
await test('fenced drain stops on empty, repeated or malformed single claims',async()=>{
  const empty=await fencedDrainFixture({claims:()=>[]});
  assert.equal((await empty.run('fence-worker-a',10)).claimed,0);
  for(const claims of [()=>[job()],()=>[job(),distinctClaim(1)],()=>({bad:true})]){
    const f=await fencedDrainFixture({positive:true,claims});
    await assert.rejects(f.run('fence-worker-a',10),e=>e.code==='google_contact_job_invalid');
    assert.ok(f.calls.filter(x=>x.name==='claim_google_contact_outbox').length<=2);
    assert.equal(f.created,0);
  }
});
await test('slow single job cannot reserve a send permit without enough lease budget',async()=>{
  const f=await fencedDrainFixture({delayMs:12000});
  const r=await f.run('fence-worker-a');
  assert.equal(r.failed,1);
  assert.equal(r.results[0].errorCode,'google_contacts_lease_budget_insufficient');
  assert.equal(f.calls.filter(x=>x.name==='prepare_google_contact_send').length,0);
  assert.equal(f.created,0);
});
await test('late permit response never triggers a POST and retains the durable intent',async()=>{
  const f=await fencedDrainFixture({delayMs:4000,reserveDelayMs:70000});
  const r=await f.run('fence-worker-a');
  assert.equal(r.failed,1);
  assert.equal(r.results[0].errorCode,'google_contacts_create_result_unknown');
  assert.equal(f.calls.filter(x=>x.name==='prepare_google_contact_send').length,1);
  assert.equal(f.calls.filter(x=>x.name==='finish_google_contact_send').length,0);
  assert.equal(f.created,0);
});


await test('expiry after the POST retains the fence and allows positive reconciliation', async()=>{
  const f=await fencedDrainFixture({delayMs:4000,createDelayMs:100000,enforceLease:true});
  const first=await f.run('fence-worker-a');
  assert.equal(first.unrecorded,1);
  assert.equal(f.created,1);
  assert.equal((await f.run('fence-worker-b')).failed,1);
  assert.equal(f.created,1);
  f.positive();
  assert.equal((await f.run('fence-worker-c')).existing,1);
  assert.equal(f.created,1);
  assert.equal(f.calls.filter(x=>x.name==='finish_google_contact_send').length,0);
});

async function recoveryRetryFixture(options={}) {
  const generation='d3333333-3333-4333-8333-333333333333';
  const attemptId='d4444444-4444-4444-8444-444444444444';
  const row={artistId,integrationKey:'google_calendar_vladimir',accountEmail:'artist@example.test',
    generation,attemptId,attemptCount:1};
  const envelope=await encryptTokenRecord({
    refreshToken:'test-refresh',accountEmail:row.accountEmail,
    scope:'https://www.googleapis.com/auth/calendar.events '+GOOGLE_CONTACTS_SCOPE,
    oauthGeneration:generation,
  },encryptionKey);
  const env={GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED:options.disabled?'false':'true',
    SUPABASE_URL:'https://example.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'service-role-test',
    GOOGLE_OAUTH_CLIENT_ID:'test-client',GOOGLE_OAUTH_CLIENT_SECRET:'test-google-oauth-secret',
    CALENDAR_TOKEN_ENCRYPTION_KEY:encryptionKey,
    CALENDAR_OAUTH_TOKENS:{get:async key=>{
      assert.equal(key,'artist:'+artistId+':contacts:'+generation);return envelope;
    }}};
  const calls=[];let completed=false,attempt=0;
  const fetchImpl=async(url,init={})=>{
    const value=String(url);
    calls.push({url:value,args:value.includes('/rpc/')?JSON.parse(init.body||'{}'):null});
    if(value.includes('/rpc/')){
      const name=value.split('/').pop();
      const args=JSON.parse(init.body||'{}');
      assert.equal(init.redirect,'manual');
      if(name==='claim_google_contacts_recovery_checks'){
        if(completed)return Response.json([]);
        attempt++;
        return Response.json([{...row,attemptCount:attempt}]);
      }
      if(name==='read_google_contacts_oauth_binding')return Response.json({...row,enabled:true,
        bindingUpdatedAt:'2026-12-09T10:00:00.000Z',observedAt:'2026-12-09T10:00:01.000Z'});
      if(name==='recover_google_contacts_after_oauth'){
        assert.equal(args.p_generation,generation);
        completed=true;
        return Response.json(2);
      }
      if(name==='record_google_contacts_recovery_check_failure'){
        assert.equal(args.p_attempt_id,attemptId);
        assert.equal(args.p_generation,generation);
        return Response.json(!options.stale);
      }
      throw Error('unexpected RPC');
    }
    if(value==='https://oauth2.googleapis.com/token'){
      if(options.revoked)return Response.json({error:'invalid_grant'},{status:400});
      return Response.json({access_token:'test-access'});
    }
    if(value==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({
      email:row.accountEmail,email_verified:true});
    if(value.includes('people.googleapis.com/v1/people/me/connections')){
      return Response.json({totalPeople:0},{status:options.transient&&attempt===1?503:200});
    }
    throw Error('unexpected provider write');
  };
  return {calls,run:()=>drainGoogleContactsRecoveryChecks(env,{fetchImpl})};
}
await test('scheduled recovery is disabled by default without any network I/O',async()=>{
  const f=await recoveryRetryFixture({disabled:true});
  assert.equal((await f.run()).claimed,0);
  assert.equal(f.calls.length,0);
});
await test('scheduled recovery retries a transient failure and settles only once',async()=>{
  const f=await recoveryRetryFixture({transient:true});
  assert.equal((await f.run()).failed,1);
  assert.equal(f.calls.find(x=>x.url.endsWith('/record_google_contacts_recovery_check_failure')).args.p_error,'temporary');
  assert.equal((await f.run()).verified,1);
  assert.equal((await f.run()).claimed,0);
  assert.equal(f.calls.filter(x=>x.url.endsWith('/recover_google_contacts_after_oauth')).length,1);
});
await test('scheduled recovery records revoked grant as authorization, never requeues',async()=>{
  const f=await recoveryRetryFixture({revoked:true});
  assert.equal((await f.run()).failed,1);
  assert.equal(f.calls.find(x=>x.url.endsWith('/record_google_contacts_recovery_check_failure')).args.p_error,'authorization');
  assert.equal(f.calls.filter(x=>x.url.endsWith('/recover_google_contacts_after_oauth')).length,0);
});
await test('scheduled recovery distinguishes stale failure receipt',async()=>{
  const f=await recoveryRetryFixture({transient:true,stale:true});
  const result=await f.run();
  assert.equal(result.stale,1);
  assert.equal(result.failed,0);
});

if (failures) {
  console.error(`\n${failures} Google Contacts test(s) failed, ${passes} passed.`);
  process.exit(1);
}
console.log(`Google Contacts Worker tests passed: ${passes} cases.`);
