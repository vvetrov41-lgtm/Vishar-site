const APP_ID = '1481226093843982';
const GRAPH_VERSION = 'v25.0';
const PRODUCTION_CRM_ORIGIN = 'https://crm.vishartattoo.com';
const OPERATOR_CRM_ORIGIN = 'https://app.vishartattoo.com';
const PRODUCTION_SUPABASE_ORIGIN = 'https://vfjexhfdbrjmuxfdvbdx.supabase.co';
// A code is bound to the redirect_uri of the dialog that issued it, and Meta
// refuses an exchange with any other value (100/36008). The browser says which
// dialog that was; each mode maps to exactly one server-owned value, and the
// code is exchanged once with it. Nothing is retried with another value.
//  - crm_root: the CRM-owned OAuth redirect (admin/src/lib/
//    meta-whatsapp-signup-redirect.ts), redirect_uri = the production CRM root.
//  - absent:   the JS SDK popup, exchanged without redirect_uri as Meta
//    documents for SDK-issued codes.
const META_OAUTH_REDIRECT_URIS = Object.freeze({
  crm_root: `${PRODUCTION_CRM_ORIGIN}/`,
});
const WEBHOOK_WORKER = 'vishar-whatsapp-webhook-production';
const DRAIN_WORKER = 'vishar-whatsapp-drain-production';
const MAX_BODY_BYTES = 4096;
const PROVIDER_ID = /^[0-9]{5,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ARTIST_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Artists whose WhatsApp number is already known. Embedded Signup lets the
// operator pick any WABA their Meta login reaches, and a WABA can hold more
// than one number, so for these routes the selected phone number id must be
// the artist's own before any binding is replaced; otherwise another number
// could take over the artist's inbound and outbound traffic. The WABA id is
// not checked: Coexistence may return the same number under another WABA. If
// Meta ever issues a new id for the same number, provisioning is refused
// (fail-closed) until the new id is reviewed and pinned here.
const PINNED_ARTIST_PHONE_NUMBER_IDS = Object.freeze({
  'vladimir-production': '328102027058293',
  'kristina-production': '518907894641289',
});
// The WABA each pinned number lives in (as in existing-account/provision.js).
// Since mid-2026 Meta's debug_token for Embedded Signup tokens no longer lists
// WABA target_ids, so a code-only callback cannot name its WABA. A pinned
// route then uses this one, and verifyMetaSelection proves with the artist's
// own token that it can read that WABA and that the WABA holds the number.
const PINNED_ARTIST_WABA_IDS = Object.freeze({
  'vladimir-production': '341184815737145',
  'kristina-production': '462106700328578',
});

function requirePinnedSelection(integrationKey, phoneNumberId) {
  const pinned = PINNED_ARTIST_PHONE_NUMBER_IDS[integrationKey];
  if (pinned && phoneNumberId !== pinned) {
    throw Object.assign(new Error('meta_selection_not_artist_number'), { status: 409 });
  }
}

function edgeSafeStatus(status) {
  if (!Number.isInteger(status) || status < 400 || status > 599) return 500;
  return status >= 500 ? 500 : status;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      pragma: 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}

async function boundedJson(request) {
  const declared = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new Error('body_too_large');
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new Error('body_too_large');
  return JSON.parse(text);
}

function bearerToken(request) {
  const value = request.headers.get('authorization') || '';
  const match = /^Bearer ([^\s]{20,4096})$/.exec(value);
  return match ? match[1] : null;
}

async function responseJson(response) {
  return response.json().catch(() => ({}));
}

async function noFollowFetch(url, init = {}) {
  const response = await fetch(url, { ...init, redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) {
    throw Object.assign(new Error('upstream_redirect_rejected'), { status: 502 });
  }
  return response;
}

function binding(env, name) {
  return typeof env?.[name] === 'string' ? env[name].trim() : '';
}

function supabasePublishableKey(env) {
  return binding(env, 'SUPABASE_PUBLISHABLE_KEY');
}

async function requireCrmOperator(request, env) {
  const token = bearerToken(request);
  if (!token) throw Object.assign(new Error('crm_auth_required'), { status: 401 });
  const publishableKey = supabasePublishableKey(env);
  if (!publishableKey) throw Object.assign(new Error('server_not_configured'), { status: 503 });

  let authResponse;
  try {
    authResponse = await noFollowFetch(`${PRODUCTION_SUPABASE_ORIGIN}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        authorization: `Bearer ${token}`,
        accept: 'application/json',
      },
    });
  } catch {
    throw Object.assign(new Error('crm_auth_transport_failed'), { status: 502 });
  }
  if (!authResponse.ok) throw Object.assign(new Error('crm_auth_rejected'), { status: 401 });
  const user = await responseJson(authResponse);
  const userId = typeof user.id === 'string' ? user.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw Object.assign(new Error('crm_auth_rejected'), { status: 401 });

  const profileUrl = new URL(`${PRODUCTION_SUPABASE_ORIGIN}/rest/v1/profiles`);
  profileUrl.searchParams.set('id', `eq.${userId}`);
  profileUrl.searchParams.set('select', 'id,role,is_active');
  profileUrl.searchParams.set('limit', '1');
  let profileResponse;
  try {
    profileResponse = await noFollowFetch(profileUrl.toString(), {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        authorization: `Bearer ${token}`,
        accept: 'application/json',
      },
    });
  } catch {
    throw Object.assign(new Error('crm_profile_transport_failed'), { status: 502 });
  }
  if (!profileResponse.ok) throw Object.assign(new Error('crm_profile_check_failed'), { status: 503 });
  const profiles = await responseJson(profileResponse);
  const profile = Array.isArray(profiles) && profiles.length === 1 ? profiles[0] : null;
  if (
    !profile
    || profile.id !== userId
    || !['owner', 'booking_manager'].includes(profile.role)
    || profile.is_active !== true
  ) {
    throw Object.assign(new Error('crm_operator_required'), { status: 403 });
  }
  return { token, userId, role: profile.role };
}

async function requireArtistIntegrationCapability(operator, env, artistId) {
  const publishableKey = supabasePublishableKey(env);
  const membershipUrl = new URL(`${PRODUCTION_SUPABASE_ORIGIN}/rest/v1/artist_memberships`);
  membershipUrl.searchParams.set('profile_id', `eq.${operator.userId}`);
  membershipUrl.searchParams.set('artist_id', `eq.${artistId}`);
  membershipUrl.searchParams.set('select', 'profile_id,artist_id,access_level,can_manage_integrations,is_active');
  membershipUrl.searchParams.set('limit', '2');
  const membershipResponse = await noFollowFetch(membershipUrl.toString(), {
    method: 'GET',
    headers: {
      apikey: publishableKey,
      authorization: `Bearer ${operator.token}`,
      accept: 'application/json',
    },
  });
  if (!membershipResponse.ok) throw Object.assign(new Error('crm_membership_check_failed'), { status: 503 });
  const memberships = await responseJson(membershipResponse);
  const membership = Array.isArray(memberships) && memberships.length === 1 ? memberships[0] : null;
  if (
    !membership
    || membership.profile_id !== operator.userId
    || membership.artist_id !== artistId
    || membership.access_level === 'read_only'
    || membership.can_manage_integrations !== true
    || membership.is_active !== true
  ) {
    throw Object.assign(new Error('crm_artist_integration_not_permitted'), { status: 403 });
  }
}

function whatsappBindingName(integrationKey) {
  const escaped = [...integrationKey]
    .map((value) => (value === '_' ? '__' : value === '-' ? '_H' : value.toUpperCase()))
    .join('');
  return `ARTIST_WHATSAPP_${escaped}`;
}

async function requireApprovedRoute(operator, env, artistId) {
  const publishableKey = supabasePublishableKey(env);
  const headers = {
    apikey: publishableKey,
    authorization: `Bearer ${operator.token}`,
    accept: 'application/json',
  };
  const artistUrl = new URL(`${PRODUCTION_SUPABASE_ORIGIN}/rest/v1/artists`);
  artistUrl.searchParams.set('id', `eq.${artistId}`);
  artistUrl.searchParams.set('select', 'id,slug,is_active');
  artistUrl.searchParams.set('limit', '2');
  const routeUrl = new URL(`${PRODUCTION_SUPABASE_ORIGIN}/rest/v1/artist_integrations`);
  routeUrl.searchParams.set('artist_id', `eq.${artistId}`);
  routeUrl.searchParams.set('integration_type', 'eq.whatsapp');
  routeUrl.searchParams.set('select', 'artist_id,provider,integration_key,is_enabled,configuration');
  routeUrl.searchParams.set('limit', '2');
  const [artistResponse, routeResponse] = await Promise.all([
    noFollowFetch(artistUrl.toString(), { method: 'GET', headers }),
    noFollowFetch(routeUrl.toString(), { method: 'GET', headers }),
  ]);
  if (!artistResponse.ok || !routeResponse.ok) {
    throw Object.assign(new Error('crm_route_check_failed'), { status: 502 });
  }
  const artists = await responseJson(artistResponse);
  const routes = await responseJson(routeResponse);
  const artist = Array.isArray(artists) && artists.length === 1 ? artists[0] : null;
  const route = Array.isArray(routes) && routes.length === 1 ? routes[0] : null;
  const configuration = route?.configuration;
  const safeConfiguration = configuration
    && typeof configuration === 'object'
    && !Array.isArray(configuration)
    && Object.keys(configuration).length === 0;
  if (
    !artist
    || artist.id !== artistId
    || !ARTIST_SLUG.test(artist.slug)
    || artist.is_active !== true
    || !route
    || route.artist_id !== artistId
    || route.provider !== 'meta_cloud_api'
    || route.integration_key !== `${artist.slug}-production`
    || route.is_enabled !== true
    || !safeConfiguration
  ) {
    throw Object.assign(new Error('crm_route_not_ready'), { status: 409 });
  }
  return {
    integrationKey: route.integration_key,
    bindingName: whatsappBindingName(route.integration_key),
  };
}

async function graph(url, init = {}) {
  const response = await noFollowFetch(url, init);
  const payload = await responseJson(response);
  if (!response.ok) {
    const graphCode = Number.isInteger(payload?.error?.code) ? payload.error.code : null;
    const graphSubcode = Number.isInteger(payload?.error?.error_subcode)
      ? payload.error.error_subcode
      : null;
    throw Object.assign(new Error('meta_request_failed'), {
      status: 502,
      graphCode,
      graphSubcode,
      upstreamStatus: response.status,
    });
  }
  return payload;
}

async function exchangeCode(code, appSecret, redirectUri = null) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`;
  const form = new URLSearchParams({
    client_id: APP_ID,
    client_secret: appSecret,
    code,
    grant_type: 'authorization_code',
  });
  if (redirectUri) form.set('redirect_uri', redirectUri);
  let payload;
  try {
    payload = await graph(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        accept: 'application/json',
      },
      body: form.toString(),
    });
  } catch (error) {
    if (error?.message === 'meta_request_failed' && error?.graphCode === 1) {
      throw Object.assign(new Error('meta_app_secret_invalid'), { status: 502 });
    }
    throw error;
  }
  const token = typeof payload.access_token === 'string' ? payload.access_token : '';
  if (!token) throw Object.assign(new Error('meta_token_exchange_failed'), { status: 502 });
  return token;
}

function extractUniqueWhatsappTargetIds(debugData) {
  if (!debugData || debugData.is_valid !== true || String(debugData.app_id || '') !== APP_ID) {
    throw Object.assign(new Error('meta_token_invalid'), { status: 409 });
  }
  const granular = Array.isArray(debugData.granular_scopes) ? debugData.granular_scopes : [];
  const ids = new Set();
  for (const grant of granular) {
    if (grant?.scope !== 'whatsapp_business_management' || !Array.isArray(grant.target_ids)) continue;
    for (const targetId of grant.target_ids) {
      const normalized = String(targetId || '').trim();
      if (PROVIDER_ID.test(normalized)) ids.add(normalized);
    }
  }
  return [...ids];
}

const MAX_PINNED_DISCOVERY_WABAS = 10;

async function tokenWabaIds(accessToken, appSecret) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/debug_token`);
  url.searchParams.set('input_token', accessToken);
  const debug = await graph(url.toString(), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${APP_ID}|${appSecret}`,
      accept: 'application/json',
    },
  });
  const targetIds = extractUniqueWhatsappTargetIds(debug?.data);
  const scopes = Array.isArray(debug?.data?.scopes) ? debug.data.scopes : [];
  // Permission names only (never ids or tokens), returned with a discovery
  // refusal so the operator can see what Meta actually granted.
  const scopeDiagnostic = {
    scopes: safeScopeNames(scopes),
    granular: safeScopeNames((Array.isArray(debug?.data?.granular_scopes) ? debug.data.granular_scopes : [])
      .map((grant) => (typeof grant?.scope === 'string'
        ? `${grant.scope}:${Array.isArray(grant.target_ids) ? grant.target_ids.length : 0}`
        : ''))),
  };
  // The drain and webhook Workers send with this token, so the fallback needs
  // messaging as well as management, as the existing-account path requires.
  return {
    targetIds,
    scopeDiagnostic,
    grantsWhatsApp: scopes.includes('whatsapp_business_management')
      && scopes.includes('whatsapp_business_messaging'),
  };
}

function safeScopeNames(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && /^[a-z_]{1,64}(:\d{1,3})?$/.test(value)))]
    .sort()
    .slice(0, 16);
}

function notDiscoverable(scopeDiagnostic = null) {
  return Object.assign(new Error('meta_waba_not_discoverable'), { status: 409, scopeDiagnostic });
}

async function discoverWabaFromToken(accessToken, appSecret) {
  const { targetIds, scopeDiagnostic } = await tokenWabaIds(accessToken, appSecret);
  if (targetIds.length === 0) throw notDiscoverable(scopeDiagnostic);
  if (targetIds.length !== 1) throw Object.assign(new Error('meta_waba_selection_ambiguous'), { status: 409 });
  return targetIds[0];
}

// A code-only callback carries no WABA id. For a pinned route, pick the one
// WABA the token grants that holds the artist's own number; none or more
// than one is refused.
async function discoverPinnedWaba(accessToken, appSecret, pinnedPhoneNumberId, pinnedWabaId = null) {
  const { targetIds, grantsWhatsApp, scopeDiagnostic } = await tokenWabaIds(accessToken, appSecret);
  if (targetIds.length === 0) {
    // No target_ids: only the artist's own pinned WABA, and only when the user
    // granted WhatsApp management and messaging. Access is then proven
    // functionally.
    if (pinnedWabaId && grantsWhatsApp) return pinnedWabaId;
    throw notDiscoverable(scopeDiagnostic);
  }
  if (targetIds.length === 1) return targetIds[0];
  if (targetIds.length > MAX_PINNED_DISCOVERY_WABAS) {
    throw Object.assign(new Error('meta_waba_selection_ambiguous'), { status: 409 });
  }
  const holders = [];
  for (const wabaId of targetIds) {
    const phonesUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/phone_numbers`);
    phonesUrl.searchParams.set('fields', 'id');
    phonesUrl.searchParams.set('limit', '100');
    const phones = await graph(phonesUrl.toString(), {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    });
    const rows = Array.isArray(phones?.data) ? phones.data : [];
    if (rows.some((row) => String(row?.id || '') === pinnedPhoneNumberId)) holders.push(wabaId);
  }
  if (holders.length === 0) throw Object.assign(new Error('meta_phone_not_in_waba'), { status: 409 });
  if (holders.length !== 1) throw Object.assign(new Error('meta_waba_selection_ambiguous'), { status: 409 });
  return holders[0];
}

async function verifyMetaSelection(accessToken, wabaId, requestedPhoneNumberId) {
  const wabaUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}`);
  wabaUrl.searchParams.set('fields', 'id,name');
  const waba = await graph(wabaUrl.toString(), {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  if (String(waba.id || '') !== wabaId) throw Object.assign(new Error('meta_waba_mismatch'), { status: 409 });

  const phonesUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/phone_numbers`);
  phonesUrl.searchParams.set('fields', 'id,display_phone_number,verified_name');
  // Meta pages /phone_numbers; one explicit page of 100 covers any WABA here,
  // as in the existing-account path.
  phonesUrl.searchParams.set('limit', '100');
  const phones = await graph(phonesUrl.toString(), {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  const available = Array.isArray(phones.data)
    ? phones.data.filter((item) => PROVIDER_ID.test(String(item?.id || '')))
    : [];

  let selected = null;
  if (requestedPhoneNumberId) {
    selected = available.find((item) => String(item.id) === requestedPhoneNumberId) || null;
    if (!selected) throw Object.assign(new Error('meta_phone_not_in_waba'), { status: 409 });
  } else {
    if (available.length === 0) throw Object.assign(new Error('meta_phone_not_found'), { status: 409 });
    if (available.length !== 1) throw Object.assign(new Error('meta_phone_selection_ambiguous'), { status: 409 });
    [selected] = available;
  }

  return {
    phoneNumberId: String(selected.id),
    wabaName: typeof waba.name === 'string' ? waba.name : null,
    displayPhoneNumber: typeof selected.display_phone_number === 'string' ? selected.display_phone_number : null,
    verifiedName: typeof selected.verified_name === 'string' ? selected.verified_name : null,
  };
}


const KRISTINA_COEXISTENCE_KEY = 'kristina-production';
const REQUIRED_COEXISTENCE_WEBHOOK_FIELDS = Object.freeze([
  'messages',
  'account_update',
  'smb_message_echoes',
  'smb_app_state_sync',
  'history',
]);

// The embedded signup code is single-use. No automatic retry of smb_app_data:
// Meta permits one request per sync_type per onboarding. Deliberately discard
// the provider response and all resulting history/contact webhook payloads.
async function requireCloudApiCoexistence(accessToken, phoneNumberId) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}`);
  url.searchParams.set('fields', 'is_on_biz_app,platform_type,status');
  const phone = await graph(url.toString(), {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  if (String(phone?.id || '') !== phoneNumberId
      || phone?.is_on_biz_app !== true
      || phone?.platform_type !== 'CLOUD_API'
      || phone?.status !== 'CONNECTED') {
    throw Object.assign(new Error('meta_coexistence_not_completed'), { status: 409 });
  }
}

async function requireCoexistenceWebhookFields(metaAppSecret) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${APP_ID}/subscriptions`);
  const payload = await graph(url.toString(), {
    headers: { authorization: `Bearer ${APP_ID}|${metaAppSecret}`, accept: 'application/json' },
  });
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const matching = rows.filter((row) => row?.object === 'whatsapp_business_account');
  if (matching.length !== 1 || matching[0].active === false) {
    throw Object.assign(new Error('meta_coexistence_webhooks_not_ready'), { status: 409 });
  }
  const subscribed = new Set(
    (Array.isArray(matching[0].fields) ? matching[0].fields : [])
      .map((field) => typeof field === 'string' ? field : field?.name)
      .filter((name) => typeof name === 'string'),
  );
  if (!REQUIRED_COEXISTENCE_WEBHOOK_FIELDS.every((field) => subscribed.has(field))) {
    throw Object.assign(new Error('meta_coexistence_webhook_fields_missing'), { status: 409 });
  }
}

async function initiateCoexistenceSync(accessToken, phoneNumberId, syncType) {
  if (syncType !== 'smb_app_state_sync' && syncType !== 'history') {
    throw Object.assign(new Error('meta_coexistence_sync_invalid'), { status: 500 });
  }
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/smb_app_data`;
  const payload = await graph(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: syncType }),
  });
  if (payload?.messaging_product !== 'whatsapp'
      || typeof payload.request_id !== 'string'
      || !/^[A-Za-z0-9_-]{4,128}$/.test(payload.request_id)) {
    throw Object.assign(new Error('meta_coexistence_sync_response_invalid'), { status: 502 });
  }
}


async function coexistenceSyncRpc(operator, env, rpcName, body) {
  if (rpcName !== 'claim_whatsapp_coexistence_sync'
      && rpcName !== 'record_whatsapp_coexistence_sync_accepted') {
    throw Object.assign(new Error('coexistence_progress_invalid'), { status: 500 });
  }
  const response = await noFollowFetch(`${PRODUCTION_SUPABASE_ORIGIN}/rest/v1/rpc/${rpcName}`, {
    method: 'POST',
    headers: {
      apikey: supabasePublishableKey(env),
      authorization: `Bearer ${operator.token}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw Object.assign(new Error('crm_coexistence_sync_progress_blocked'), { status: 409 });
  }
  return responseJson(response);
}

// Claim is committed before Meta's single-use POST. If the response was lost,
// the claim remains uncertain and blocks retries instead of issuing a second
// Graph request. Successfully accepted contacts can be skipped on a new
// authorization so a failed history step remains recoverable.
async function ensureCoexistenceSyncedOnce(operator, env, artistId, wabaId, phoneNumberId, accessToken, syncType) {
  const decision = await coexistenceSyncRpc(operator, env, 'claim_whatsapp_coexistence_sync', {
    p_artist_id: artistId,
    p_waba_id: wabaId,
    p_phone_number_id: phoneNumberId,
    p_sync_type: syncType,
  });
  if (decision === 'already_accepted') return;
  if (decision !== 'execute') {
    throw Object.assign(new Error('crm_coexistence_sync_progress_invalid'), { status: 409 });
  }
  await initiateCoexistenceSync(accessToken, phoneNumberId, syncType);
  const recorded = await coexistenceSyncRpc(operator, env, 'record_whatsapp_coexistence_sync_accepted', {
    p_artist_id: artistId,
    p_sync_type: syncType,
  });
  if (recorded?.accepted !== true) {
    throw Object.assign(new Error('crm_coexistence_sync_receipt_invalid'), { status: 409 });
  }
}

function cloudflareSecretsUrl(env, worker) {
  return `https://api.cloudflare.com/client/v4/accounts/${binding(env, 'CLOUDFLARE_ACCOUNT_ID')}/workers/scripts/${worker}/secrets`;
}

async function putWorkerSecret(env, worker, bindingName, envelope) {
  const response = await noFollowFetch(cloudflareSecretsUrl(env, worker), {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${binding(env, 'CLOUDFLARE_WORKERS_EDIT_TOKEN')}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ name: bindingName, text: envelope, type: 'secret_text' }),
  });
  const payload = await responseJson(response);
  if (!response.ok || payload.success !== true || payload?.result?.name !== bindingName) {
    throw Object.assign(new Error('cloudflare_binding_write_failed'), { status: 502 });
  }
}

function cloudflareSecretRows(payload) {
  if (Array.isArray(payload?.result)) return payload.result;
  if (Array.isArray(payload?.result?.secrets)) return payload.result.secrets;
  return [];
}

async function requireWorkerSecretReadback(env, worker, bindingName) {
  const response = await noFollowFetch(cloudflareSecretsUrl(env, worker), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${binding(env, 'CLOUDFLARE_WORKERS_EDIT_TOKEN')}`,
      accept: 'application/json',
    },
  });
  const payload = await responseJson(response);
  const present = response.ok
    && payload.success === true
    && cloudflareSecretRows(payload).some((secret) => secret?.name === bindingName);
  if (!present) {
    throw Object.assign(new Error('cloudflare_binding_readback_failed'), { status: 502 });
  }
}

async function subscribeWaba(accessToken, wabaId) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/subscribed_apps`;
  const payload = await graph(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  if (payload.success !== true) throw Object.assign(new Error('meta_waba_subscription_failed'), { status: 502 });
}

async function requireWabaSubscriptionReadback(accessToken, wabaId) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/subscribed_apps`);
  // Meta's subscribed_apps edge normally returns the subscribed app ID
  // inside whatsapp_business_api_data, not at the top level. Avoid a fields
  // projection that may hide that nested object; never trust POST success
  // alone without the exact application ID in the GET readback.
  const payload = await graph(url.toString(), {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  // Only the exact app proves the subscription. Keep actionable, safe failure codes.
  if (!Array.isArray(payload?.data)) {
    throw Object.assign(new Error('meta_waba_subscription_response_invalid'), { status: 502 });
  }
  if (payload.data.length === 0) {
    throw Object.assign(new Error('meta_waba_subscription_not_found'), { status: 502 });
  }
  const appIds = payload.data.map((app) => {
    const id = app?.whatsapp_business_api_data?.id ?? app?.id;
    return typeof id === 'string' && PROVIDER_ID.test(id) ? id : null;
  });
  if (appIds.includes(APP_ID)) return;
  throw Object.assign(new Error(
    appIds.some(Boolean) ? 'meta_waba_subscription_app_mismatch' : 'meta_waba_subscription_response_invalid',
  ), { status: 502 });
}

async function markIntegrationConnected(operator, env, artistId, route) {
  const response = await noFollowFetch(
    `${PRODUCTION_SUPABASE_ORIGIN}/rest/v1/rpc/complete_artist_whatsapp_connection`,
    {
      method: 'POST',
      headers: {
        apikey: supabasePublishableKey(env),
        authorization: `Bearer ${operator.token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        p_artist_id: artistId,
        p_integration_key: route.integrationKey,
      }),
    },
  );
  if (!response.ok) {
    throw Object.assign(new Error('crm_connected_state_update_failed'), { status: 502 });
  }
  const readback = await responseJson(response);
  const configuration = readback?.configuration;
  const safeConfiguration = configuration
    && typeof configuration === 'object'
    && !Array.isArray(configuration)
    && Object.keys(configuration).length === 0;
  const connectedAt = typeof readback?.connected_at === 'string'
    && Number.isFinite(Date.parse(readback.connected_at))
    ? readback.connected_at
    : '';
  if (
    readback?.artist_id !== artistId
    || readback?.integration_key !== route.integrationKey
    || readback?.is_enabled !== true
    || !connectedAt
    || !safeConfiguration
  ) {
    throw Object.assign(new Error('crm_connected_state_readback_failed'), { status: 502 });
  }
  return connectedAt;
}

function requireServerConfiguration(env) {
  for (const name of [
    'META_APP_SECRET',
    'SUPABASE_PUBLISHABLE_KEY',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_WORKERS_EDIT_TOKEN',
  ]) {
    if (typeof env[name] !== 'string' || !env[name].trim()) {
      throw Object.assign(new Error('server_not_configured'), { status: 503 });
    }
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  if (url.origin !== PRODUCTION_CRM_ORIGIN
      || ![PRODUCTION_CRM_ORIGIN, OPERATOR_CRM_ORIGIN].includes(request.headers.get('origin'))) {
    return json({ ok: false, error: 'origin_not_allowed' }, 403);
  }
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
    return json({ ok: false, error: 'json_required' }, 415);
  }

  let stage = 'server_configuration';
  try {
    requireServerConfiguration(env);
    stage = 'crm_operator';
    const operator = await requireCrmOperator(request, env);
    stage = 'request_parse';
    const body = await boundedJson(request);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const artistId = typeof body?.artist_id === 'string' ? body.artist_id : '';
    const browserWabaId = typeof body?.session?.waba_id === 'string' ? body.session.waba_id.trim() : '';
    const browserPhoneNumberId = typeof body?.session?.phone_number_id === 'string'
      ? body.session.phone_number_id.trim()
      : '';
    const redirectUriMode = body?.redirect_uri_mode ?? null;
    const redirectUri = redirectUriMode === null
      ? null
      : Object.prototype.hasOwnProperty.call(META_OAUTH_REDIRECT_URIS, redirectUriMode)
        ? META_OAUTH_REDIRECT_URIS[redirectUriMode]
        : undefined;

    if (
      redirectUri === undefined
      || (redirectUri && (browserWabaId || browserPhoneNumberId))
      || !UUID.test(artistId)
      || code.length < 10
      || code.length > 2048
      || (browserWabaId && !PROVIDER_ID.test(browserWabaId))
      || (browserPhoneNumberId && !PROVIDER_ID.test(browserPhoneNumberId))
      || (browserPhoneNumberId && !browserWabaId)
    ) {
      return json({ ok: false, error: 'invalid_signup_session' }, 400);
    }

    stage = 'artist_membership';
    await requireArtistIntegrationCapability(operator, env, artistId);
    stage = 'route_check';
    const route = await requireApprovedRoute(operator, env, artistId);
    stage = 'token_exchange';
    const metaAppSecret = binding(env, 'META_APP_SECRET');
    const accessToken = await exchangeCode(code, metaAppSecret, redirectUri);
    stage = 'waba_discovery';
    const pinnedPhoneNumberId = PINNED_ARTIST_PHONE_NUMBER_IDS[route.integrationKey] || null;
    const wabaId = browserWabaId || (pinnedPhoneNumberId
      ? await discoverPinnedWaba(
        accessToken,
        metaAppSecret,
        pinnedPhoneNumberId,
        PINNED_ARTIST_WABA_IDS[route.integrationKey] || null,
      )
      : await discoverWabaFromToken(accessToken, metaAppSecret));
    stage = 'meta_selection';
    if (route.integrationKey === KRISTINA_COEXISTENCE_KEY
      && wabaId !== PINNED_ARTIST_WABA_IDS[KRISTINA_COEXISTENCE_KEY]) {
      throw Object.assign(new Error('meta_selection_not_artist_waba'), { status: 409 });
    }
    // Coexistence may finish without a phone number id; a pinned route then
    // asks for its own number, which verifyMetaSelection still requires to
    // belong to the returned WABA.
    const requestedPhoneNumberId = browserPhoneNumberId || pinnedPhoneNumberId;
    const safeMeta = await verifyMetaSelection(accessToken, wabaId, requestedPhoneNumberId);
    stage = 'artist_number_pin';
    requirePinnedSelection(route.integrationKey, safeMeta.phoneNumberId);
    // This is an existing Business App number. Do not persist credentials or
    // declare success if Meta has not finished switching it to Cloud API.
    const isKristinaCoexistence = route.integrationKey === KRISTINA_COEXISTENCE_KEY;
    if (isKristinaCoexistence) {
      stage = 'coexistence_phone_preflight';
      await requireCloudApiCoexistence(accessToken, safeMeta.phoneNumberId);
      stage = 'coexistence_webhook_preflight';
      await requireCoexistenceWebhookFields(metaAppSecret);
    }
    const envelope = JSON.stringify({
      artistId,
      integrationKey: route.integrationKey,
      phoneNumberId: safeMeta.phoneNumberId,
      accessToken,
      wabaId,
      appSecret: metaAppSecret,
    });

    stage = 'drain_binding';
    await putWorkerSecret(env, DRAIN_WORKER, route.bindingName, envelope);
    stage = 'webhook_binding';
    await putWorkerSecret(env, WEBHOOK_WORKER, route.bindingName, envelope);
    stage = 'waba_subscription';
    await subscribeWaba(accessToken, wabaId);

    stage = 'meta_readback';
    const safeMetaReadback = await verifyMetaSelection(accessToken, wabaId, safeMeta.phoneNumberId);
    stage = 'subscription_readback';
    await requireWabaSubscriptionReadback(accessToken, wabaId);
    stage = 'drain_binding_readback';
    await requireWorkerSecretReadback(env, DRAIN_WORKER, route.bindingName);
    stage = 'webhook_binding_readback';
    await requireWorkerSecretReadback(env, WEBHOOK_WORKER, route.bindingName);
    if (isKristinaCoexistence) {
      stage = 'coexistence_phone_readback';
      await requireCloudApiCoexistence(accessToken, safeMeta.phoneNumberId);
      // Explicit option A: initiate Meta's one-time handshake, but do NOT
      // retain contact records or historical messages in the CRM. The signed
      // webhook handler ignores the history and smb_app_state_sync fields.
      stage = 'coexistence_contact_sync';
      await ensureCoexistenceSyncedOnce(operator, env, artistId, wabaId, safeMeta.phoneNumberId, accessToken, 'smb_app_state_sync');
      stage = 'coexistence_history_sync';
      await ensureCoexistenceSyncedOnce(operator, env, artistId, wabaId, safeMeta.phoneNumberId, accessToken, 'history');
    }
    stage = 'crm_connected_state';
    const connectedAt = await markIntegrationConnected(operator, env, artistId, route);

    return json({
      ok: true,
      connected: true,
      connected_at: connectedAt,
      integration_key: route.integrationKey,
      waba_name: safeMetaReadback.wabaName,
      display_phone_number: safeMetaReadback.displayPhoneNumber,
      verified_name: safeMetaReadback.verifiedName,
    });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    const classifiedError = typeof error?.message === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.message)
      ? error.message
      : null;
    const safeError = classifiedError || `provisioning_failed_${stage}`;
    const body = { ok: false, error: safeError };
    if (safeError === 'meta_waba_not_discoverable' && error?.scopeDiagnostic) {
      body.meta_scopes = error.scopeDiagnostic.scopes;
      body.meta_granular_scopes = error.scopeDiagnostic.granular;
    }
    if (safeError === 'meta_request_failed') {
      body.graph_code = Number.isInteger(error?.graphCode) ? error.graphCode : null;
      body.graph_subcode = Number.isInteger(error?.graphSubcode) ? error.graphSubcode : null;
      body.upstream_status = Number.isInteger(error?.upstreamStatus) ? error.upstreamStatus : null;
    }
    return json(body, edgeSafeStatus(status));
  }
}

// Read-only readiness check BEFORE opening Meta's irreversible signup UI.
// Fails before the QR step when app-level Coexistence webhooks are missing.
export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  if (url.origin !== PRODUCTION_CRM_ORIGIN) {
    return json({ ok: false, error: 'origin_not_allowed' }, 403);
  }
  try {
    requireServerConfiguration(env);
    const operator = await requireCrmOperator(request, env);
    const artistId = url.searchParams.get('artist_id') || '';
    if (!UUID.test(artistId)) {
      return json({ ok: false, error: 'invalid_artist_id' }, 400);
    }
    await requireArtistIntegrationCapability(operator, env, artistId);
    const route = await requireApprovedRoute(operator, env, artistId);
    if (route.integrationKey !== KRISTINA_COEXISTENCE_KEY) {
      return json({ ok: false, error: 'coexistence_preflight_not_applicable' }, 409);
    }
    await requireCoexistenceWebhookFields(binding(env, 'META_APP_SECRET'));
    return json({ ok: true, ready: true });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    const safeError = typeof error?.message === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.message)
      ? error.message : 'meta_coexistence_preflight_failed';
    return json({ ok: false, error: safeError }, edgeSafeStatus(status));
  }
}

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const operator = url.origin === PRODUCTION_CRM_ORIGIN
    && request.headers.get('origin') === OPERATOR_CRM_ORIGIN;
  if (request.method === 'OPTIONS') {
    if (!operator) return json({ ok: false, error: 'origin_not_allowed' }, 403);
    return new Response(null, { status: 204, headers: {
      'access-control-allow-origin': OPERATOR_CRM_ORIGIN,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '300',
      vary: 'Origin',
    } });
  }
  const response = request.method === 'GET' ? await onRequestGet(context)
    : request.method === 'POST' ? await onRequestPost(context)
      : json({ ok: false, error: 'method_not_allowed' }, 405);
  if (operator) {
    response.headers.set('access-control-allow-origin', OPERATOR_CRM_ORIGIN);
    response.headers.set('vary', 'Origin');
  }
  return response;
}

export const __testing = {
  bearerToken,
  binding,
  edgeSafeStatus,
  whatsappBindingName,
  noFollowFetch,
  requireServerConfiguration,
  extractUniqueWhatsappTargetIds,
  requirePinnedSelection,
  META_OAUTH_REDIRECT_URIS,
  PINNED_ARTIST_WABA_IDS,
  discoverPinnedWaba,
  requireCloudApiCoexistence,
  requireCoexistenceWebhookFields,
  initiateCoexistenceSync,
};
