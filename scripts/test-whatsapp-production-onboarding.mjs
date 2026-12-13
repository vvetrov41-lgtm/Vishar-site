import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  __testing,
  onRequest,
  onRequestGet,
  onRequestPost,
} from '../admin/functions/api/whatsapp/embedded-signup/provision.js';

const ENDPOINT = 'https://crm.vishartattoo.com/api/whatsapp/embedded-signup/provision';
const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const KRISTINA_MANAGER_ID = '22222222-2222-4222-8222-222222222222';
const VLADIMIR_ID = 'a1111111-1111-4111-8111-111111111111';
const KRISTINA_ID = 'a2222222-2222-4222-8222-222222222222';
const FUTURE_ID = 'a3333333-3333-4333-8333-333333333333';
const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function routeFor(artistId) {
  const slug = artistId === VLADIMIR_ID
    ? 'vladimir'
    : artistId === KRISTINA_ID
      ? 'kristina'
      : 'future-artist';
  const integrationKey = `${slug}-production`;
  return {
    artistId,
    slug,
    integrationKey,
    bindingName: __testing.whatsappBindingName(integrationKey),
  };
}

function sourceConstant(source, name) {
  const match = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*'([0-9]+)'`).exec(source);
  assert.ok(match, `${name} must be a numeric source constant`);
  return match[1];
}

{
  const browserSource = fs.readFileSync(
    path.join(REPOSITORY_ROOT, 'admin/src/lib/meta-whatsapp-embedded-signup.ts'),
    'utf8',
  );
  const serverSource = fs.readFileSync(
    path.join(REPOSITORY_ROOT, 'admin/functions/api/whatsapp/embedded-signup/provision.js'),
    'utf8',
  );
  assert.equal(sourceConstant(browserSource, 'META_WHATSAPP_APP_ID'), sourceConstant(serverSource, 'APP_ID'));
  assert.equal(sourceConstant(browserSource, 'META_WHATSAPP_CONFIG_ID'), '4468652066715473');
  assert.equal(sourceConstant(browserSource, 'META_WHATSAPP_COEXISTENCE_CONFIG_ID'), '3104916749850885');
}

function request(body, overrides = {}) {
  return new Request(overrides.url ?? ENDPOINT, {
    method: 'POST',
    headers: {
      origin: overrides.origin ?? 'https://crm.vishartattoo.com',
      authorization: 'Bearer crm-owner-session-token-for-test',
      'content-type': 'application/json',
      ...(overrides.headers ?? {}),
    },
    body: JSON.stringify(body),
  });
}

function env(overrides = {}) {
  return {
    META_APP_SECRET: 'meta-app-secret-for-unit-test-only',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only_value',
    CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    CLOUDFLARE_WORKERS_EDIT_TOKEN: 'cloudflare-workers-edit-token-for-test',
    ...overrides,
  };
}

// Kristina's and Vladimir's routes are pinned to their own WABA / phone ids.
const KRISTINA_WABA = '462106700328578';
const KRISTINA_PHONE = '518907894641289';

function bodyFor(artistId) {
  const suffix = artistId === KRISTINA_ID ? '2' : artistId === FUTURE_ID ? '3' : '1';
  return {
    artist_id: artistId,
    code: 'one-time-meta-code-for-test',
    session: {
      waba_id: artistId === KRISTINA_ID ? KRISTINA_WABA : `1234567890${suffix}`,
      phone_number_id: artistId === KRISTINA_ID ? KRISTINA_PHONE : `1098765432${suffix}`,
    },
  };
}

function authorizedFetch(calls, {
  artistId = KRISTINA_ID,
  actorId = OWNER_ID,
  actorRole = 'owner',
  membershipArtistId = artistId,
  canManageIntegrations = true,
  membershipActive = true,
  routeEnabled = true,
  routeIntegrationKey = null,
  missingSecretWorker = null,
  coexistencePhone = { id: KRISTINA_PHONE, is_on_biz_app: true, platform_type: 'CLOUD_API', status: 'CONNECTED' },
  appWebhookFields = ['messages', 'account_update', 'history', 'smb_app_state_sync', 'smb_message_echoes'],
  syncFailure = null,
  syncProgress = new Map(),
  subscriptionApps = [{
    whatsapp_business_api_data: { id: '1481226093843982', name: 'Vishar CRM' },
  }],
  phoneRows = [{
    id: KRISTINA_PHONE,
    display_phone_number: '+44 7000 000002',
    verified_name: 'Kristina',
  }],
} = {}) {
  const route = routeFor(artistId);
  return async (url, init = {}) => {
    const target = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ target, init });

    if (target.includes('/auth/v1/user')) return Response.json({ id: actorId });
    if (target.includes('/rest/v1/profiles')) {
      return Response.json([{ id: actorId, role: actorRole, is_active: true }]);
    }
    if (target.includes('/rest/v1/artist_memberships')) {
      const membershipUrl = new URL(target);
      assert.equal(membershipUrl.searchParams.get('profile_id'), `eq.${actorId}`);
      assert.equal(membershipUrl.searchParams.get('artist_id'), `eq.${artistId}`);
      return Response.json(membershipArtistId ? [{
        profile_id: actorId,
        artist_id: membershipArtistId,
        access_level: actorRole === 'owner' ? 'owner' : 'manager',
        can_manage_integrations: canManageIntegrations,
        is_active: membershipActive,
      }] : []);
    }
    if (target.includes('/rest/v1/artists')) {
      return Response.json([{
        id: artistId,
        slug: route.slug,
        is_active: true,
      }]);
    }
    if (target.includes('/rest/v1/artist_integrations')) {
      return Response.json([{
        artist_id: artistId,
        provider: 'meta_cloud_api',
        integration_key: routeIntegrationKey ?? route.integrationKey,
        is_enabled: routeEnabled,
        configuration: {},
      }]);
    }
    if (target.includes('/oauth/access_token')) {
      const exchangeUrl = new URL(target);
      assert.equal(exchangeUrl.search, '', 'Meta OAuth credentials must not be placed in the request URL');
      assert.equal(init.method, 'POST');
      assert.match(String(init.headers?.['content-type'] || ''), /^application\/x-www-form-urlencoded/i);
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get('client_id'), '1481226093843982');
      assert.equal(form.get('client_secret'), 'meta-app-secret-for-unit-test-only');
      assert.equal(form.get('code'), 'one-time-meta-code-for-test');
      return Response.json({ access_token: 'meta-access-token-for-test' });
    }
    if (target.includes(`/${bodyFor(artistId).session.waba_id}?fields=id%2Cname`)) {
      return Response.json({ id: bodyFor(artistId).session.waba_id, name: 'Kristina WABA' });
    }
    if (target.includes(`/${bodyFor(artistId).session.waba_id}/phone_numbers`)) {
      return Response.json({ data: phoneRows });
    }
    if (target.includes(`/${KRISTINA_PHONE}?fields=is_on_biz_app%2Cplatform_type%2Cstatus`)) {
      return Response.json(coexistencePhone);
    }
    if (target.includes('/1481226093843982/subscriptions') && method === 'GET') {
      return Response.json({ data: [{
        object: 'whatsapp_business_account',
        active: true,
        fields: appWebhookFields.map((name) => ({ name })),
      }] });
    }
    if (target.includes(`/${KRISTINA_PHONE}/smb_app_data`) && method === 'POST') {
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.messaging_product, 'whatsapp');
      assert.ok(['history', 'smb_app_state_sync'].includes(payload.sync_type));
      if (payload.sync_type === syncFailure) {
        return Response.json({ error: { code: 100, error_subcode: 2593108 } }, { status: 400 });
      }
      return Response.json({ messaging_product: 'whatsapp', request_id: `test-request-${payload.sync_type}` });
    }
    if (target.includes('/workers/scripts/vishar-whatsapp-drain-production/secrets') && method === 'PUT') {
      const payload = JSON.parse(String(init.body));
      assert.equal(init.method, 'PUT');
      assert.equal(payload.name, route.bindingName);
      assert.equal(payload.type, 'secret_text');
      assert.deepEqual(JSON.parse(payload.text), {
        artistId,
        integrationKey: route.integrationKey,
        phoneNumberId: bodyFor(artistId).session.phone_number_id,
        accessToken: 'meta-access-token-for-test',
        wabaId: bodyFor(artistId).session.waba_id,
        appSecret: 'meta-app-secret-for-unit-test-only',
      });
      return Response.json({ success: true, result: { name: payload.name, type: payload.type } });
    }
    if (target.includes('/workers/scripts/vishar-whatsapp-webhook-production/secrets') && method === 'PUT') {
      const payload = JSON.parse(String(init.body));
      assert.equal(init.method, 'PUT');
      assert.equal(payload.name, route.bindingName);
      return Response.json({ success: true, result: { name: payload.name, type: payload.type } });
    }
    if (target.includes('/workers/scripts/') && target.endsWith('/secrets') && method === 'GET') {
      const worker = target.includes('/vishar-whatsapp-drain-production/') ? 'drain' : 'webhook';
      return Response.json({
        success: true,
        result: worker === missingSecretWorker
          ? []
          : [{ name: route.bindingName, type: 'secret_text' }],
      });
    }
    if (target.endsWith(`/${bodyFor(artistId).session.waba_id}/subscribed_apps`) && method === 'POST') {
      assert.equal(init.method, 'POST');
      return Response.json({ success: true });
    }
    if (target.includes(`/${bodyFor(artistId).session.waba_id}/subscribed_apps`) && method === 'GET') {
      return Response.json({ data: subscriptionApps });
    }
    if (target.includes('/rest/v1/rpc/claim_whatsapp_coexistence_sync') && method === 'POST') {
      const body = JSON.parse(String(init.body));
      assert.equal(body.p_artist_id, KRISTINA_ID);
      assert.equal(body.p_waba_id, KRISTINA_WABA);
      assert.equal(body.p_phone_number_id, KRISTINA_PHONE);
      assert.ok(['history', 'smb_app_state_sync'].includes(body.p_sync_type));
      const status = syncProgress.get(body.p_sync_type);
      if (status === 'accepted') return Response.json('already_accepted');
      if (status === 'claimed') return Response.json({ message: 'already claimed' }, { status: 409 });
      syncProgress.set(body.p_sync_type, 'claimed');
      return Response.json('execute');
    }
    if (target.includes('/rest/v1/rpc/record_whatsapp_coexistence_sync_accepted') && method === 'POST') {
      const body = JSON.parse(String(init.body));
      assert.equal(body.p_artist_id, KRISTINA_ID);
      assert.equal(syncProgress.get(body.p_sync_type), 'claimed');
      syncProgress.set(body.p_sync_type, 'accepted');
      return Response.json({ accepted: true });
    }
    if (target.includes('/rest/v1/rpc/complete_artist_whatsapp_connection') && method === 'POST') {
      const payload = JSON.parse(String(init.body));
      assert.deepEqual(payload, {
        p_artist_id: artistId,
        p_integration_key: route.integrationKey,
      });
      return Response.json({
        artist_id: artistId,
        integration_key: route.integrationKey,
        is_enabled: true,
        connected_at: '2026-09-01T10:00:00.000Z',
        configuration: {},
      });
    }
    throw new Error(`Unexpected network call: ${target}`);
  };
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { routeIntegrationKey: 'kristina-secondary-production' });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'crm_route_not_ready' });
    assert.equal(calls.some((call) => call.target.includes('/oauth/access_token')), false);
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

assert.equal(__testing.whatsappBindingName('vladimir-production'), 'ARTIST_WHATSAPP_VLADIMIR_HPRODUCTION');
assert.equal(__testing.whatsappBindingName('future-artist-production'), 'ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION');

{
  const response = await onRequestPost({
    request: request(bodyFor(KRISTINA_ID), { origin: 'https://evil.example' }),
    env: env(),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { ok: false, error: 'origin_not_allowed' });
}

{
  const response = await onRequestPost({
    request: request(bodyFor(KRISTINA_ID)),
    env: env({ META_APP_SECRET: '' }),
  });
  // 500, not 503: the Cloudflare edge replaces a 503 from a Pages Function with
  // its own HTML page, which would strip this JSON body before the CRM read it.
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'server_not_configured' });
}

{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/auth/v1/user')) return Response.json({ id: OWNER_ID });
    if (String(url).includes('/rest/v1/profiles')) {
      return Response.json([{ id: OWNER_ID, role: 'read_only', is_active: true }]);
    }
    throw new Error(`Unexpected network call: ${url}`);
  };
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { ok: false, error: 'crm_operator_required' });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, {
    actorId: KRISTINA_MANAGER_ID,
    actorRole: 'booking_manager',
    canManageIntegrations: false,
  });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {
      ok: false,
      error: 'crm_artist_integration_not_permitted',
    });
    assert.equal(calls.some((call) => call.target.includes('/oauth/access_token')), false);
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, {
    actorId: KRISTINA_MANAGER_ID,
    actorRole: 'booking_manager',
    membershipArtistId: VLADIMIR_ID,
  });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {
      ok: false,
      error: 'crm_artist_integration_not_permitted',
    });
    assert.equal(calls.some((call) => call.target.includes('/oauth/access_token')), false);
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { routeEnabled: false });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'crm_route_not_ready' });
    assert.equal(calls.some((call) => call.target.includes('/oauth/access_token')), false);
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, {
    actorId: KRISTINA_MANAGER_ID,
    actorRole: 'booking_manager',
  });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      connected: true,
      connected_at: '2026-09-01T10:00:00.000Z',
      integration_key: 'kristina-production',
      waba_name: 'Kristina WABA',
      display_phone_number: '+44 7000 000002',
      verified_name: 'Kristina',
    });

    const membershipIndex = calls.findIndex((call) => call.target.includes('/rest/v1/artist_memberships'));
    const routeIndex = calls.findIndex((call) => call.target.includes('/rest/v1/artist_integrations'));
    const exchangeIndex = calls.findIndex((call) => call.target.includes('/oauth/access_token'));
    const drainIndex = calls.findIndex((call) => call.target.includes('vishar-whatsapp-drain-production/secrets'));
    const webhookIndex = calls.findIndex((call) => call.target.includes('vishar-whatsapp-webhook-production/secrets'));
    const subscribeIndex = calls.findIndex((call) => call.target.endsWith('/subscribed_apps'));
    const subscriptionReadbackIndex = calls.findIndex((call) => (
      call.target.includes('/subscribed_apps')
      && String(call.init.method || 'GET').toUpperCase() === 'GET'
    ));
    const drainReadbackIndex = calls.findIndex((call) => (
      call.target.includes('vishar-whatsapp-drain-production/secrets')
      && String(call.init.method || 'GET').toUpperCase() === 'GET'
    ));
    const webhookReadbackIndex = calls.findIndex((call) => (
      call.target.includes('vishar-whatsapp-webhook-production/secrets')
      && String(call.init.method || 'GET').toUpperCase() === 'GET'
    ));
    const connectedIndex = calls.findIndex((call) => call.target.includes('/complete_artist_whatsapp_connection'));
    assert.ok(membershipIndex > -1);
    assert.ok(routeIndex > membershipIndex);
    assert.ok(exchangeIndex > routeIndex);
    assert.ok(drainIndex > exchangeIndex);
    assert.ok(webhookIndex > drainIndex);
    assert.ok(subscribeIndex > webhookIndex);
    assert.ok(subscriptionReadbackIndex > subscribeIndex);
    assert.ok(drainReadbackIndex > subscriptionReadbackIndex);
    assert.ok(webhookReadbackIndex > drainReadbackIndex);
    assert.ok(connectedIndex > webhookReadbackIndex);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// Meta's production Graph subscribed_apps response nests the application id.
// A correct nested readback must complete only the intended artist route.
// Keep legacy top-level app ID support, but deny unknown/mismatched subscriptions.
for (const [label, subscriptionApps, expectedStatus] of [
  ['legacy top-level app id', [{ id: '1481226093843982', name: 'Vishar CRM' }], 200],
  ['foreign nested app id', [{ whatsapp_business_api_data: { id: '999999999999', name: 'Other app' } }], 500],
  ['no subscribed apps', [], 500],
  ['app without id', [{ name: 'Unknown app' }], 500],
  ['invalid response data', null, 500],
]) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { subscriptionApps });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, expectedStatus, label);
    const body = await response.json();
    if (expectedStatus === 200) {
      assert.equal(body.connected, true, label);
      assert.equal(calls.filter(c => c.target.includes('complete_artist_whatsapp_connection')).length, 1, label);
    } else {
      assert.deepEqual(body, { ok: false, error: label === 'no subscribed apps' ? 'meta_waba_subscription_not_found' : label === 'foreign nested app id' ? 'meta_waba_subscription_app_mismatch' : 'meta_waba_subscription_response_invalid' }, label);
      assert.equal(calls.some(c => c.target.includes('complete_artist_whatsapp_connection')), false,
        `${label}: no CRM connected-state mutation after failed subscription readback`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, {
    artistId: FUTURE_ID,
    actorId: KRISTINA_MANAGER_ID,
    actorRole: 'booking_manager',
    phoneRows: [{
      id: '10987654323',
      display_phone_number: '+44 7000 000003',
      verified_name: 'Future Artist',
    }],
  });
  try {
    const response = await onRequestPost({ request: request(bodyFor(FUTURE_ID)), env: env() });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      connected: true,
      connected_at: '2026-09-01T10:00:00.000Z',
      integration_key: 'future-artist-production',
      waba_name: 'Kristina WABA',
      display_phone_number: '+44 7000 000003',
      verified_name: 'Future Artist',
    });
    const writes = calls
      .filter((call) => call.target.includes('/workers/scripts/') && call.init.method === 'PUT')
      .map((call) => JSON.parse(String(call.init.body)));
    assert.equal(writes.length, 2);
    for (const write of writes) {
      assert.equal(write.name, 'ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION');
      const envelope = JSON.parse(write.text);
      assert.equal(envelope.artistId, FUTURE_ID);
      assert.equal(envelope.integrationKey, 'future-artist-production');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { missingSecretWorker: 'webhook' });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      ok: false,
      error: 'cloudflare_binding_readback_failed',
    });
    assert.equal(calls.some((call) => call.target.includes('/complete_artist_whatsapp_connection')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, {
    phoneRows: [
      { id: KRISTINA_PHONE, display_phone_number: '+44 7000 000002', verified_name: 'Kristina' },
      { id: '10987654323', display_phone_number: '+44 7000 000003', verified_name: 'Other' },
    ],
  });
  const coexistence = bodyFor(KRISTINA_ID);
  coexistence.session.phone_number_id = null;
  try {
    // Coexistence finished without a phone id and the WABA holds two numbers:
    // Kristina's pinned number is selected, not refused as ambiguous.
    const response = await onRequestPost({ request: request(coexistence), env: env() });
    assert.equal(response.status, 200);
    const writes = calls
      .filter((call) => call.target.includes('/workers/scripts/') && call.init.method === 'PUT')
      .map((call) => JSON.parse(JSON.parse(String(call.init.body)).text));
    assert.equal(writes.length, 2);
    for (const envelope of writes) assert.equal(envelope.phoneNumberId, KRISTINA_PHONE);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // A route without a pin keeps refusing an ambiguous selection.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, {
    artistId: FUTURE_ID,
    phoneRows: [
      { id: '10987654323', display_phone_number: '+44 7000 000003', verified_name: 'Future' },
      { id: '10987654324', display_phone_number: '+44 7000 000004', verified_name: 'Other' },
    ],
  });
  const ambiguous = bodyFor(FUTURE_ID);
  ambiguous.session.phone_number_id = null;
  try {
    const response = await onRequestPost({ request: request(ambiguous), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_phone_selection_ambiguous' });
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // Coexistence without a phone id, on a WABA that does not hold Kristina's
  // number: refused before any write.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, {
    phoneRows: [{ id: '10987654327', display_phone_number: '+44 7000 000007', verified_name: 'Other' }],
  });
  const missing = bodyFor(KRISTINA_ID);
  missing.session.phone_number_id = null;
  try {
    const response = await onRequestPost({ request: request(missing), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_phone_not_in_waba' });
    assert.ok(calls.some((call) => call.target.includes(`/${KRISTINA_WABA}/phone_numbers`)),
      'the configured account still reaches phone membership verification');
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// The Cloudflare edge replaces a 502/503/504 returned from a Pages Function
// with its own HTML error page, so the JSON error contract never reaches the
// browser and every upstream failure reads as a bare "provisioning_failed" in
// the CRM. Production proved it: a 79-byte JSON body left the handler and the
// edge served 6857 bytes of HTML. No classified failure may answer with one of
// those statuses.
{
  assert.equal(__testing.edgeSafeStatus(502), 500, 'a 502 is replaced by the edge');
  assert.equal(__testing.edgeSafeStatus(503), 500, 'a 503 is replaced by the edge');
  assert.equal(__testing.edgeSafeStatus(504), 500, 'a 504 is replaced by the edge');
  assert.equal(__testing.edgeSafeStatus(500), 500);
  assert.equal(__testing.edgeSafeStatus(409), 409, 'client errors keep their status');
  assert.equal(__testing.edgeSafeStatus(401), 401);
  assert.equal(__testing.edgeSafeStatus(undefined), 500);
}

// Every failure path, whatever it throws, must answer in JSON with a status the
// edge passes through untouched.
{
  const originalFetch = globalThis.fetch;
  const failures = [
    ['crm auth transport', async () => { throw new TypeError('network boom'); }],
    ['meta app secret', async (url) => (String(url).includes('/oauth/access_token')
      ? Response.json({ error: { message: 'Error validating client secret.', type: 'OAuthException', code: 1 } }, { status: 400 })
      : null)],
    ['meta upstream', async (url) => (String(url).includes('/oauth/access_token')
      ? Response.json({ error: { message: 'nope', type: 'OAuthException', code: 100, error_subcode: 36007 } }, { status: 400 })
      : null)],
    ['binding write', async (url) => (String(url).includes('/workers/scripts/')
      ? Response.json({ success: false }, { status: 500 })
      : null)],
  ];
  for (const [name, override] of failures) {
    const calls = [];
    const base = authorizedFetch(calls, { artistId: KRISTINA_ID });
    globalThis.fetch = async (url, init = {}) => (await override(url, init)) ?? base(url, init);
    try {
      const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
      assert.ok(
        response.status < 500 || response.status === 500,
        `${name}: status ${response.status} must not be one the edge replaces`,
      );
      assert.ok(![502, 503, 504].includes(response.status), `${name}: returned an edge-replaced status`);
      assert.match(response.headers.get('content-type') || '', /application\/json/, `${name}: not JSON`);
      const payload = await response.json();
      assert.equal(typeof payload.error, 'string', `${name}: missing string error`);
      assert.equal(payload.ok, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
}

// Graph reports a rejected client secret as OAuthException code 1 on the token
// exchange; that is a binding problem no number of fresh authorization codes can
// fix, so it gets its own name rather than a generic Meta failure.
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  const base = authorizedFetch(calls, { artistId: KRISTINA_ID });
  globalThis.fetch = async (url, init = {}) => (String(url).includes('/oauth/access_token')
    ? Response.json({ error: { message: 'Error validating client secret.', type: 'OAuthException', code: 1 } }, { status: 400 })
    : base(url, init));
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_app_secret_invalid' });
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// A spent or malformed authorization code is code 100 and stays a Meta error,
// carrying the subcode so the operator can tell the two apart.
{
  const originalFetch = globalThis.fetch;
  const base = authorizedFetch([], { artistId: KRISTINA_ID });
  globalThis.fetch = async (url, init = {}) => (String(url).includes('/oauth/access_token')
    ? Response.json({ error: { type: 'OAuthException', code: 100, error_subcode: 36007 } }, { status: 400 })
    : base(url, init));
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.deepEqual(await response.json(), {
      ok: false, error: 'meta_request_failed', graph_code: 100, graph_subcode: 36007, upstream_status: 400,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// Secrets are pasted by hand into the Pages dashboard. A trailing newline is
// invisible there and makes Meta reject the app secret outright, so every
// binding is trimmed before it is sent anywhere.
{
  assert.equal(__testing.binding({ A: '  value\n' }, 'A'), 'value');
  assert.equal(__testing.binding({ A: 42 }, 'A'), '');
  assert.equal(__testing.binding({}, 'A'), '');

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { artistId: KRISTINA_ID });
  try {
    const response = await onRequestPost({
      request: request(bodyFor(KRISTINA_ID)),
      env: env({ META_APP_SECRET: '  meta-app-secret-for-unit-test-only\n' }),
    });
    assert.equal(response.status, 200);
    const exchange = calls.find((call) => call.target.includes('/oauth/access_token'));
    assert.equal(new URL(exchange.target).search, '', 'Meta app secret must not appear in the OAuth URL');
    assert.equal(exchange.init.method, 'POST');
    const form = new URLSearchParams(String(exchange.init.body));
    assert.equal(form.get('client_secret'), 'meta-app-secret-for-unit-test-only');
    assert.equal(String(exchange.init.body).includes('\n'), false, 'OAuth form carried raw whitespace');
    const write = calls.find((call) => call.target.includes('/workers/scripts/'));
    assert.equal(JSON.parse(String(write.init.body)).text.includes('\n'), false, 'envelope carried raw whitespace');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('WhatsApp production onboarding boundary tests passed.');

{
  const { requirePinnedSelection } = __testing;
  // The artist's own phone number id is required, whatever the WABA.
  requirePinnedSelection('kristina-production', KRISTINA_PHONE);
  assert.throws(
    () => requirePinnedSelection('kristina-production', '10987654329'),
    /meta_selection_not_artist_number/,
    'another number in Kristina\'s WABA is refused',
  );
  assert.throws(
    () => requirePinnedSelection('kristina-production', '328102027058293'),
    /meta_selection_not_artist_number/,
    "Vladimir's number cannot be bound to Kristina",
  );
  assert.throws(
    () => requirePinnedSelection('vladimir-production', KRISTINA_PHONE),
    /meta_selection_not_artist_number/,
    "Kristina's number cannot be bound to Vladimir",
  );
  requirePinnedSelection('future-artist-production', '10987654323');
}

{
  // A second number inside Kristina's own WABA: Meta confirms it belongs to
  // the WABA, but it is not her number, so nothing is written.
  const originalFetch = globalThis.fetch;
  const calls = [];
  const otherPhone = '10987654328';
  globalThis.fetch = authorizedFetch(calls, {
    phoneRows: [
      { id: KRISTINA_PHONE, display_phone_number: '+44 7000 000002', verified_name: 'Kristina' },
      { id: otherPhone, display_phone_number: '+44 7000 000008', verified_name: 'Other' },
    ],
  });
  const sameWaba = bodyFor(KRISTINA_ID);
  sameWaba.session.phone_number_id = otherPhone;
  try {
    const response = await onRequestPost({ request: request(sameWaba), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_selection_not_artist_number' });
    assert.ok(calls.some((call) => call.target.includes(`/${KRISTINA_WABA}/phone_numbers`)),
      'the configured account still reaches phone membership verification');
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
    assert.equal(calls.some((call) => call.target.includes('/subscribed_apps')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  const foreignWaba = '12345678909';
  const foreignPhone = '10987654329';
  const base = authorizedFetch(calls, {
    phoneRows: [{ id: foreignPhone, display_phone_number: '+44 7000 000009', verified_name: 'Other' }],
  });
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes(`/${foreignWaba}?fields=id%2Cname`)) {
      calls.push({ target, init });
      return Response.json({ id: foreignWaba, name: 'Other WABA' });
    }
    if (target.includes(`/${foreignWaba}/phone_numbers`)) {
      calls.push({ target, init });
      return Response.json({ data: [{ id: foreignPhone, display_phone_number: '+44 7000 000009', verified_name: 'Other' }] });
    }
    return base(url, init);
  };
  const foreign = bodyFor(KRISTINA_ID);
  foreign.session.waba_id = foreignWaba;
  foreign.session.phone_number_id = foreignPhone;
  try {
    const response = await onRequestPost({ request: request(foreign), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_selection_not_artist_waba' });
    assert.equal(calls.some((call) => call.target.includes(`/${foreignWaba}?fields=id%2Cname`)), false,
      'explicit foreign account is rejected before selection readback');
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false,
      'no Worker binding is written for a number that is not the artist\'s');
    assert.equal(calls.some((call) => call.target.includes('/subscribed_apps')), false);
    assert.equal(calls.some((call) => call.target.includes('complete_artist_whatsapp_connection')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function codeOnlyFetch(calls, targetIds, holdersPhone) {
  const base = authorizedFetch(calls);
  return async (url, init = {}) => {
    const target = String(url);
    if (target.includes('/debug_token')) {
      calls.push({ target, init });
      return Response.json({
        data: {
          is_valid: true,
          app_id: '1481226093843982',
          granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: targetIds }],
        },
      });
    }
    const other = targetIds.find((id) => id !== KRISTINA_WABA && target.includes(`/${id}/phone_numbers`));
    if (other) {
      calls.push({ target, init });
      return Response.json({ data: [{ id: holdersPhone[other] ?? '10987654326' }] });
    }
    return base(url, init);
  };
}

function codeOnlyBody() {
  const body = bodyFor(KRISTINA_ID);
  body.session = {};
  return body;
}

{
  // Code-only callback, token grants Kristina's WABA and another: the one
  // holding her number is chosen.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = codeOnlyFetch(calls, ['12345678906', KRISTINA_WABA], {});
  try {
    const response = await onRequestPost({ request: request(codeOnlyBody()), env: env() });
    assert.equal(response.status, 200);
    const writes = calls
      .filter((call) => call.target.includes('/workers/scripts/') && call.init.method === 'PUT')
      .map((call) => JSON.parse(JSON.parse(String(call.init.body)).text));
    assert.equal(writes.length, 2);
    for (const envelope of writes) {
      assert.equal(envelope.wabaId, KRISTINA_WABA);
      assert.equal(envelope.phoneNumberId, KRISTINA_PHONE);
    }
    const phoneLookups = calls.filter((call) => call.target.includes('/phone_numbers'));
    assert.ok(phoneLookups.length >= 2);
    for (const call of phoneLookups) {
      assert.equal(new URL(call.target).searchParams.get('limit'), '100', 'phone lookups ask for one full page');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // Code-only callback where two granted WABAs both claim her number id:
  // refused as ambiguous, nothing written.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = codeOnlyFetch(calls, ['12345678906', KRISTINA_WABA], { '12345678906': KRISTINA_PHONE });
  try {
    const response = await onRequestPost({ request: request(codeOnlyBody()), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_waba_selection_ambiguous' });
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // Code-only callback where no granted WABA holds her number: refused.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = codeOnlyFetch(calls, ['12345678906', '12345678905'], {});
  try {
    const response = await onRequestPost({ request: request(codeOnlyBody()), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_phone_not_in_waba' });
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('WhatsApp Embedded Signup artist number pin tests passed.');

// CRM-owned OAuth redirect (iPhone Safari and desktop alike): the code was
// issued for redirect_uri = the CRM root, so it is exchanged with exactly that
// value, once. The JS SDK popup path keeps exchanging without redirect_uri.
function redirectBody(mode = 'crm_root') {
  const body = codeOnlyBody();
  body.session = null;
  body.redirect_uri_mode = mode;
  return body;
}

function exchanges(calls) {
  return calls.filter((call) => call.target.includes('/oauth/access_token'));
}

{
  assert.deepEqual({ ...__testing.META_OAUTH_REDIRECT_URIS }, { crm_root: 'https://crm.vishartattoo.com/' });

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = codeOnlyFetch(calls, [KRISTINA_WABA], {});
  try {
    const response = await onRequestPost({ request: request(redirectBody()), env: env() });
    assert.equal(response.status, 200);
    const [exchange, ...extra] = exchanges(calls);
    assert.equal(extra.length, 0, 'the code is exchanged exactly once');
    const form = new URLSearchParams(String(exchange.init.body));
    assert.equal(form.get('redirect_uri'), 'https://crm.vishartattoo.com/');
    assert.equal(form.getAll('redirect_uri').length, 1);
    const writes = calls
      .filter((call) => call.target.includes('/workers/scripts/') && call.init.method === 'PUT')
      .map((call) => JSON.parse(JSON.parse(String(call.init.body)).text));
    assert.equal(writes.length, 2);
    for (const envelope of writes) assert.equal(envelope.phoneNumberId, KRISTINA_PHONE);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // Desktop JS SDK popup: unchanged, no redirect_uri in the exchange.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { artistId: KRISTINA_ID });
  try {
    const response = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(response.status, 200);
    const [exchange, ...extra] = exchanges(calls);
    assert.equal(extra.length, 0);
    assert.equal(new URLSearchParams(String(exchange.init.body)).has('redirect_uri'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // A redirect_uri mismatch (36008) is reported, never retried with another
  // redirect_uri.
  const originalFetch = globalThis.fetch;
  const calls = [];
  const base = codeOnlyFetch(calls, [KRISTINA_WABA], {});
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/oauth/access_token')) {
      calls.push({ target: String(url), init });
      return Response.json({ error: { type: 'OAuthException', code: 100, error_subcode: 36008 } }, { status: 400 });
    }
    return base(url, init);
  };
  try {
    const response = await onRequestPost({ request: request(redirectBody()), env: env() });
    assert.deepEqual(await response.json(), {
      ok: false, error: 'meta_request_failed', graph_code: 100, graph_subcode: 36008, upstream_status: 400,
    });
    assert.equal(exchanges(calls).length, 1, 'one code, one exchange, one redirect_uri');
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // Unknown modes, a caller-chosen URI, and a redirect code carrying browser
  // session ids are refused before Meta is called.
  const withSession = redirectBody();
  withSession.session = { waba_id: KRISTINA_WABA, phone_number_id: KRISTINA_PHONE };
  for (const body of [
    redirectBody('https://evil.example/'),
    redirectBody('__proto__'),
    redirectBody('toString'),
    redirectBody({ crm_root: true }),
    withSession,
  ]) {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = codeOnlyFetch(calls, [KRISTINA_WABA], {});
    try {
      const response = await onRequestPost({ request: request(body), env: env() });
      assert.equal(response.status, 400, JSON.stringify(body.redirect_uri_mode));
      assert.deepEqual(await response.json(), { ok: false, error: 'invalid_signup_session' });
      assert.equal(exchanges(calls).length, 0);
      assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
}

{
  // Redirect flow still binds only Kristina's pinned number: a token granting
  // only someone else's WABA connects nothing.
  const originalFetch = globalThis.fetch;
  const calls = [];
  const foreignWaba = '12345678906';
  const base = codeOnlyFetch(calls, [foreignWaba], {});
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes(`/${foreignWaba}?fields=id%2Cname`)) {
      calls.push({ target, init });
      return Response.json({ id: foreignWaba, name: 'Other WABA' });
    }
    if (target.includes(`/${foreignWaba}/phone_numbers`)) {
      calls.push({ target, init });
      return Response.json({ data: [{ id: '10987654326', display_phone_number: '+44 7000 000006', verified_name: 'Other' }] });
    }
    return base(url, init);
  };
  try {
    const response = await onRequestPost({ request: request(redirectBody()), env: env() });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, error: 'meta_selection_not_artist_waba' });
    assert.equal(calls.some((call) => call.target.includes(`/${foreignWaba}?fields=id%2Cname`)), false,
      'redirect discovery does not admit a different account for selection');
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false);
    assert.equal(calls.some((call) => call.target.includes('/subscribed_apps')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('WhatsApp Embedded Signup CRM redirect tests passed.');

// Since mid-2026 Meta's debug_token for an Embedded Signup token lists no WABA
// target_ids (granular_scopes holds business_management and
// whatsapp_business_manage_events; the flat scopes still carry
// whatsapp_business_management). A pinned route then falls back to its own
// pinned WABA, and the artist's token must still read that WABA and its number.
function currentMetaDebugFetch(calls, { scopes, wabaReadable = true, phoneRows = null } = {}) {
  const base = authorizedFetch(calls);
  return async (url, init = {}) => {
    const target = String(url);
    if (target.includes('/debug_token')) {
      calls.push({ target, init });
      return Response.json({
        data: {
          is_valid: true,
          app_id: '1481226093843982',
          type: 'USER',
          scopes: scopes ?? ['whatsapp_business_management', 'whatsapp_business_messaging', 'business_management', 'public_profile'],
          granular_scopes: [{ scope: 'business_management' }, { scope: 'whatsapp_business_manage_events' }],
        },
      });
    }
    if (!wabaReadable && target.includes(`/${KRISTINA_WABA}`)) {
      calls.push({ target, init });
      return Response.json({ error: { type: 'OAuthException', code: 100, error_subcode: 33 } }, { status: 400 });
    }
    if (phoneRows && target.includes(`/${KRISTINA_WABA}/phone_numbers`)) {
      calls.push({ target, init });
      return Response.json({ data: phoneRows });
    }
    return base(url, init);
  };
}

{
  assert.deepEqual({ ...__testing.PINNED_ARTIST_WABA_IDS }, {
    'vladimir-production': '341184815737145',
    'kristina-production': KRISTINA_WABA,
  });

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = currentMetaDebugFetch(calls);
  try {
    const response = await onRequestPost({ request: request(redirectBody()), env: env() });
    assert.equal(response.status, 200);
    assert.ok(calls.some((call) => call.target.includes(`/${KRISTINA_WABA}?fields=id%2Cname`)),
      'the pinned WABA is read with the artist token');
    const writes = calls
      .filter((call) => call.target.includes('/workers/scripts/') && call.init.method === 'PUT')
      .map((call) => JSON.parse(JSON.parse(String(call.init.body)).text));
    assert.equal(writes.length, 2);
    for (const envelope of writes) {
      assert.equal(envelope.wabaId, KRISTINA_WABA);
      assert.equal(envelope.phoneNumberId, KRISTINA_PHONE);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
}

for (const [label, options, expected] of [
  ['no WhatsApp management granted', { scopes: ['public_profile', 'business_management'] }, { status: 409, error: 'meta_waba_not_discoverable' }],
  ['management without messaging', { scopes: ['whatsapp_business_management', 'business_management', 'public_profile'] }, { status: 409, error: 'meta_waba_not_discoverable' }],
  ['messaging without management', { scopes: ['whatsapp_business_messaging', 'business_management', 'public_profile'] }, { status: 409, error: 'meta_waba_not_discoverable' }],
  ['token cannot read the pinned WABA', { wabaReadable: false }, { status: 400, error: 'meta_request_failed' }],
  ['pinned WABA no longer holds her number', { phoneRows: [{ id: '10987654326', display_phone_number: '+44 7000 000006', verified_name: 'Other' }] }, { status: 409 }],
]) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = currentMetaDebugFetch(calls, options);
  try {
    const response = await onRequestPost({ request: request(redirectBody()), env: env() });
    const payload = await response.json();
    assert.equal(payload.ok, false, label);
    if (expected.error) assert.equal(payload.error, expected.error, label);
    assert.ok(response.status >= 400, label);
    assert.equal(calls.some((call) => call.target.includes('/workers/scripts/')), false, `${label}: nothing written`);
    assert.equal(calls.some((call) => call.target.includes('/subscribed_apps')), false, `${label}: no subscription`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

{
  // An unpinned route gets no fallback: without target_ids it is refused.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = currentMetaDebugFetch(calls);
  try {
    await assert.rejects(
      __testing.discoverPinnedWaba('token', 'secret', '10987654323', null),
      /meta_waba_not_discoverable/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('WhatsApp Embedded Signup pinned-WABA fallback tests passed.');

{
  // A discovery refusal reports the permission names Meta granted, and only
  // names: no ids, no token.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = currentMetaDebugFetch(calls, { scopes: ['whatsapp_business_management', 'public_profile', 'Bad Scope!', 'meta-access-token-for-test'] });
  try {
    const response = await onRequestPost({ request: request(redirectBody()), env: env() });
    assert.equal(response.status, 409);
    const payload = await response.json();
    assert.deepEqual(payload, {
      ok: false,
      error: 'meta_waba_not_discoverable',
      meta_scopes: ['public_profile', 'whatsapp_business_management'],
      meta_granular_scopes: ['business_management:0', 'whatsapp_business_manage_events:0'],
    });
    assert.equal(JSON.stringify(payload).includes(KRISTINA_WABA), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('WhatsApp Embedded Signup scope diagnostic tests passed.');


// Fail closed BEFORE touching encrypted Worker bindings or the global WABA
// subscription. Mere possession of a token and WABA membership is not a
// completed WhatsApp Business App / Cloud API connection.
for (const [label, coexistencePhone] of [
  ['on-premise', { id: KRISTINA_PHONE, is_on_biz_app: true, platform_type: 'ON_PREMISE', status: 'DISCONNECTED' }],
  ['not connected', { id: KRISTINA_PHONE, is_on_biz_app: true, platform_type: 'CLOUD_API', status: 'DISCONNECTED' }],
  ['not on business app', { id: KRISTINA_PHONE, is_on_biz_app: false, platform_type: 'CLOUD_API', status: 'CONNECTED' }],
  ['foreign number', { id: '10987654323', is_on_biz_app: true, platform_type: 'CLOUD_API', status: 'CONNECTED' }],
]) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { coexistencePhone });
  try {
    const result = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(result.status, 409, label);
    assert.deepEqual(await result.json(), { ok: false, error: 'meta_coexistence_not_completed' }, label);
    assert.equal(calls.filter((c) => c.target.includes('/workers/scripts/')).length, 0, label);
    assert.equal(calls.filter((c) => c.target.includes('/smb_app_data')).length, 0, label);
    assert.equal(calls.filter((c) => c.target.includes('/subscribed_apps')).length, 0, label);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// Only the precisely required app-level fields are accepted. WABA subscribed
// apps alone is insufficient; history and contact sync would otherwise vanish.
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls);
  try {
    const result = await onRequest({
      request: request(bodyFor(KRISTINA_ID), { origin: 'https://app.vishartattoo.com' }),
      env: env(),
    });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('access-control-allow-origin'), 'https://app.vishartattoo.com');
    assert.equal(calls.filter((c) => c.target.includes('/smb_app_data')).length, 2);
  } finally { globalThis.fetch = originalFetch; }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { appWebhookFields: ['messages', 'smb_message_echoes'] });
  try {
    const result = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(result.status, 409);
    assert.deepEqual(await result.json(), { ok: false, error: 'meta_coexistence_webhook_fields_missing' });
    assert.equal(calls.some((c) => c.target.includes('/workers/scripts/')), false);
    assert.equal(calls.some((c) => c.target.includes('/smb_app_data')), false);
  } finally { globalThis.fetch = originalFetch; }
}

// Meta's once-per-onboarding endpoint must be reached exactly once for
// contacts, then history, and only AFTER all binding / subscription readbacks.
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls);
  try {
    const result = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(result.status, 200);
    const sync = calls.filter((c) => c.target.includes('/smb_app_data'));
    assert.deepEqual(sync.map((c) => JSON.parse(String(c.init.body)).sync_type), [
      'smb_app_state_sync', 'history',
    ]);
    const lastBindingReadback = calls.findLastIndex((c) =>
      c.target.includes('/workers/scripts/') && c.init.method !== 'PUT');
    assert.ok(calls.indexOf(sync[0]) > lastBindingReadback);
    const complete = calls.findIndex((c) => c.target.includes('/complete_artist_whatsapp_connection'));
    assert.ok(complete > calls.indexOf(sync[1]));
  } finally { globalThis.fetch = originalFetch; }
}

{
  // If Meta rejects a sync request, do not misrepresent the route as
  // connected and never retry the one-time Graph mutation automatically.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { syncFailure: 'smb_app_state_sync' });
  try {
    const result = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(result.status, 500);
    assert.deepEqual((await result.json()).error, 'meta_request_failed');
    assert.equal(calls.filter((c) => c.target.includes('/smb_app_data')).length, 1);
    assert.equal(calls.some((c) => c.target.includes('/complete_artist_whatsapp_connection')), false);
  } finally { globalThis.fetch = originalFetch; }
}


// GET preflight runs before the user opens Meta's QR step. It must not exchange
// a Meta code, mutate Cloudflare Workers or begin any history/contact sync.
{
  const operator = 'https://app.vishartattoo.com';
  const preflight = await onRequest({
    request: new Request(ENDPOINT, { method: 'OPTIONS', headers: {
      origin: operator,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization',
    } }), env: env(),
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), operator);
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/);
  const foreign = await onRequest({
    request: new Request(ENDPOINT, { method: 'OPTIONS', headers: { origin: 'https://other.example' } }),
    env: env(),
  });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
  const unauthenticated = await onRequest({
    request: new Request(ENDPOINT, { headers: { origin: operator } }), env: env(),
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers.get('access-control-allow-origin'), operator);
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls);
  try {
    const result = await onRequestGet({
      request: new Request(`${ENDPOINT}?artist_id=${KRISTINA_ID}`, {
        method: 'GET',
        headers: { authorization: 'Bearer crm-owner-session-token-for-test' },
      }),
      env: env(),
    });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true, ready: true });
    assert.equal(calls.some((c) => c.target.includes('/oauth/access_token')), false);
    assert.equal(calls.some((c) => c.target.includes('/workers/scripts/')), false);
    assert.equal(calls.some((c) => c.target.includes('/smb_app_data')), false);
    const operatorResult = await onRequest({
      request: new Request(`${ENDPOINT}?artist_id=${KRISTINA_ID}`, {
        headers: { origin: 'https://app.vishartattoo.com', authorization: 'Bearer crm-owner-session-token-for-test' },
      }), env: env(),
    });
    assert.equal(operatorResult.status, 200);
    assert.equal(operatorResult.headers.get('access-control-allow-origin'), 'https://app.vishartattoo.com');
  } finally { globalThis.fetch = originalFetch; }
}

{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = authorizedFetch(calls, { appWebhookFields: ['messages'] });
  try {
    const result = await onRequestGet({
      request: new Request(`${ENDPOINT}?artist_id=${KRISTINA_ID}`, {
        method: 'GET',
        headers: { authorization: 'Bearer crm-owner-session-token-for-test' },
      }),
      env: env(),
    });
    assert.equal(result.status, 409);
    assert.deepEqual(await result.json(), { ok: false, error: 'meta_coexistence_webhook_fields_missing' });
    assert.equal(calls.some((c) => c.target.includes('/workers/scripts/')), false);
    assert.equal(calls.some((c) => c.target.includes('/oauth/access_token')), false);
  } finally { globalThis.fetch = originalFetch; }
}


// After a previous accepted contacts request, the next OAuth authorization
// must skip contacts completely and start only the not-yet-used history sync.
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  const progress = new Map([['smb_app_state_sync', 'accepted']]);
  globalThis.fetch = authorizedFetch(calls, { syncProgress: progress });
  try {
    const result = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(result.status, 200);
    assert.deepEqual(calls.filter((c) => c.target.includes('/smb_app_data'))
      .map((c) => JSON.parse(String(c.init.body)).sync_type), ['history']);
    assert.equal(progress.get('smb_app_state_sync'), 'accepted');
    assert.equal(progress.get('history'), 'accepted');
  } finally { globalThis.fetch = originalFetch; }
}

// An ambiguous failure after Meta receives history must never retry it or
// re-issue the previously accepted contacts operation on a new OAuth code.
{
  const progress = new Map();
  const firstCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = authorizedFetch(firstCalls, {
    syncProgress: progress, syncFailure: 'history',
  });
  try {
    const first = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(first.status, 500);
    assert.equal(progress.get('smb_app_state_sync'), 'accepted');
    assert.equal(progress.get('history'), 'claimed');
    assert.deepEqual(firstCalls.filter((c) => c.target.includes('/smb_app_data'))
      .map((c) => JSON.parse(String(c.init.body)).sync_type), [
        'smb_app_state_sync', 'history',
      ]);

    const retryCalls = [];
    globalThis.fetch = authorizedFetch(retryCalls, { syncProgress: progress });
    const again = await onRequestPost({ request: request(bodyFor(KRISTINA_ID)), env: env() });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).error, 'crm_coexistence_sync_progress_blocked');
    assert.equal(retryCalls.filter((c) => c.target.includes('/smb_app_data')).length, 0);
  } finally { globalThis.fetch = originalFetch; }
}
