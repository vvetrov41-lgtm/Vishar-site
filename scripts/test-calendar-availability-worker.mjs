import assert from 'node:assert/strict';
import {
  buildGoogleAvailabilityEvent,
  createGoogleAvailabilityProvider,
  stableGoogleAvailabilityEventId,
} from '../workers/lib/google-calendar-availability.js';
import { drainCalendarAvailabilityOutbox } from '../workers/lib/calendar-availability-drain.js';
import {
  CalendarConnectorError,
  encryptTokenRecord,
  stableGoogleEventId,
  validateCalendarRoute,
} from '../workers/lib/google-calendar.js';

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
const vladimirId = 'a1111111-1111-4111-8111-111111111111';
const kristinaId = 'a2222222-2222-4222-8222-222222222222';
const blockId = 'f1111111-1111-4111-8111-111111111111';
const sharedCalendarId = 'info@labeltattooprivate.co.uk';

const env = {
  GOOGLE_OAUTH_CLIENT_ID: 'test-client-id',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-client-secret',
  CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
  VLADIMIR_ARTIST_ID: vladimirId,
  VLADIMIR_GOOGLE_EMAIL: 'vladimir@example.test',
  KRISTINA_ARTIST_ID: kristinaId,
  KRISTINA_GOOGLE_EMAIL: 'kristina@example.test',
};

function routeFor(
  artistId = vladimirId,
  outboxId = 'availability-outbox-1',
  kind = 'calendar_availability_create',
) {
  const isVladimir = artistId === vladimirId;
  return {
    outbox_id: outboxId,
    artist_id: artistId,
    kind,
    integration_type: 'calendar',
    provider: 'google',
    integration_key: isVladimir ? 'google_calendar_vladimir' : 'google_calendar_kristina',
    external_account_label: isVladimir ? 'vladimir@example.test' : 'kristina@example.test',
    configuration: {
      calendar_id: 'primary',
      oauth_scope: 'calendar.events',
      connection_mode: 'worker_oauth',
    },
  };
}

function job(overrides = {}) {
  return {
    outbox_id: 'availability-outbox-1',
    artist_id: vladimirId,
    kind: 'calendar_availability_create',
    availability_block_id: blockId,
    calendar_version: 2,
    current_calendar_version: 2,
    attempt_count: 0,
    max_attempts: 8,
    block_kind: 'holiday',
    start_at: '2026-10-23T23:00:00.000Z',
    end_at: '2026-10-28T00:00:00.000Z',
    is_all_day: true,
    artist_timezone: 'Europe/London',
    calendar_event_id: null,
    cancelled: false,
    job_valid: true,
    obsolete: false,
    note: 'must never reach Google',
    ...overrides,
  };
}

await test('availability event ids are deterministic, artist-scoped and namespaced away from appointments', async () => {
  const first = await stableGoogleAvailabilityEventId(vladimirId, blockId);
  const replay = await stableGoogleAvailabilityEventId(vladimirId, blockId);
  const otherArtist = await stableGoogleAvailabilityEventId(kristinaId, blockId);
  const appointment = await stableGoogleEventId(vladimirId, blockId);
  assert.equal(first, replay);
  assert.notEqual(first, otherArtist);
  assert.notEqual(first, appointment);
  assert.match(first, /^[0-9a-v]{5,1024}$/);
});

await test('all-day Time Off stays on artist-local calendar dates across the London DST change', async () => {
  const event = buildGoogleAvailabilityEvent(job());
  assert.deepEqual(event.start, { date: '2026-10-24' });
  assert.deepEqual(event.end, { date: '2026-10-28' });
  assert.equal(event.status, 'confirmed');
  assert.equal(event.transparency, 'opaque');
  assert.equal(event.visibility, 'private');
  assert.equal(event.summary, 'Time off · Holiday');
  assert.ok(!JSON.stringify(event).includes('must never reach Google'));
  assert.ok(!JSON.stringify(event).toLowerCase().includes('note'));
});

await test('partial-day Time Off uses exact instants with the artist timezone', async () => {
  const event = buildGoogleAvailabilityEvent(job({
    block_kind: 'personal',
    start_at: '2026-08-20T08:30:00.000Z',
    end_at: '2026-08-20T12:45:00.000Z',
    is_all_day: false,
  }));
  assert.deepEqual(event.start, {
    dateTime: '2026-08-20T08:30:00.000Z',
    timeZone: 'Europe/London',
  });
  assert.deepEqual(event.end, {
    dateTime: '2026-08-20T12:45:00.000Z',
    timeZone: 'Europe/London',
  });
  assert.equal(event.summary, 'Time off · Personal');
});

await test('new Time Off create retries reuse one deterministic event id', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (calls.length === 1) return Response.json({}, { status: 409 });
    return Response.json({ id: calls[0].body.id, status: 'confirmed' });
  };
  const provider = createGoogleAvailabilityProvider({ accessToken: 'access', fetchImpl });
  const result = await provider.createEvent(job());
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[1].method, 'PATCH');
  assert.equal(result.providerEventId, calls[0].body.id);
});

await test('shared Time Off projection also removes the old deterministic primary copy', async () => {
  const calls = [];
  const provider = createGoogleAvailabilityProvider({
    accessToken: 'access',
    calendarId: sharedCalendarId,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
      if (init.method === 'POST') return Response.json({ id: JSON.parse(init.body).id, status: 'confirmed' });
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      throw new Error(`unexpected ${init.method}`);
    },
  });
  await provider.createEvent(job());
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /calendars\/info%40labeltattooprivate\.co\.uk\/events/);
  assert.match(calls[1].url, /calendars\/primary\/events/);
});

await test('Time Off update can recover a provider event even when the local event id was never acknowledged', async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    calls.push(init.method);
    if (calls.length === 1) return Response.json({}, { status: 404 });
    const body = JSON.parse(init.body);
    return Response.json({ id: body.id, status: 'confirmed' });
  };
  const provider = createGoogleAvailabilityProvider({ accessToken: 'access', fetchImpl });
  const result = await provider.updateEvent(job({ kind: 'calendar_availability_update' }));
  assert.deepEqual(calls, ['PATCH', 'POST']);
  assert.ok(result.providerEventId);
});

await test('Time Off cancel derives the stable event id and treats an already-missing event as success', async () => {
  let requestedUrl = '';
  const provider = createGoogleAvailabilityProvider({
    accessToken: 'access',
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      assert.equal(init.method, 'DELETE');
      return new Response(null, { status: 404 });
    },
  });
  const result = await provider.cancelEvent(job({
    kind: 'calendar_availability_cancel',
    cancelled: true,
  }));
  assert.equal(result.cancelled, true);
  assert.ok(requestedUrl.includes(result.providerEventId));
});

await test('successful HTTP responses that remain cancelled are rejected instead of acknowledged', async () => {
  const provider = createGoogleAvailabilityProvider({
    accessToken: 'access',
    fetchImpl: async () => Response.json({ id: 'cancelled-event', status: 'cancelled' }),
  });
  await assert.rejects(
    provider.createEvent(job()),
    (error) => error instanceof CalendarConnectorError && error.code === 'calendar_provider_rejected',
  );
});

await test('Kristina Time Off route remains exact with no Vladimir fallback', async () => {
  const kristinaJob = job({
    artist_id: kristinaId,
    kind: 'calendar_availability_create',
  });
  assert.equal(validateCalendarRoute(routeFor(kristinaId), kristinaJob, env).calendarId, 'primary');
  const sharedRoute = routeFor(kristinaId);
  sharedRoute.configuration.calendar_id = sharedCalendarId;
  assert.equal(validateCalendarRoute(sharedRoute, kristinaJob, env).calendarId, sharedCalendarId);
  await assert.rejects(
    async () => validateCalendarRoute(routeFor(vladimirId), kristinaJob, env),
    (error) => error.code === 'provider_route_invalid',
  );
});

for (const mode of ['rotated', 'retargeted', 'versioned', 'legacy']) await test('availability drain retires stale versions and sends only the current Kristina block' + ' (' + mode + ')', async () => {
  const fenced = mode !== 'legacy';
  let refreshed = false;
  const generation='d3333333-3333-4333-8333-333333333333';
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-kristina',
    scope: 'https://www.googleapis.com/auth/calendar.events' + (fenced?' https://www.googleapis.com/auth/contacts':''),
    oauthGeneration: fenced?generation:undefined,
    accountEmail: 'kristina@example.test',
  }, encryptionKey);
  const rpcCalls = [];
  const googleCalls = [];
  const drainEnv = {
    ...env,
    GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED:fenced?'true':'false',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
    CALENDAR_OAUTH_TOKENS: {
      get: async (key) => {
        assert.equal(key,`artist:${kristinaId}`+(fenced?':contacts:'+generation:''));
        return tokenEnvelope;
      },
    },
  };

  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      rpcCalls.push({ name, args });
      if (name === 'claim_calendar_availability_outbox') {
        return Response.json([
          job({
            outbox_id: 'availability-stale',
            artist_id: kristinaId,
            calendar_version: 1,
            current_calendar_version: 2,
            obsolete: true,
          }),
          job({
            outbox_id: 'availability-current',
            artist_id: kristinaId,
          }),
        ]);
      }
      if (name === 'resolve_outbox_route') {
        const destination = routeFor(kristinaId, args.p_outbox_id);
        if (refreshed && mode === 'retargeted') destination.configuration.calendar_id = 'other@example.test';
        return Response.json([destination]);
      }
      if (fenced && ['inspect_google_contacts_oauth_connection','read_google_contacts_oauth_binding'].includes(name)) {
        const route=routeFor(kristinaId);
        return Response.json({artistId:kristinaId,integrationKey:route.integration_key,
          accountEmail:route.external_account_label,
          generation: refreshed && mode === 'rotated' ? 'd4444444-4444-4444-8444-444444444444' : generation,
          integrationId:'d6666666-6666-4666-8666-666666666666',enabled:true,
          bindingUpdatedAt:'2026-12-09T10:00:00.000Z',observedAt:'2026-12-09T10:00:01.000Z'});
      }
      if (name === 'record_calendar_availability_outbox_result') {
        return Response.json({ status: 'succeeded' });
      }
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value === 'https://oauth2.googleapis.com/token') {
      refreshed = true;
      return Response.json({ access_token: 'access-token' });
    }
    if (value.startsWith('https://www.googleapis.com/calendar/v3/')) {
      googleCalls.push({ url: value, init });
      const body = JSON.parse(init.body);
      return Response.json({ id: body.id, status: 'confirmed' });
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainCalendarAvailabilityOutbox(drainEnv, {
    fetchImpl,
    workerId: 'calendar-availability-worker-test',
  });
  assert.equal(refreshed, true);
  if (mode === 'rotated' || mode === 'retargeted') {
    assert.equal(googleCalls.length, 0, 'changed binding must stop the Calendar request');
    assert.equal(result.failed, 1);
    assert.equal(rpcCalls.at(-1).args.p_succeeded, false);
    return;
  }
  assert.equal(rpcCalls.filter(x=>x.name==='read_google_contacts_oauth_binding').length,fenced?3:0);
  assert.equal(rpcCalls.filter(x=>x.name==='resolve_outbox_route').length,fenced?2:1);
  assert.equal(result.claimed, 2);
  assert.equal(result.obsolete, 1);
  assert.equal(result.succeeded, 1);
  assert.equal(googleCalls.length, 1);

  const acknowledgements = rpcCalls.filter(
    (call) => call.name === 'record_calendar_availability_outbox_result',
  );
  assert.equal(acknowledgements.length, 2);
  assert.equal(acknowledgements[0].args.p_outbox_id, 'availability-stale');
  assert.equal(acknowledgements[1].args.p_outbox_id, 'availability-current');
  assert.equal(acknowledgements[1].args.p_succeeded, true);
  assert.ok(acknowledgements[1].args.p_event_id);
});

for (const accessible of [true, false]) {
  await test(accessible ? 'Vladimir personal Time Off is never projected into the studio calendar'
    : 'Worker does not acknowledge suppression when studio access is missing', async () => {
    const tokenEnvelope = await encryptTokenRecord({
      refreshToken: 'refresh-vladimir',
      scope: 'https://www.googleapis.com/auth/calendar.events',
      accountEmail: 'vladimir@example.test',
    }, encryptionKey);
    const calls = [];
    const acknowledgements = [];
    const personal = job({ block_kind: 'personal' });
    const route = routeFor();
    route.configuration.calendar_id = sharedCalendarId;
    const result = await drainCalendarAvailabilityOutbox({
      ...env,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
      CALENDAR_OAUTH_TOKENS: { get: async () => tokenEnvelope },
    }, {
      workerId: 'calendar-availability-private-test',
      fetchImpl: async (url, init = {}) => {
        const value = String(url);
        if (value.includes('/rest/v1/rpc/')) {
          const name = value.split('/').pop();
          if (name === 'claim_calendar_availability_outbox') return Response.json([personal]);
          if (name === 'resolve_outbox_route') return Response.json([route]);
          if (name === 'record_calendar_availability_outbox_result') {
            acknowledgements.push(JSON.parse(init.body));
            return Response.json({ status: acknowledgements.at(-1).p_succeeded ? 'succeeded' : 'dead' });
          }
          throw new Error('unexpected RPC');
        }
        if (value === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'access-token' });
        calls.push({ url: value, method: init.method || 'GET' });
        if (init.method === 'GET' && new URL(value).pathname.endsWith('/events')) {
          return accessible
            ? Response.json({ kind: 'calendar#events', accessRole: 'writer', items: [] })
            : Response.json({ error: { code: 404, message: 'Not Found' } }, { status: 404 });
        }
        if (init.method === 'GET') return new Response(null, { status: 404 });
        return Response.json({ id: 'unexpected-studio-copy', status: 'confirmed' });
      },
    });
    assert.equal(result.succeeded, accessible ? 1 : 0);
    assert.equal(result.failed, accessible ? 0 : 1);
    assert.equal(acknowledgements.length, 1);
    assert.equal(acknowledgements[0].p_succeeded, accessible);
    assert.equal(calls.length, 2);
    assert.ok(calls.every(c => c.method === 'GET'));
    assert.match(calls[0].url, /calendars\/info%40labeltattooprivate\.co\.uk\/events\/vishar/);
    assert.equal(acknowledgements[0].p_event_id, null);
    assert.equal(acknowledgements[0].p_error_code, accessible ? 'calendar_projection_suppressed' : 'calendar_provider_rejected');
  });
}

await test('private cleanup deletes only a verified CRM-owned studio projection with an ETag', async () => {
  const personal = job({ block_kind: 'personal' });
  const id = await stableGoogleAvailabilityEventId(personal.artist_id, personal.availability_block_id);
  const calls = [];
  const provider = createGoogleAvailabilityProvider({
    accessToken: 'access', calendarId: sharedCalendarId,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method, headers: init.headers });
      if (init.method === 'GET') return Response.json({
        ...buildGoogleAvailabilityEvent(personal, { eventId: id, includeId: true }), etag: '"current"',
      });
      return new Response(null, { status: 204 });
    },
  });
  await provider.removeOwnedStudioProjection(personal);
  assert.deepEqual(calls.map(c => c.method), ['GET', 'DELETE']);
  assert.ok(calls.every(c => c.url.includes('info%40labeltattooprivate.co.uk')));
  assert.equal(calls[1].headers['If-Match'], '"current"');
});

await test('private cleanup refuses native or foreign events and newer projections', async () => {
  const personal = job({ block_kind: 'personal' });
  const id = await stableGoogleAvailabilityEventId(personal.artist_id, personal.availability_block_id);
  const original = buildGoogleAvailabilityEvent(personal, { eventId: id, includeId: true });
  for (const [body, code] of [
    [{ ...original, extendedProperties: {}, etag: '"current"' }, 'calendar_event_identity_mismatch'],
    [{ ...original, extendedProperties: { private: { ...original.extendedProperties.private, visharArtistId: kristinaId } }, etag: '"current"' }, 'calendar_event_identity_mismatch'],
    [{ ...original, extendedProperties: { private: { ...original.extendedProperties.private, visharCalendarVersion: '3' } }, etag: '"current"' }, 'calendar_provider_unavailable'],
  ]) {
    const methods = [];
    const provider = createGoogleAvailabilityProvider({
      accessToken: 'access', calendarId: sharedCalendarId,
      fetchImpl: async (_url, init) => { methods.push(init.method); return Response.json(body); },
    });
    await assert.rejects(provider.removeOwnedStudioProjection(personal), error => error.code === code);
    assert.deepEqual(methods, ['GET']);
  }
  const primary = createGoogleAvailabilityProvider({
    accessToken: 'access', calendarId: 'primary',
    fetchImpl: async () => { throw new Error('primary calendar must not be contacted'); },
  });
  await assert.rejects(primary.removeOwnedStudioProjection(personal), error => error.code === 'provider_route_invalid');
});

await test('private cleanup never deletes an event with an unverified stored identity', async () => {
  const provider = createGoogleAvailabilityProvider({
    accessToken: 'access', calendarId: sharedCalendarId,
    fetchImpl: async () => { throw new Error('foreign event must not be contacted'); },
  });
  await assert.rejects(provider.removeOwnedStudioProjection(job({
    block_kind: 'personal', calendar_event_id: 'native-personal-event',
  })), error => error.code === 'calendar_event_identity_mismatch');
});

await test('inaccessible studio cannot be mistaken for a missing projection', async () => {
  const personal = job({ block_kind: 'personal' });
  const calls = [];
  const provider = createGoogleAvailabilityProvider({
    accessToken: 'access', calendarId: sharedCalendarId,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method });
      return Response.json({ error: { code: 404, message: 'Not Found' } }, { status: 404 });
    },
  });
  await assert.rejects(provider.removeOwnedStudioProjection(personal),
    error => error.code === 'calendar_provider_rejected');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.method === 'GET'));
});

await test('404 and 410 cleanup require writable complete empty studio result after read or delete', async () => {
  const personal = job({ block_kind: 'personal' });
  const id = await stableGoogleAvailabilityEventId(personal.artist_id, personal.availability_block_id);
  const original = buildGoogleAvailabilityEvent(personal, { eventId: id, includeId: true });
  const empty = { kind: 'calendar#events', accessRole: 'writer', items: [] };
  for (const status of [404, 410]) {
    for (const [response, code] of [
      [() => Response.json(empty), null],
      [() => Response.json({ ...empty, accessRole: 'owner' }), null],
      [() => new Response(null, { status: 404 }), 'calendar_provider_rejected'],
      [() => Response.json({ ...empty, accessRole: 'reader' }), 'calendar_provider_rejected'],
      [() => Response.json({ ...empty, accessRole: 'writerWithoutPrivateAccess' }), 'calendar_provider_rejected'],
      [() => Response.json({ ...empty, items: [original] }), 'calendar_provider_unavailable'],
      [() => Response.json({ accessRole: 'writer' }), 'calendar_provider_unavailable'],
      [() => new Response(null, { status: 503 }), 'calendar_provider_unavailable'],
      [() => new Response(null, { status: 401 }), 'calendar_oauth_expired'],
    ]) {
      for (const afterDelete of [false, true]) {
        const calls = [];
        const provider = createGoogleAvailabilityProvider({
          accessToken: 'access', calendarId: sharedCalendarId,
          fetchImpl: async (url, init) => {
            const value = new URL(url);
            calls.push({ url: value, method: init.method, headers: init.headers });
            assert.ok(value.pathname.includes('/calendars/info%40labeltattooprivate.co.uk/events'));
            if (value.pathname.endsWith('/events')) return response();
            if (afterDelete && init.method === 'GET') return Response.json({ ...original, etag: '"old"' });
            return new Response(null, { status });
          },
        });
        if (code) await assert.rejects(provider.removeOwnedStudioProjection(personal), error => error.code === code);
        else await provider.removeOwnedStudioProjection(personal);
        assert.deepEqual(calls.map(c => c.method), afterDelete ? ['GET', 'DELETE', 'GET'] : ['GET', 'GET']);
        const probe = calls.at(-1);
        assert.equal(probe.url.searchParams.get('privateExtendedProperty'), 'visharAvailabilityBlockId=' + personal.availability_block_id);
        assert.equal(probe.url.searchParams.get('showDeleted'), 'false');
        assert.equal(probe.headers.Authorization, 'Bearer access');
        if (afterDelete) assert.equal(calls[1].headers['If-Match'], '"old"');
      }
    }
  }
});

await test('absence proof follows empty continuation pages and stays fail-closed', async () => {
  const personal = job({ block_kind: 'personal' });
  const empty = { kind: 'calendar#events', accessRole: 'writer', items: [] };
  const cases = [
    // Google can return an empty filtered page that still has a token.
    { pages: [{ ...empty, nextPageToken: 't1' }, empty], code: null, tokens: [null, 't1'] },
    { pages: [{ ...empty, nextPageToken: 't1' }, { ...empty, nextPageToken: 't2' }, { ...empty, nextPageToken: '' }], code: null, tokens: [null, 't1', 't2'] },
    { pages: [{ ...empty, nextPageToken: 't1' }, { ...empty, items: [{ id: 'x', status: 'confirmed' }] }], code: 'calendar_provider_unavailable' },
    { pages: [{ ...empty, nextPageToken: 't1' }, { ...empty, nextPageToken: 't1' }], code: 'calendar_provider_unavailable' },
    { pages: [{ ...empty, nextPageToken: 't1' }, { ...empty, accessRole: 'reader' }], code: 'calendar_provider_rejected' },
    { pages: [{ ...empty, nextPageToken: 't1' }, { kind: 'calendar#events', accessRole: 'writer' }], code: 'calendar_provider_unavailable' },
    { pages: [{ ...empty, nextPageToken: 7 }], code: 'calendar_provider_unavailable' },
    { pages: [{ ...empty, nextPageToken: 'x'.repeat(1025) }], code: 'calendar_provider_unavailable' },
    { pages: Array.from({ length: 10 }, (_, i) => ({ ...empty, nextPageToken: 'p' + i })), code: 'calendar_provider_unavailable', calls: 10 },
    { pages: [{ ...empty, nextPageToken: 't1' }, 503], code: 'calendar_provider_unavailable' },
  ];
  for (const c of cases) {
    const lists = [];
    let index = 0;
    const provider = createGoogleAvailabilityProvider({
      accessToken: 'access', calendarId: sharedCalendarId,
      fetchImpl: async (url, init) => {
        const value = new URL(url);
        assert.equal(init.method, 'GET', 'absence proof never mutates');
        if (!value.pathname.endsWith('/events')) return new Response(null, { status: 404 });
        lists.push(value.searchParams.get('pageToken'));
        assert.equal(value.searchParams.get('privateExtendedProperty'), 'visharAvailabilityBlockId=' + personal.availability_block_id);
        assert.equal(value.searchParams.get('showDeleted'), 'false');
        const page = c.pages[index++];
        assert.ok(page !== undefined, 'no request past the bound');
        return page === 503 ? new Response(null, { status: 503 }) : Response.json(page);
      },
    });
    if (c.code) await assert.rejects(provider.removeOwnedStudioProjection(personal), error => error.code === c.code);
    else await provider.removeOwnedStudioProjection(personal);
    if (c.tokens) assert.deepEqual(lists, c.tokens);
    if (c.calls) assert.equal(lists.length, c.calls);
  }
});

if (failures) {
  console.error(`\n${failures} Calendar Time Off Worker test(s) failed, ${passes} passed.`);
  process.exit(1);
}

console.log(`Calendar Time Off Worker tests passed: ${passes} cases covering DST-safe all-day projection, privacy, deterministic recovery, Kristina routing and stale-job draining.`);
