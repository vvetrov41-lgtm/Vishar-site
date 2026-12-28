import assert from 'node:assert/strict';
import {
  CalendarConnectorError,
  buildGoogleEvent,
  createGoogleCalendarProvider,
  decryptTokenRecord,
  encryptTokenRecord,
  loadArtistRefreshToken,
  loadArtistTokenRecord,
  refreshGoogleAccessToken,
  stableGoogleEventId,
  validateCalendarRoute,
} from '../workers/lib/google-calendar.js';
import { calendarProjectionForAppointment, drainCalendarOutbox } from '../workers/lib/calendar-drain.js';
import { loadCalendarConnectionCredential } from '../workers/lib/google-contacts-connection.js';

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
const otherEncryptionKey = base64Url(Uint8Array.from({ length: 32 }, (_, index) => 31 - index));
const vladimirId = 'a1111111-1111-4111-8111-111111111111';
const kristinaId = 'a2222222-2222-4222-8222-222222222222';
const sessionId = 'b1111111-1111-4111-8111-111111111111';
const wisteriaLabelId = '0df5fe2d-13a3-42ae-8e07-8dc2c62c97a1';
const sharedCalendarId = 'info@labeltattooprivate.co.uk';
const sharedWisteriaLabelId = 'bfbf0ae9-bf7f-4035-9e96-b66cbf2648df';

// The Worker no longer carries per-artist bindings: every artist-specific value
// arrives on the backend-only outbox route, so onboarding an artist adds a
// database row rather than a Worker variable.
const env = {
  GOOGLE_OAUTH_CLIENT_ID: 'test-client-id',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-client-secret',
  CALENDAR_TOKEN_ENCRYPTION_KEY: encryptionKey,
  CRM_APPOINTMENTS_URL: 'https://vishar-crm-staging.pages.dev/#/appointments',
};

const samId = 'd629dab2-4d89-4f0c-bb96-34eb6f44eedc';

const ARTIST_ROUTES = {
  [vladimirId]: {
    slug: 'vladimir',
    account: 'vvetrov41@gmail.com',
    presentation: {
      event_visibility: 'public',
      event_display_name: 'Vladimir',
      event_color_id: '9',
      event_label_name: null,
      event_label_color: null,
    },
  },
  [kristinaId]: {
    slug: 'kristina',
    account: 'tinaakaten@gmail.com',
    presentation: {
      event_visibility: 'public',
      event_display_name: 'Kristina',
      event_color_id: null,
      event_label_name: 'Wisteria',
      event_label_color: '#b39ddb',
    },
  },
  [samId]: {
    slug: 'sam',
    account: 'sam@example.test',
    presentation: {
      event_visibility: 'public',
      event_display_name: 'Sam',
      event_color_id: null,
      event_label_name: null,
      event_label_color: null,
    },
  },
};

function routeFor(artistId = vladimirId, outboxId = 'outbox-1', kind = 'calendar_create', overrides = {}) {
  const artist = ARTIST_ROUTES[artistId];
  return {
    outbox_id: outboxId,
    artist_id: artistId,
    kind,
    integration_type: 'calendar',
    provider: 'google',
    integration_key: `google_calendar_${artist.slug}`,
    external_account_label: artist.account,
    configuration: {
      calendar_id: 'primary',
      oauth_scope: 'calendar.events',
      connection_mode: 'worker_oauth',
      artist_slug: artist.slug,
      presentation: { ...artist.presentation, ...(overrides.presentation || {}) },
      ...(overrides.configuration || {}),
    },
  };
}

function job(overrides = {}) {
  return {
    outbox_id: 'outbox-1',
    artist_id: vladimirId,
    kind: 'calendar_create',
    session_id: sessionId,
    calendar_version: 2,
    current_calendar_version: 2,
    attempt_count: 0,
    max_attempts: 8,
    appointment_type: 'tattoo_session',
    appointment_status: 'confirmed',
    start_at: '2026-08-10T09:00:00.000Z',
    end_at: '2026-08-10T16:00:00.000Z',
    calendar_event_id: null,
    client_display_name: 'Synthetic Client',
    job_valid: true,
    obsolete: false,
    ...overrides,
  };
}

await test('AES-GCM token envelopes round-trip and reject the wrong key', async () => {
  const envelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: 'openid email https://www.googleapis.com/auth/calendar.events',
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey);
  const record = await decryptTokenRecord(envelope, encryptionKey);
  assert.equal(record.refreshToken, 'refresh-vladimir');
  await assert.rejects(
    decryptTokenRecord(envelope, otherEncryptionKey),
    (error) => error instanceof CalendarConnectorError && error.code === 'calendar_token_invalid',
  );
});

await test('stable Google event ids are deterministic and appointment-specific', async () => {
  const first = await stableGoogleEventId(vladimirId, sessionId);
  const replay = await stableGoogleEventId(vladimirId, sessionId);
  const different = await stableGoogleEventId(kristinaId, sessionId);
  assert.equal(first, replay);
  assert.notEqual(first, different);
  assert.match(first, /^[0-9a-v]{5,1024}$/);
});

await test('event projection contains trusted artist name, public visibility, Blueberry and a hash-safe CRM link', async () => {
  const event = buildGoogleEvent(job(), {
    eventId: 'vishar0123456789abcdef',
    includeId: true,
    crmReturnUrl: env.CRM_APPOINTMENTS_URL,
    visibility: 'public',
    artistDisplayName: 'Vladimir',
    colorId: '9',
  });
  assert.equal(event.id, 'vishar0123456789abcdef');
  assert.equal(event.summary, 'Vladimir · Tattoo session · Synthetic Client');
  assert.equal(event.start.timeZone, 'Europe/London');
  assert.equal(event.end.timeZone, 'Europe/London');
  assert.equal(event.visibility, 'public');
  assert.equal(event.colorId, '9');
  assert.equal(event.eventLabelId, undefined);
  assert.match(event.description, /Appointment ID:/);
  assert.match(event.description, /\?appointment=.*#\/appointments/);
  assert.ok(!JSON.stringify(event).includes('notes'));
});

await test('artist route validation is exact and keeps each artist its own styling', async () => {
  const vladimir = validateCalendarRoute(routeFor(), job());
  assert.equal(vladimir.calendarId, 'primary');
  assert.equal(vladimir.eventVisibility, 'public');
  assert.equal(vladimir.eventDisplayName, 'Vladimir');
  assert.equal(vladimir.eventColorId, '9');

  const kristina = validateCalendarRoute(
    routeFor(kristinaId),
    job({ artist_id: kristinaId }),
  );
  assert.equal(kristina.calendarId, 'primary');
  assert.equal(kristina.eventVisibility, 'public');
  assert.equal(kristina.eventDisplayName, 'Kristina');
  assert.equal(kristina.eventColorId, null);
  assert.equal(kristina.artist.eventLabelName, 'Wisteria');
  assert.equal(kristina.artist.eventLabelColor, '#b39ddb');

  const sharedKristina = validateCalendarRoute(
    routeFor(kristinaId, 'outbox-shared', 'calendar_create', {
      configuration: {
        calendar_id: sharedCalendarId,
        destination_event_label_id: sharedWisteriaLabelId,
      },
    }),
    job({ artist_id: kristinaId, outbox_id: 'outbox-shared' }),
  );
  assert.equal(sharedKristina.calendarId, sharedCalendarId);
  assert.equal(sharedKristina.eventLabelId, sharedWisteriaLabelId);

  const wrong = routeFor(kristinaId);
  wrong.outbox_id = 'outbox-1';
  await assert.rejects(
    async () => validateCalendarRoute(wrong, job()),
    (error) => error.code === 'provider_route_invalid',
  );
});

await test('video consultations use a private personal calendar; studio appointments retain their shared destination', async () => {
  const shared = validateCalendarRoute(
    routeFor(vladimirId, 'outbox-video-routing', 'calendar_create', {
      configuration: { calendar_id: sharedCalendarId },
    }),
    job({ outbox_id: 'outbox-video-routing' }),
  );
  const oauth = { eventLabelId: wisteriaLabelId };
  const video = calendarProjectionForAppointment(job({ appointment_type: 'video_consultation' }), shared, oauth);
  assert.equal(video.calendarId, 'primary');
  assert.equal(video.eventVisibility, 'private');
  assert.equal(video.eventLabelId, null);
  const videoEvent = buildGoogleEvent(job({ appointment_type: 'video_consultation' }), {
    visibility: video.eventVisibility,
    artistDisplayName: video.eventDisplayName,
  });
  assert.equal(videoEvent.visibility, 'private');

  for (const kind of ['tattoo_session', 'in_person_consultation', 'touch_up']) {
    const regular = calendarProjectionForAppointment(job({ appointment_type: kind }), shared, oauth);
    assert.equal(regular.calendarId, sharedCalendarId);
    assert.equal(regular.eventVisibility, 'public');
  }
});

await test('invalid shared calendar targets fail closed before a provider request', async () => {
  const route = routeFor(kristinaId, 'outbox-bad-target', 'calendar_create', {
    configuration: { calendar_id: 'bad target' },
  });
  await assert.rejects(
    async () => validateCalendarRoute(route, job({ artist_id: kristinaId, outbox_id: 'outbox-bad-target' })),
    (error) => error.code === 'calendar_target_invalid',
  );
});

await test('an artist the Worker has never heard of projects with no code change', async () => {
  const sam = validateCalendarRoute(
    routeFor(samId, 'outbox-sam'),
    job({ artist_id: samId, outbox_id: 'outbox-sam' }),
  );
  assert.equal(sam.artist.alias, 'sam');
  assert.equal(sam.artist.artistId, samId);
  assert.equal(sam.artist.integrationKey, 'google_calendar_sam');
  assert.equal(sam.artist.expectedEmail, 'sam@example.test');
  assert.equal(sam.eventDisplayName, 'Sam');
  assert.equal(sam.eventVisibility, 'public');
  assert.equal(sam.eventColorId, null);
});

await test('a route whose selector or slug names another artist is refused', async () => {
  const swappedKey = routeFor(samId, 'outbox-sam');
  swappedKey.integration_key = 'google_calendar_vladimir';
  await assert.rejects(
    async () => validateCalendarRoute(swappedKey, job({ artist_id: samId, outbox_id: 'outbox-sam' })),
    (error) => error.code === 'artist_route_unconfigured',
  );

  const swappedSlug = routeFor(samId, 'outbox-sam', 'calendar_create', {
    configuration: { artist_slug: 'vladimir' },
  });
  await assert.rejects(
    async () => validateCalendarRoute(swappedSlug, job({ artist_id: samId, outbox_id: 'outbox-sam' })),
    (error) => error.code === 'artist_route_unconfigured',
  );

  const noAccount = routeFor(samId, 'outbox-sam');
  noAccount.external_account_label = null;
  await assert.rejects(
    async () => validateCalendarRoute(noAccount, job({ artist_id: samId, outbox_id: 'outbox-sam' })),
    (error) => error.code === 'artist_route_unconfigured',
  );

  const notCalendarKey = routeFor(samId, 'outbox-sam');
  notCalendarKey.integration_key = 'gmail_sam';
  await assert.rejects(
    async () => validateCalendarRoute(notCalendarKey, job({ artist_id: samId, outbox_id: 'outbox-sam' })),
    (error) => error.code === 'artist_route_unconfigured',
  );
});

await test('invalid server-owned visibility, colour and label target fail closed before Google', async () => {
  await assert.rejects(
    async () => validateCalendarRoute(
      routeFor(vladimirId, 'outbox-1', 'calendar_create', {
        presentation: { event_visibility: 'world-readable' },
      }),
      job(),
    ),
    (error) => error.code === 'calendar_visibility_invalid',
  );
  await assert.rejects(
    async () => validateCalendarRoute(
      routeFor(vladimirId, 'outbox-1', 'calendar_create', {
        presentation: { event_color_id: '18' },
      }),
      job(),
    ),
    (error) => error.code === 'calendar_event_color_invalid',
  );
  await assert.rejects(
    async () => validateCalendarRoute(
      routeFor(kristinaId, 'outbox-1', 'calendar_create', {
        presentation: { event_label_color: null },
      }),
      job({ artist_id: kristinaId }),
    ),
    (error) => error.code === 'calendar_event_label_target_invalid',
  );
});

await test('token custody selects a separate encrypted envelope per artist and preserves optional label ids', async () => {
  const envelopes = new Map();
  envelopes.set(`artist:${vladimirId}`, await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: 'https://www.googleapis.com/auth/calendar.events',
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey));
  envelopes.set(`artist:${kristinaId}`, await encryptTokenRecord({
    refreshToken: 'refresh-kristina',
    scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendars.readonly',
    accountEmail: 'tinaakaten@gmail.com',
    eventLabelId: wisteriaLabelId,
  }, encryptionKey));
  const tokenEnv = {
    ...env,
    CALENDAR_OAUTH_TOKENS: { get: async (key) => envelopes.get(key) || null },
  };
  assert.equal(
    await loadArtistRefreshToken(tokenEnv, job(), routeFor()),
    'refresh-vladimir',
  );
  const kristinaRecord = await loadArtistTokenRecord(
    tokenEnv,
    job({ artist_id: kristinaId }),
    routeFor(kristinaId),
  );
  assert.equal(kristinaRecord.refreshToken, 'refresh-kristina');
  assert.equal(kristinaRecord.eventLabelId, wisteriaLabelId);

  envelopes.set(`artist:${kristinaId}`, await encryptTokenRecord({
    refreshToken: 'refresh-kristina-old',
    scope: 'https://www.googleapis.com/auth/calendar.events',
    accountEmail: 'tinaakaten@gmail.com',
  }, encryptionKey));
  const oldRecord = await loadArtistTokenRecord(
    tokenEnv,
    job({ artist_id: kristinaId }),
    routeFor(kristinaId),
  );
  assert.equal(oldRecord.refreshToken, 'refresh-kristina-old');
  assert.equal(oldRecord.eventLabelId, null);
});

// The versioned credential reader must never silently fall back to the
// mutable projection after an uncertain or changed generation.
await test('fenced Calendar credentials reject stale, missing and mismatched generations', async () => {
  const generation='d3333333-3333-4333-8333-333333333333';
  const route=routeFor();
  const binding={
    artistId:vladimirId,integrationKey:route.integration_key,
    accountEmail:route.external_account_label,generation,
    integrationId:'d6666666-6666-4666-8666-666666666666',
    bindingUpdatedAt:'2026-12-09T10:00:00.000Z',enabled:true,
    observedAt:'2026-12-09T10:00:01.000Z',
  };
  for(const mode of ['current','missing-generation','missing-envelope','wrong-generation','wrong-account','wrong-scope','rotated','changed-timestamp','backend-error']){
    const keys=[]; let reads=0;
    const envelope=await encryptTokenRecord({
      refreshToken:'versioned-refresh',accountEmail:mode==='wrong-account'?'wrong@example.test':binding.accountEmail,
      scope:mode==='wrong-scope'?'https://www.googleapis.com/auth/contacts':
        'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/contacts',
      oauthGeneration:mode==='wrong-generation'?'d4444444-4444-4444-8444-444444444444':generation,
      eventLabelId:wisteriaLabelId,
    },encryptionKey);
    const tokenEnv={...env,GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED:'true',
      SUPABASE_URL:'https://example.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role',
      CALENDAR_OAUTH_TOKENS:{get:async key=>{
        keys.push(key);
        assert.equal(key,'artist:'+vladimirId+':contacts:'+generation);
        return mode==='missing-envelope'?null:envelope;
      }}};
    const fetchImpl=async(url,init)=>{
      assert.equal(init.redirect,'manual');
      assert.equal(JSON.parse(init.body).p_artist_id,vladimirId);
      if(String(url).endsWith('/inspect_google_contacts_oauth_connection')) {
        if(mode==='backend-error') return Response.json({}, {status:503});
        return Response.json({...binding,generation:mode==='missing-generation'?null:generation});
      }
      assert.ok(String(url).endsWith('/read_google_contacts_oauth_binding'));
      reads++;
      if(mode==='rotated'&&reads===2) return Response.json({}, {status:409});
      return Response.json({...binding,bindingUpdatedAt:mode==='changed-timestamp'&&reads===2?
        '2026-12-09T10:00:02.000Z':binding.bindingUpdatedAt});
    };
    if(mode==='current'){
      const { credential: record } = await loadCalendarConnectionCredential(tokenEnv,job(),route,fetchImpl);
      assert.equal(record.refreshToken,'versioned-refresh');
      assert.equal(record.eventLabelId,wisteriaLabelId);
      assert.equal(reads,2);
      assert.equal(keys.length,1);
    } else {
      await assert.rejects(loadCalendarConnectionCredential(tokenEnv,job(),route,fetchImpl));
      assert.ok(keys.every(key=>key.endsWith(':contacts:'+generation)));
    }
  }
});

await test('refresh-token exchange stays server-side and maps invalid_grant safely', async () => {
  const successFetch = async (_url, init) => {
    assert.equal(init.method, 'POST');
    assert.match(String(init.body), /grant_type=refresh_token/);
    return Response.json({ access_token: 'access-token', expires_in: 3600 });
  };
  assert.equal(await refreshGoogleAccessToken(env, 'refresh', successFetch), 'access-token');

  const expiredFetch = async () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  await assert.rejects(
    refreshGoogleAccessToken(env, 'refresh', expiredFetch),
    (error) => error.code === 'calendar_oauth_expired',
  );
});

await test('Google 403 rate-limit reasons remain transient', async () => {
  const provider = createGoogleCalendarProvider({
    accessToken: 'access',
    fetchImpl: async () => Response.json({
      error: {
        errors: [{ domain: 'usageLimits', reason: 'rateLimitExceeded' }],
        code: 403,
      },
    }, { status: 403 }),
  });
  await assert.rejects(
    provider.createEvent(job()),
    (error) => error.code === 'calendar_provider_unavailable',
  );
});

await test('Google 403 permission failures remain permanent', async () => {
  const provider = createGoogleCalendarProvider({
    accessToken: 'access',
    fetchImpl: async () => Response.json({
      error: {
        errors: [{ domain: 'calendar', reason: 'forbiddenForNonOrganizer' }],
        code: 403,
      },
    }, { status: 403 }),
  });
  await assert.rejects(
    provider.createEvent(job()),
    (error) => error.code === 'calendar_provider_rejected',
  );
});

await test('create retries reuse one deterministic event id and preserve Blueberry styling', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (calls.length === 1) return Response.json({}, { status: 409 });
    return Response.json({ id: calls[0].body.id });
  };
  const provider = createGoogleCalendarProvider({
    accessToken: 'access',
    eventVisibility: 'public',
    artistDisplayName: 'Vladimir',
    eventColorId: '9',
    fetchImpl,
  });
  const result = await provider.createEvent(job());
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[1].method, 'PATCH');
  assert.equal(calls[0].body.visibility, 'public');
  assert.equal(calls[1].body.visibility, 'public');
  assert.equal(calls[0].body.colorId, '9');
  assert.equal(calls[1].body.colorId, '9');
  assert.equal(calls[0].body.summary, 'Vladimir · Tattoo session · Synthetic Client');
  assert.equal(result.providerEventId, calls[0].body.id);
  assert.match(calls[1].url, new RegExp(`${calls[0].body.id}\\?sendUpdates=none$`));
});

await test('shared destination writes there first and removes the old deterministic primary projection', async () => {
  const calls = [];
  const provider = createGoogleCalendarProvider({
    accessToken: 'access',
    calendarId: sharedCalendarId,
    eventVisibility: 'public',
    artistDisplayName: 'Kristina',
    eventLabelId: sharedWisteriaLabelId,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
      if (init.method === 'POST') return Response.json({ id: init.body ? JSON.parse(init.body).id : null, status: 'confirmed' });
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      throw new Error(`unexpected ${init.method}`);
    },
  });
  const result = await provider.createEvent(job({ artist_id: kristinaId }));
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /calendars\/info%40labeltattooprivate\.co\.uk\/events/);
  assert.equal(calls[0].body.eventLabelId, sharedWisteriaLabelId);
  assert.match(calls[1].url, /calendars\/primary\/events/);
  assert.equal(calls[1].method, 'DELETE');
  assert.ok(result.providerEventId);
});

await test('Wisteria uses eventLabelId with eventLabelVersion=1 instead of legacy Grape', async () => {
  const calls = [];
  const provider = createGoogleCalendarProvider({
    accessToken: 'access',
    eventVisibility: 'public',
    artistDisplayName: 'Kristina',
    eventLabelId: wisteriaLabelId,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return Response.json({ id: 'wisteria-event' });
    },
  });
  await provider.createEvent(job({ artist_id: kristinaId }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.eventLabelId, wisteriaLabelId);
  assert.equal(calls[0].body.colorId, undefined);
  assert.equal(calls[0].body.summary, 'Kristina · Tattoo session · Synthetic Client');
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('eventLabelVersion'), '1');
  assert.equal(url.searchParams.get('sendUpdates'), 'none');
});

await test('missing update target is recreated with the deterministic id', async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    calls.push(init.method);
    if (calls.length === 1) return Response.json({}, { status: 404 });
    return Response.json({ id: 'vishar-recreated' });
  };
  const provider = createGoogleCalendarProvider({ accessToken: 'access', fetchImpl });
  const result = await provider.updateEvent(job({
    kind: 'calendar_update',
    calendar_event_id: 'missing-event',
  }));
  assert.deepEqual(calls, ['PATCH', 'POST']);
  assert.equal(result.providerEventId, 'vishar-recreated');
});

await test('delete is idempotent when Google reports an already missing event', async () => {
  const provider = createGoogleCalendarProvider({
    accessToken: 'access',
    fetchImpl: async () => new Response(null, { status: 404 }),
  });
  assert.deepEqual(
    await provider.cancelEvent(job({
      kind: 'calendar_cancel',
      calendar_event_id: 'already-deleted',
      appointment_status: 'cancelled',
    })),
    { cancelled: true },
  );
});

for (const mode of ['rotated', 'retargeted', 'versioned', 'legacy']) await test('drain skips stale versions and creates only the current styled artist event' + ' (' + mode + ')', async () => {
  const fenced = mode !== 'legacy';
  let refreshed = false;
  const generation='d3333333-3333-4333-8333-333333333333';
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: 'https://www.googleapis.com/auth/calendar.events' + (fenced?' https://www.googleapis.com/auth/contacts':''),
    oauthGeneration: fenced?generation:undefined,
    accountEmail: 'vvetrov41@gmail.com',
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
        assert.equal(key,`artist:${vladimirId}`+(fenced?':contacts:'+generation:''));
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
      if (name === 'claim_calendar_outbox') {
        return Response.json([
          job({ outbox_id: 'stale-job', calendar_version: 1, current_calendar_version: 2, obsolete: true }),
          job({ outbox_id: 'current-job' }),
        ]);
      }
      if (name === 'resolve_outbox_route') {
        const destination = routeFor(vladimirId, args.p_outbox_id);
        if (refreshed && mode === 'retargeted') destination.configuration.calendar_id = 'other@example.test';
        return Response.json([destination]);
      }
      if (fenced && ['inspect_google_contacts_oauth_connection','read_google_contacts_oauth_binding'].includes(name)) {
        const route=routeFor(vladimirId);
        return Response.json({artistId:vladimirId,integrationKey:route.integration_key,
          accountEmail:route.external_account_label,
          generation: refreshed && mode === 'rotated' ? 'd4444444-4444-4444-8444-444444444444' : generation,
          integrationId:'d6666666-6666-4666-8666-666666666666',enabled:true,
          bindingUpdatedAt:'2026-12-09T10:00:00.000Z',observedAt:'2026-12-09T10:00:01.000Z'});
      }
      if (name === 'service_record_calendar_attempt') {
        return Response.json({ recorded: true });
      }
      if (name === 'record_calendar_outbox_result') {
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
      return Response.json({ id: body.id });
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainCalendarOutbox(drainEnv, {
    fetchImpl,
    workerId: 'calendar-worker-test',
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
  const projected = JSON.parse(googleCalls[0].init.body);
  assert.equal(projected.visibility, 'public');
  assert.equal(projected.colorId, '9');
  assert.equal(projected.summary, 'Vladimir · Tattoo session · Synthetic Client');
  const acknowledgements = rpcCalls.filter((call) => call.name === 'record_calendar_outbox_result');
  assert.equal(acknowledgements.length, 2);
  assert.equal(acknowledgements[0].args.p_outbox_id, 'stale-job');
  assert.equal(acknowledgements[1].args.p_outbox_id, 'current-job');
  assert.equal(acknowledgements[1].args.p_succeeded, true);
  assert.ok(acknowledgements[1].args.p_event_id);
});

// A self-service artist who never finished the Google consent has no
// `artist_integrations` calendar row, so `resolve_outbox_route` raises and
// PostgREST answers 400. The drain must record that as "calendar is not
// configured" rather than the shared client's generic `database_unavailable`,
// which is what the CRM showed the artist while the real cause was an
// unfinished connection.
await test('a missing calendar route is recorded as calendar_not_configured, not a database outage', async () => {
  const rpcCalls = [];
  const drainEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
    CALENDAR_OAUTH_TOKENS: { get: async () => null },
  };
  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      rpcCalls.push({ name, args: JSON.parse(init.body || '{}') });
      if (name === 'claim_calendar_outbox') return Response.json([job({ outbox_id: 'unrouted-job' })]);
      if (name === 'resolve_outbox_route') {
        return Response.json({ code: '22023', message: 'artist provider route is unavailable' }, { status: 400 });
      }
      if (name === 'record_calendar_outbox_result') return Response.json({ status: 'failed' });
      throw new Error(`unexpected RPC ${name}`);
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainCalendarOutbox(drainEnv, { fetchImpl, workerId: 'calendar-worker-test' });
  assert.equal(result.claimed, 1);
  assert.equal(result.failed, 1);
  const failure = rpcCalls.find((call) => call.name === 'record_calendar_outbox_result');
  assert.ok(failure);
  assert.equal(failure.args.p_succeeded, false);
  assert.equal(failure.args.p_error_code, 'calendar_not_configured');
});

// A real backend outage must keep its retryable classification.
await test('a backend outage while resolving the route stays database_unavailable', async () => {
  const rpcCalls = [];
  const drainEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
    CALENDAR_OAUTH_TOKENS: { get: async () => null },
  };
  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      rpcCalls.push({ name, args: JSON.parse(init.body || '{}') });
      if (name === 'claim_calendar_outbox') return Response.json([job({ outbox_id: 'outage-job' })]);
      if (name === 'resolve_outbox_route') return Response.json({ message: 'unavailable' }, { status: 503 });
      if (name === 'record_calendar_outbox_result') return Response.json({ status: 'failed' });
      throw new Error(`unexpected RPC ${name}`);
    }
    throw new Error(`unexpected URL ${value}`);
  };

  const result = await drainCalendarOutbox(drainEnv, { fetchImpl, workerId: 'calendar-worker-test' });
  assert.equal(result.failed, 1);
  const failure = rpcCalls.find((call) => call.name === 'record_calendar_outbox_result');
  assert.equal(failure.args.p_error_code, 'database_unavailable');
});

// #1596: the attempt receipt records the destination this attempt is about to
// use, before Google is asked for anything.
async function drainOnce({
  appointmentType = 'tattoo_session',
  kind = 'calendar_create',
  calendarId = sharedCalendarId,
  calendarIdAfterResolve = null,
  brokenRpcs = [],
  tokenError = null,
  // Jobs requeued after a reconnect come from their own lease.
  requeued = false,
  receipt = { recorded: true },
  receiptDown = false,
  // The answer to a second admission, asked after the token has come back.
  // 'down' is an RPC failure.
  recheck = null,
} = {}) {
  const tokenEnvelope = await encryptTokenRecord({
    refreshToken: 'refresh-vladimir',
    scope: 'https://www.googleapis.com/auth/calendar.events',
    accountEmail: 'vvetrov41@gmail.com',
  }, encryptionKey);
  const events = [];
  let admissions = 0;
  let configuredCalendar = calendarId;
  // Update and cancel act on an event that already exists.
  const eventId = kind === 'calendar_create' ? null : 'visharexistingevent';
  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      events.push({ type: name, args });
      if (brokenRpcs.includes(name)) return Response.json({ message: 'no function' }, { status: 404 });
      if (name === 'service_run_calendar_oauth_recovery') return Response.json({ recovered: 0 });
      if (name === 'claim_calendar_outbox') {
        return Response.json(requeued ? [] : [job({ kind, appointment_type: appointmentType, calendar_event_id: eventId })]);
      }
      if (name === 'service_claim_calendar_recovery_outbox') {
        return Response.json(requeued ? [job({ kind, appointment_type: appointmentType, calendar_event_id: eventId })] : []);
      }
      if (name === 'resolve_outbox_route') {
        const route = routeFor(vladimirId, args.p_outbox_id, kind, {
          configuration: { calendar_id: configuredCalendar },
        });
        // The route moves on while this attempt is in flight.
        if (calendarIdAfterResolve) configuredCalendar = calendarIdAfterResolve;
        return Response.json([route]);
      }
      if (name === 'service_record_calendar_attempt') {
        admissions += 1;
        const answer = admissions > 1 && recheck ? recheck : receiptDown ? 'down' : receipt;
        return answer === 'down' ? Response.json({ message: 'down' }, { status: 503 }) : Response.json(answer);
      }
      if (name === 'record_calendar_outbox_result') return Response.json({ status: 'succeeded' });
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value === 'https://oauth2.googleapis.com/token') {
      events.push({ type: 'token' });
      if (tokenError) return Response.json({ error: tokenError }, { status: 400 });
      return Response.json({ access_token: 'access-token' });
    }
    // A shared destination also clears the old copy in `primary`, with no body.
    if (!init.body) {
      // For a cancellation the delete is the write itself.
      if (kind === 'calendar_cancel') events.push({ type: 'google', url: value });
      return new Response(null, { status: 404 });
    }
    events.push({ type: 'google', url: value });
    return Response.json({ id: JSON.parse(init.body).id });
  };
  const warn = console.warn;
  const warnings = [];
  console.warn = (...parts) => warnings.push(parts.join(' '));
  try {
    const result = await drainCalendarOutbox({
      ...env,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
      CALENDAR_OAUTH_TOKENS: { get: async () => tokenEnvelope },
    }, { fetchImpl, workerId: 'calendar-worker-test' });
    const find = (type) => events.find((event) => event.type === type);
    return { result, events, warnings, find, order: events.map((event) => event.type) };
  } finally {
    console.warn = warn;
  }
}

await test('the attempt receipt is written for the validated route before the token refresh', async () => {
  const run = await drainOnce();
  assert.deepEqual(run.order, [
    'service_run_calendar_oauth_recovery',
    'claim_calendar_outbox',
    'service_claim_calendar_recovery_outbox',
    'resolve_outbox_route',
    'service_record_calendar_attempt',
    'token',
    'service_record_calendar_attempt',
    'google',
    'record_calendar_outbox_result',
  ]);
  const [first, second] = run.events.filter((event) => event.type === 'service_record_calendar_attempt');
  assert.deepEqual(second.args, first.args);
  assert.deepEqual(run.find('service_record_calendar_attempt').args, {
    p_outbox_id: 'outbox-1',
    p_worker_id: 'calendar-worker-test',
    p_calendar_version: 2,
    p_integration_key: 'google_calendar_vladimir',
    p_account_label: 'vvetrov41@gmail.com',
    p_calendar_id: sharedCalendarId,
  });
  assert.deepEqual(run.find('service_run_calendar_oauth_recovery').args, { p_limit: 50 });
  assert.equal(run.result.succeeded, 1);
});

await test('a video consultation receipt names the primary calendar', async () => {
  const run = await drainOnce({ appointmentType: 'video_consultation' });
  assert.equal(run.find('service_record_calendar_attempt').args.p_calendar_id, 'primary');
});

await test('a route change during the attempt does not change what the receipt says', async () => {
  const run = await drainOnce({ calendarIdAfterResolve: 'studio-b@example.test', tokenError: 'invalid_grant' });
  assert.equal(run.find('service_record_calendar_attempt').args.p_calendar_id, sharedCalendarId);
  assert.equal(run.order.filter((type) => type === 'service_record_calendar_attempt').length, 1);
  assert.ok(run.order.indexOf('service_record_calendar_attempt') < run.order.indexOf('token'));
  assert.equal(run.find('record_calendar_outbox_result').args.p_error_code, 'calendar_oauth_expired');
});

const unavailable = [
  'service_record_calendar_attempt',
  'service_run_calendar_oauth_recovery',
  'service_claim_calendar_recovery_outbox',
];

await test('update and cancel carry on when the receipt and recovery functions are unavailable', async () => {
  for (const kind of ['calendar_update', 'calendar_cancel']) {
    const run = await drainOnce({ kind, brokenRpcs: unavailable });
    assert.equal(run.result.succeeded, 1, kind);
    assert.equal(run.find('record_calendar_outbox_result').args.p_succeeded, true);
    assert.equal(run.warnings.length, 3);
    assert.ok(run.warnings.every((line) => !line.includes('vvetrov41') && !line.includes('outbox-1')));
  }
});

await test('a create waits when the database cannot be asked before the write', async () => {
  const run = await drainOnce({ brokenRpcs: unavailable });
  assert.ok(run.order.includes('token') && !run.order.includes('google'));
  assert.equal(run.result.failed, 1);
  assert.equal(run.result.succeeded, 0);
  const recorded = run.find('record_calendar_outbox_result').args;
  assert.equal(recorded.p_succeeded, false);
  assert.equal(recorded.p_event_id, null);
  assert.equal(recorded.p_error_code, 'calendar_admission_unverified');
});

await test('a requeued job is confirmed before the token request and again before the write', async () => {
  for (const appointmentType of ['tattoo_session', 'video_consultation']) {
    const run = await drainOnce({ appointmentType, requeued: true });
    assert.deepEqual(run.order.slice(run.order.indexOf('resolve_outbox_route') + 1), [
      'service_record_calendar_attempt',
      'token',
      'service_record_calendar_attempt',
      'google',
      'record_calendar_outbox_result',
    ], appointmentType);
    const [first, second] = run.events.filter((event) => event.type === 'service_record_calendar_attempt');
    assert.deepEqual(second.args, first.args);
    assert.ok(run.find('google').url.includes(encodeURIComponent(first.args.p_calendar_id)));
    assert.equal(run.result.succeeded, 1);
  }
});

await test('a requeued job refused during the token request is never written', async () => {
  for (const appointmentType of ['tattoo_session', 'video_consultation']) {
    // Route moved or disconnected: the database has closed the job.
    const held = await drainOnce({ appointmentType, requeued: true, recheck: { recorded: false, held: true } });
    assert.ok(held.order.includes('token') && !held.order.includes('google'), appointmentType);
    assert.ok(!held.order.includes('record_calendar_outbox_result'), appointmentType);
    assert.equal(held.result.results[0].errorCode, 'calendar_recovery_route_changed');
    // Rescheduled, cancelled, lease gone, or the answer never arrived.
    for (const recheck of [{ recorded: false }, {}, 'down']) {
      const run = await drainOnce({ appointmentType, requeued: true, recheck });
      assert.ok(run.order.includes('token') && !run.order.includes('google'), JSON.stringify(recheck));
      assert.equal(run.find('record_calendar_outbox_result').args.p_error_code, 'calendar_recovery_unverified');
    }
  }
});

await test('a requeued job whose destination moved makes no Google call', async () => {
  for (const appointmentType of ['tattoo_session', 'video_consultation']) {
    const run = await drainOnce({ appointmentType, requeued: true, receipt: { recorded: false, held: true } });
    assert.ok(!run.order.includes('token') && !run.order.includes('google'), appointmentType);
    // The database has closed the job already, so there is nothing to record.
    assert.ok(!run.order.includes('record_calendar_outbox_result'), appointmentType);
    assert.equal(run.result.results[0].errorCode, 'calendar_recovery_route_changed');
  }
});

await test('a requeued job without a confirmation makes no Google call', async () => {
  for (const options of [{ receipt: { recorded: false } }, { receipt: {} }, { receiptDown: true }]) {
    const run = await drainOnce({ requeued: true, ...options });
    assert.ok(!run.order.includes('token') && !run.order.includes('google'), JSON.stringify(options));
    const recorded = run.find('record_calendar_outbox_result').args;
    assert.equal(recorded.p_succeeded, false);
    assert.equal(recorded.p_error_code, 'calendar_recovery_unverified');
  }
});

await test('a create refused during the token request is not written', async () => {
  for (const appointmentType of ['tattoo_session', 'video_consultation']) {
    for (const recheck of [{ recorded: false }, {}, { recorded: 'true' }, 'down']) {
      const run = await drainOnce({ appointmentType, recheck });
      assert.ok(run.order.includes('token') && !run.order.includes('google'), JSON.stringify(recheck));
      assert.equal(run.result.succeeded, 0);
      assert.equal(run.find('record_calendar_outbox_result').args.p_succeeded, false);
      assert.equal(run.find('record_calendar_outbox_result').args.p_error_code, 'calendar_admission_unverified');
    }
  }
});

await test('a create is sent once the second answer is yes, whatever happened to the first', async () => {
  for (const receipt of [{ recorded: false }, null]) {
    const run = await drainOnce({
      receipt, receiptDown: receipt === null, recheck: { recorded: true },
    });
    assert.ok(run.order.includes('google'), JSON.stringify(receipt));
    assert.equal(run.result.succeeded, 1);
  }
});

await test('update and cancel are asked once and do not depend on the answer', async () => {
  for (const kind of ['calendar_update', 'calendar_cancel']) {
    const run = await drainOnce({ kind, receipt: { recorded: false } });
    assert.ok(run.order.includes('google'), kind);
    assert.equal(run.result.succeeded, 1);
    assert.equal(run.order.filter((type) => type === 'service_record_calendar_attempt').length, 1);
  }
});

if (failures) {
  console.error(`\n${failures} calendar Worker test(s) failed, ${passes} passed.`);
  process.exit(1);
}

console.log(`Calendar Worker tests passed: ${passes} cases covering encrypted token custody, exact artist routing, public artist identity, Blueberry/Wisteria styling, deterministic idempotency, provider error classification, refresh, create/update/cancel and stale-job draining.`);
