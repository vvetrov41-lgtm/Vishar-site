// Vishar CRM Instagram connector.
//
// One Worker owns the whole Instagram provider surface:
//
//   POST /v1/connections/start       operator-initiated OAuth, returns a URL
//   GET  /oauth/instagram/callback   Meta redirect, binds the account
//   GET  /v1/connections/status      non-secret connection state for the CRM
//   POST /v1/connections/disconnect  operator disconnect, destroys the token
//   GET  /v1/insights/reel           insights of one own Reel, off by default
//   POST|GET|DELETE /v1/insights/reels
//                                    published Reel receipts and their stored
//                                    readings, off by default
//   /v1/reels/lab, /v1/reels/audio    packages, review and Trial Reels schedule
//                                    (lib/reel-lab.js), off by default
//   GET  /webhook                    Meta verification challenge
//   POST /webhook                    signed Meta notifications
//   scheduled                        token renewal, outbound drain, enrichment
//   POST instagram.internal/internal/instagram/maintain
//                                    webhook subscription + token renewal,
//                                    called only over the shared scheduler's
//                                    Service Binding
//
// Why a dedicated Worker rather than extending the live WhatsApp webhook
// Worker (see docs/crm/adr/0007):
//
//   * `vishar-whatsapp-webhook-production` is already serving Meta callbacks
//     for a production account. Adding an OAuth surface, two KV namespaces and
//     a token encryption key to it would force a redeploy of a live public
//     Meta callback for a feature it does not need.
//
//   * Instagram Login issues refreshable long-lived *user* tokens. Keeping
//     that store isolated from WhatsApp's static per-artist envelopes limits
//     what a single Worker compromise yields.
//
//   * The channel-neutral half of the engine already lives in Postgres, so a
//     second Worker is a second adapter, not a second engine.
//
// Nothing here logs a token, a participant identifier or message content.

import {
  INSTAGRAM_GRAPH_VERSION,
  INSTAGRAM_INSIGHTS_SCOPE,
  INSTAGRAM_SCOPES,
  InstagramError,
  REFRESH_WHEN_REMAINING_SECONDS,
  authorizationUrl,
  deleteToken,
  enableWebhookSubscription,
  exchangeAuthorizationCode,
  exchangeLongLivedToken,
  getConnectedAccount,
  getParticipantProfile,
  getReelInsights,
  getVoiceAttachment,
  loadToken,
  loadInsightsToken,
  messagingAnchor,
  storeInsightsToken,
  refreshLongLivedToken,
  sendInstagramMessage,
  storeToken,
} from './lib/instagram.js';
import {
  createInstagramSupabase,
  isSupabasePublishableKey,
  isSupabaseSecretKey,
} from './lib/instagram-supabase.js';
import {
  INSTAGRAM_WEBHOOK_PATH,
  handleInstagramWebhook,
} from './lib/instagram-webhook.js';
import { drainCommunicationOutbox, randomWorkerId } from './lib/communications-drain.js';
import {isWakeRequest,handleDrainWake} from './lib/outbox-wake.js';
import { READINGS_PER_TICK, runReelInsightsSchedule } from './lib/instagram-insights-schedule.js';
import { handleReelLab, runReelPublishing } from './lib/reel-lab.js';
import {providerAccountFingerprint} from './lib/provider-account.js';
import {isInstagramMediaUrl} from './lib/communication-media.js';

const PRODUCTION_SUPABASE_ORIGIN = 'https://vfjexhfdbrjmuxfdvbdx.supabase.co';
const INSTAGRAM_PUBLIC_HOST = 'instagram.vishartattoo.com';
const REDIRECT_URI = 'https://instagram.vishartattoo.com/oauth/instagram/callback';
const CRM_ORIGIN = 'https://crm.vishartattoo.com';
const CRM_INTERNAL_ORIGIN = 'https://app.vishartattoo.com';
const STATE_PREFIX = 'instagram:state:';
const STATE_TTL_SECONDS = 600;
const MAX_BODY_BYTES = 4 * 1024;
export const INTERNAL_MAINTENANCE_HOST = 'instagram.internal';
export const INTERNAL_MAINTENANCE_PATH = '/internal/instagram/maintain';
// Meta is asked again at most this often per account once it has confirmed the
// subscription. An account with an error is retried sooner, but not every tick:
// a lasting refusal (app mode, access level) must not become 288 calls a day.
const SUBSCRIPTION_RECHECK_MS = 12 * 60 * 60 * 1000;
const SUBSCRIPTION_RETRY_MS = 30 * 60 * 1000;
const MAX_MAINTENANCE_TARGETS = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INTEGRATION_KEY = /^[a-z][a-z0-9_-]{2,79}$/;
const INSTAGRAM_USER_ID = /^[0-9]{5,40}$/;

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
});
const HTML_HEADERS = Object.freeze({
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow, noarchive',
});

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function html(status, title, message, internal = false) {
  const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>${escape(title)}</title>`
    + `<style>body{font-family:system-ui,sans-serif;max-width:680px;margin:48px auto;padding:0 20px;line-height:1.55}`
    + `h1{font-size:1.6rem}a{color:inherit}</style></head><body>`
    + `<h1>${escape(title)}</h1><p>${escape(message)}</p>`
    + `<p><a href="${internal === true ? CRM_INTERNAL_ORIGIN : CRM_ORIGIN}/#/integrations/instagram">Return to Vishar CRM</a></p>`
    + `</body></html>`;
  return new Response(body, { status, headers: HTML_HEADERS });
}

/**
 * The Worker refuses to do anything until its whole production configuration
 * is present and correct. A partially configured connector is a connector that
 * fails in the middle of an OAuth exchange.
 */
export function configured(env) {
  return Boolean(
    env?.VISHAR_ENVIRONMENT === 'production'
    && env?.SUPABASE_URL === PRODUCTION_SUPABASE_ORIGIN
    && typeof env?.INSTAGRAM_APP_ID === 'string'
    && /^[0-9]{5,40}$/.test(env.INSTAGRAM_APP_ID)
    && typeof env?.INSTAGRAM_APP_SECRET === 'string' && env.INSTAGRAM_APP_SECRET.length >= 16
    && typeof env?.INSTAGRAM_TOKEN_ENCRYPTION_KEY === 'string'
    && env.INSTAGRAM_TOKEN_ENCRYPTION_KEY.length >= 43
    && typeof env?.INSTAGRAM_WEBHOOK_VERIFY_TOKEN === 'string'
    && env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN.length >= 16
    && isSupabaseSecretKey(env?.SUPABASE_SECRET_KEY)
    && isSupabasePublishableKey(env?.SUPABASE_PUBLISHABLE_KEY)
    && env?.INSTAGRAM_OAUTH_STATE
    && env?.INSTAGRAM_OAUTH_TOKENS,
  );
}

function bearer(request) {
  const match = /^Bearer ([A-Za-z0-9._~-]{16,8192})$/.exec(request.headers.get('authorization') || '');
  return match?.[1] || null;
}

function randomB64url(bytes = 32) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = '';
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function stateKey(state) {
  if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(state)) {
    throw new Error('instagram_oauth_state_invalid');
  }
  return `${STATE_PREFIX}${state}`;
}

async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (!type.startsWith('application/json')) throw new Error('unsupported_media_type');
  const declared = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('body_too_large');
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error('body_too_large');
  const parsed = JSON.parse(text || '{}');
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('invalid_json');
  return parsed;
}

function firstRow(value) {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Proves the caller may manage this artist's integrations without trusting a
 * profile id from the browser.
 *
 * First Supabase Auth verifies the CRM bearer and returns the authoritative
 * user/profile id. Only then does the backend-only RPC evaluate that profile's
 * active role and artist membership. The selector still comes back from the
 * database, derived from the artist slug.
 */
async function authorizeConnection(db, token, artistId) {
  const actor = await db.verifyUser(token);
  const row = firstRow(await db.rpc('service_authorize_instagram_connection', {
    p_profile_id: actor.id,
    p_artist_id: artistId,
  }));
  if (
    !row
    || row.artist_id !== artistId
    || typeof row.integration_key !== 'string'
    || !INTEGRATION_KEY.test(row.integration_key)
  ) {
    const error = new Error('instagram_connection_scope_invalid');
    error.code = 'instagram_authorization_unavailable';
    throw error;
  }
  return { ...row, operator_profile_id: actor.id };
}

function authorizationFailure(error) {
  if (error?.code === 'instagram_session_invalid') {
    return json(401, { error: 'session_required' });
  }
  if (error?.code === 'instagram_permission_denied' || error?.pgcode === '42501') {
    return json(403, { error: 'not_permitted' });
  }

  // These codes are deliberately narrow, stable operational categories. They
  // reveal neither a CRM session nor a database response, but let the CRM and
  // Worker logs distinguish Auth verification from the backend-only scope RPC.
  const code = typeof error?.code === 'string' ? error.code : 'unknown';
  const pgcode = typeof error?.pgcode === 'string' ? error.pgcode : null;
  const status = Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599
    ? error.status
    : null;
  console.warn(JSON.stringify({
    event: 'instagram_connection_authorization_failed',
    code,
    pgcode,
    status,
  }));
  if (
    code === 'instagram_supabase_url_invalid'
    || code === 'instagram_supabase_secret_unavailable'
    || code === 'instagram_supabase_publishable_unavailable'
  ) {
    return json(503, { error: 'session_verification_unavailable' });
  }
  if (code === 'instagram_session_verification_request_failed') {
    return json(503, { error: 'session_verification_request_failed' });
  }
  if (code === 'instagram_session_verification_upstream_failed') {
    return json(503, { error: 'session_verification_upstream_failed' });
  }
  if (code === 'instagram_session_verification_response_invalid') {
    return json(503, { error: 'session_verification_response_invalid' });
  }
  if (code === 'instagram_rpc_unavailable' || code === 'instagram_rpc_failed') {
    return json(503, { error: 'authorization_backend_unavailable' });
  }
  return json(503, { error: 'authorization_unavailable' });
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

async function startConnection(request, url, env, db) {
  if (url.hostname !== INSTAGRAM_PUBLIC_HOST) return null;
  if (url.pathname.replace(/\/+$/, '') !== '/v1/connections/start') return null;
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  if (env?.INSTAGRAM_OAUTH_ENABLED !== 'true') return json(404, { error: 'not_found' });

  const token = bearer(request);
  if (!token) return json(401, { error: 'session_required' });

  let body;
  try {
    body = await readJsonBody(request);
  } catch {
    return json(400, { error: 'invalid_request' });
  }
  const artistId = typeof body.artist_id === 'string' && UUID.test(body.artist_id)
    ? body.artist_id
    : null;
  if (!artistId) return json(400, { error: 'invalid_artist_id' });

  let authorised;
  try {
    authorised = await authorizeConnection(db, token, artistId);
  } catch (error) {
    return authorizationFailure(error);
  }

  // An opt-in is separate from an ordinary login. Never silently downgrade an
  // explicit insights request, and only upgrade an existing current account.
  let insightsBinding = null;
  if (body.insights === true) {
    if (env?.INSTAGRAM_INSIGHTS_ENABLED !== 'true')
      return json(409, { error: 'instagram_insights_consent_unavailable' });
    try {
      const messaging = await loadToken(env, artistId);
      if (authorised.is_enabled !== true || messaging.integration_key !== authorised.integration_key
          || messaging.instagram_user_id !== authorised.instagram_user_id || messaging.expires_at <= Date.now())
        return json(409, { error: 'instagram_insights_consent_unavailable' });
      insightsBinding = {
        profile_id: authorised.operator_profile_id,
        account_id: messaging.instagram_user_id,
        anchor: await messagingAnchor(messaging),
      };
    } catch {
      return json(409, { error: 'instagram_insights_consent_unavailable' });
    }
  }

  const state = randomB64url(32);
  // The state is the whole CSRF and binding story for Instagram Business
  // Login, which does not document PKCE. It is single use, short lived, and
  // carries the artist and the operator who started the flow so the callback
  // cannot be replayed into a different artist's connection.
  await env.INSTAGRAM_OAUTH_STATE.put(stateKey(state), JSON.stringify({
    v: 1,
    artist_id: authorised.artist_id,
    artist_slug: authorised.artist_slug,
    integration_key: authorised.integration_key,
    created_at: Date.now(),
    ...(insightsBinding ? { insights_binding: insightsBinding } : {}),
  }), { expirationTtl: STATE_TTL_SECONDS });

  // An ordinary connection never asks for insights, so messaging does not
  // depend on that permission existing on the Meta app.
  const scopes = insightsBinding
    ? [...INSTAGRAM_SCOPES, INSTAGRAM_INSIGHTS_SCOPE]
    : INSTAGRAM_SCOPES;
  return json(200, {
    authorize_url: authorizationUrl({
      clientId: env.INSTAGRAM_APP_ID,
      redirectUri: REDIRECT_URI,
      state,
      scopes,
    }),
    scopes,
    expires_in: STATE_TTL_SECONDS,
  });
}

/**
 * Optional hard pin for an artist's Instagram account.
 *
 * Before the first connection the account id is unknown, so it cannot be a
 * required variable. Once the owner knows it, setting
 * `INSTAGRAM_ACCOUNT_<SLUG>` makes any other account fail the callback, which
 * is the strongest available guard against connecting the wrong profile.
 */
function pinnedAccountFor(env, slug) {
  const raw = env?.[`INSTAGRAM_ACCOUNT_${String(slug).toUpperCase().replace(/-/g, '_')}`];
  const value = typeof raw === 'string' ? raw.trim() : '';
  return INSTAGRAM_USER_ID.test(value) ? value : null;
}

async function oauthCallback(request, url, env, db, fetchImpl) {
  if (url.hostname !== INSTAGRAM_PUBLIC_HOST) return null;
  if (url.pathname.replace(/\/+$/, '') !== '/oauth/instagram/callback') return null;
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }
  if (env?.INSTAGRAM_OAUTH_ENABLED !== 'true') {
    return html(404, 'Instagram connection unavailable', 'The Instagram connector is disabled.');
  }

  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  if (url.searchParams.get('error')) {
    return html(400, 'Instagram connection cancelled',
      'Instagram did not grant access. Nothing was connected. You can start again from the CRM.');
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(state) || !code || code.length > 4096) {
    return html(400, 'Instagram connection failed',
      'The Instagram callback was invalid. Start the connection again from the CRM.');
  }

  // Single use: the state is consumed before the code is spent, so a replayed
  // callback cannot bind a second time.
  const key = stateKey(state);
  const raw = await env.INSTAGRAM_OAUTH_STATE.get(key);
  await env.INSTAGRAM_OAUTH_STATE.delete(key);
  if (!raw) {
    return html(400, 'Instagram connection failed',
      'The connection request expired or was already used. Start it again from the CRM.');
  }

  let pending;
  try {
    pending = JSON.parse(raw);
  } catch {
    pending = null;
  }
  if (
    !pending
    || pending.v !== 1
    || !UUID.test(pending.artist_id ?? '')
    || !INTEGRATION_KEY.test(pending.integration_key ?? '')
    || !Number.isFinite(pending.created_at)
    || Date.now() - pending.created_at > STATE_TTL_SECONDS * 1000
  ) {
    return html(400, 'Instagram connection failed', 'The artist binding was invalid.');
  }

  const insights = pending.insights_binding;
  async function currentInsightsBinding() {
    if (!insights || env?.INSTAGRAM_INSIGHTS_ENABLED !== 'true'
        || !UUID.test(insights.profile_id ?? '') || !INSTAGRAM_USER_ID.test(insights.account_id ?? '')
        || typeof insights.anchor !== 'string' || insights.anchor.length !== 43
        || !/^[A-Za-z0-9_-]+$/.test(insights.anchor)) return false;
    const current = firstRow(await db.rpc('service_authorize_instagram_connection', {
      p_profile_id: insights.profile_id, p_artist_id: pending.artist_id,
    }));
    if (current?.artist_id !== pending.artist_id || current.is_enabled !== true
        || current.integration_key !== pending.integration_key || current.instagram_user_id !== insights.account_id)
      return false;
    const messaging = await loadToken(env, pending.artist_id);
    return messaging.instagram_user_id === insights.account_id
      && messaging.integration_key === pending.integration_key && messaging.expires_at > Date.now()
      && await messagingAnchor(messaging) === insights.anchor;
  }

  try {
    if (insights !== undefined && !(await currentInsightsBinding()))
      return html(409, 'Reels insights consent unavailable', 'The original CRM connection has changed. Open CRM to review the account.');
    const exchanged = await exchangeAuthorizationCode({
      clientId: env.INSTAGRAM_APP_ID,
      clientSecret: env.INSTAGRAM_APP_SECRET,
      redirectUri: REDIRECT_URI,
      code,
      fetchImpl,
    });

    if (!exchanged.permissions.includes('instagram_business_manage_messages')) {
      return html(403, 'Instagram permission missing',
        'Instagram did not grant permission to manage messages, so no connection was enabled. '
        + 'Start again and allow message access.');
    }

    if (insights && (exchanged.permissions.length !== INSTAGRAM_SCOPES.length + 1
        || ![...INSTAGRAM_SCOPES, INSTAGRAM_INSIGHTS_SCOPE].every(scope => exchanged.permissions.includes(scope)))) {
      return html(403, 'Reels insights permission missing', 'Instagram did not grant all requested permissions. The existing CRM connection was not changed.');
    }

    const longLived = await exchangeLongLivedToken({
      clientSecret: env.INSTAGRAM_APP_SECRET,
      accessToken: exchanged.accessToken,
      fetchImpl,
    });

    // The code exchange returns an Instagram App-scoped User ID. It is a
    // different namespace from the professional account ID returned by `/me`,
    // so comparing the two rejects valid Business Login grants. Re-read the
    // account with the issued token and use that token-bound professional ID
    // as the canonical database, KV and webhook-routing identity.
    const account = await getConnectedAccount(longLived.accessToken, fetchImpl);

    const pinned = pinnedAccountFor(env, pending.artist_slug);
    if (pinned && pinned !== account.instagramUserId) {
      return html(403, 'Wrong Instagram account',
        'This connector is pinned to a different Instagram professional account for this artist. '
        + 'Sign in with the expected account.');
    }

    const expiresAt = Date.now() + longLived.expiresIn * 1000;
    if (insights) {
      if (account.instagramUserId !== insights.account_id || !(await currentInsightsBinding()))
        return html(403, 'Wrong Instagram account or changed connection', 'Use the unchanged Instagram account already connected to this artist.');
      // The insights token is separate and never changes the messaging
      // integration, credential, webhook subscription or refresh behavior.
      await storeInsightsToken(env, {
        artist_id: pending.artist_id, integration_key: pending.integration_key,
        instagram_user_id: account.instagramUserId, access_token: longLived.accessToken,
        expires_at: expiresAt,
      }, insights.anchor);
      return html(200, 'Reels insights permission received', 'Read-only statistics permission was received. No messaging connection was changed.', true);
    }
    await storeToken(env, {
      artist_id: pending.artist_id,
      integration_key: pending.integration_key,
      instagram_user_id: account.instagramUserId,
      access_token: longLived.accessToken,
      expires_at: expiresAt,
      connection_anchor: randomB64url(32),
    });

    try {
      await db.rpc('service_set_instagram_integration', {
        p_artist_id: pending.artist_id,
        p_integration_key: pending.integration_key,
        p_instagram_user_id: account.instagramUserId,
        p_username: account.username,
        p_scopes: exchanged.permissions,
      });
    } catch (error) {
      // The database refused the binding, so the token must not survive it.
      await deleteToken(env, pending.artist_id);
      throw error;
    }

    // Without this Meta delivers no webhook for the account, however the app
    // is configured. A failure does not undo the connection: the maintenance
    // pass retries it and the recorded error code says why it is pending.
    await ensureWebhookSubscription(env, db, {
      artist_id: pending.artist_id,
      integration_key: pending.integration_key,
      instagram_user_id: account.instagramUserId,
    }, fetchImpl);

    return html(200, 'Instagram connected',
      `The Instagram professional account @${account.username} is now connected to this artist. `
      + 'Messages will appear in the CRM inbox.');
  } catch (error) {
    const code = safeFailureCode(error);
    console.warn(JSON.stringify({
      event: 'instagram_oauth_callback_failed',
      code,
    }));
    return html(400, 'Instagram connection failed',
      'The Instagram exchange or account verification failed. No connection was enabled. '
      + `Error reference: ${code}.`);
  }
}

async function connectionStatus(request, url, env, db) {
  if (url.hostname !== INSTAGRAM_PUBLIC_HOST) return null;
  if (url.pathname.replace(/\/+$/, '') !== '/v1/connections/status') return null;
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }

  const token = bearer(request);
  if (!token) return json(401, { error: 'session_required' });
  const artistId = url.searchParams.get('artist_id') || '';
  if (!UUID.test(artistId)) return json(400, { error: 'invalid_artist_id' });

  let authorised;
  try {
    authorised = await authorizeConnection(db, token, artistId);
  } catch (error) {
    return authorizationFailure(error);
  }

  // Token lifetime lives only in the connector's own store, so the CRM cannot
  // learn it any other way. The token itself never crosses this boundary.
  let expiresAt = null;
  let hasToken = false;
  let insightsAvailable = false;
  let insightsGranted = false;
  try {
    const stored = await loadToken(env, artistId);
    hasToken = stored.instagram_user_id === authorised.instagram_user_id;
    expiresAt = new Date(stored.expires_at).toISOString();
    insightsAvailable = env?.INSTAGRAM_INSIGHTS_ENABLED === 'true' && authorised.is_enabled === true
      && hasToken && stored.integration_key === authorised.integration_key && stored.expires_at > Date.now();
    if (insightsAvailable) {
      try { await loadInsightsToken(env, stored); insightsGranted = true; } catch { /* no valid consent */ }
    }
  } catch {
    hasToken = false;
  }

  return json(200, {
    artist_id: artistId,
    integration_key: authorised.integration_key,
    is_enabled: Boolean(authorised.is_enabled),
    username: null,
    connected: Boolean(authorised.is_enabled) && hasToken,
    token_expires_at: expiresAt,
    needs_reconnect: Boolean(authorised.is_enabled) && !hasToken,
    insights_opt_in_available: insightsAvailable,
    insights_granted: insightsGranted,
    ...(insightsGranted && env?.INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED === 'true'
      ? { manual_observation_available: true } : {}),
  });
}

const INSIGHTS_FAILURE_STATUS = Object.freeze({
  instagram_reel_not_found: 404,
  instagram_reel_unverified: 422,
  instagram_insights_permission_missing: 409,
  instagram_reconnect_required: 409,
  instagram_rate_limited: 429,
});

/**
 * Reads one Reel with the vault token of a database-resolved binding. The
 * token is only read: insights never refresh, disable or delete a connection,
 * so they cannot affect messaging.
 */
async function loadBoundInsightsConsent(env, binding) {
  let stored = null;
  try {
    stored = await loadToken(env, binding.artist_id);
  } catch {
    stored = null;
  }
  if (
    !stored
    || stored.integration_key !== binding.integration_key
    || stored.instagram_user_id !== binding.instagram_user_id
    || stored.expires_at <= Date.now()
  ) {
    throw new InstagramError('instagram_reconnect_required');
  }
  let consent;
  try { consent = await loadInsightsToken(env, stored); } catch { throw new InstagramError('instagram_reconnect_required'); }
  return consent;
}

async function readBoundReel(env, binding, mediaId, fetchImpl) {
  const consent = await loadBoundInsightsConsent(env, binding);
  return getReelInsights({
    mediaId,
    accountId: binding.instagram_user_id,
    accessToken: consent.access_token,
  }, fetchImpl);
}

/**
 * Insights of one published Reel, for the artist the CRM session may manage.
 *
 * Same authorization as the other operator routes. The account comes from the
 * database, the token from this Worker's vault, and both must agree.
 */
async function reelInsights(request, url, env, db, fetchImpl) {
  if (url.hostname !== INSTAGRAM_PUBLIC_HOST) return null;
  if (url.pathname.replace(/\/+$/, '') !== '/v1/insights/reel') return null;
  if (env?.INSTAGRAM_INSIGHTS_ENABLED !== 'true') return json(404, { error: 'not_found' });
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }

  const session = bearer(request);
  if (!session) return json(401, { error: 'session_required' });
  const artistId = url.searchParams.get('artist_id') || '';
  if (!UUID.test(artistId)) return json(400, { error: 'invalid_artist_id' });
  const mediaId = url.searchParams.get('media_id') || '';
  if (!INSTAGRAM_USER_ID.test(mediaId)) return json(400, { error: 'invalid_media_id' });

  let authorised;
  try {
    authorised = await authorizeConnection(db, session, artistId);
  } catch (error) {
    return authorizationFailure(error);
  }

  if (authorised.is_enabled !== true) return json(409, { error: 'instagram_reconnect_required' });

  try {
    return json(200, await readBoundReel(env, authorised, mediaId, fetchImpl));
  } catch (error) {
    const code = safeFailureCode(error);
    const metadataRefusal = code === 'instagram_reel_not_found' && error instanceof InstagramError
      && ['media_id_missing_or_mismatch', 'owner_missing', 'owner_mismatch', 'media_type_mismatch', 'timestamp_invalid'].includes(error.metadataRefusal)
      ? error.metadataRefusal : null;
    console.warn(JSON.stringify({ event: 'instagram_reel_insights_failed', code, ...(metadataRefusal === null ? {} : { metadata_refusal: metadataRefusal }) }));
    return json(INSIGHTS_FAILURE_STATUS[code] ?? 502, { error: code });
  }
}

async function disconnect(request, url, env, db) {
  if (url.hostname !== INSTAGRAM_PUBLIC_HOST) return null;
  if (url.pathname.replace(/\/+$/, '') !== '/v1/connections/disconnect') return null;
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }

  const token = bearer(request);
  if (!token) return json(401, { error: 'session_required' });

  let body;
  try {
    body = await readJsonBody(request);
  } catch {
    return json(400, { error: 'invalid_request' });
  }
  const artistId = typeof body.artist_id === 'string' && UUID.test(body.artist_id)
    ? body.artist_id
    : null;
  if (!artistId) return json(400, { error: 'invalid_artist_id' });

  let authorised;
  try {
    authorised = await authorizeConnection(db, token, artistId);
  } catch (error) {
    return authorizationFailure(error);
  }

  await db.rpc('service_disable_instagram_integration', {
    p_artist_id: artistId,
    p_integration_key: authorised.integration_key,
    p_error_code: 'operator_disconnect',
  });
  // The database row is disabled first so that nothing can route to the
  // account while the token still exists.
  await deleteToken(env, artistId);

  return json(200, { artist_id: artistId, connected: false });
}

// ---------------------------------------------------------------------------
// Scheduled work
// ---------------------------------------------------------------------------

/**
 * Returns a usable access token for an artist, renewing it when it is close to
 * expiry. Meta refuses a refresh for a token younger than 24 hours or already
 * expired, so renewal happens a week ahead rather than at the boundary.
 */
export async function usableToken(env, db, artistId, fetchImpl = fetch) {
  const stored = await loadToken(env, artistId);
  const remaining = stored.expires_at - Date.now();
  if (remaining > REFRESH_WHEN_REMAINING_SECONDS * 1000) return stored;

  try {
    const renewed = await refreshLongLivedToken({
      accessToken: stored.access_token,
      fetchImpl,
    });
    const next = {
      ...stored,
      connection_anchor: await messagingAnchor(stored),
      access_token: renewed.accessToken,
      expires_at: Date.now() + renewed.expiresIn * 1000,
    };
    await storeToken(env, next);
    return next;
  } catch (error) {
    if (error?.code === 'instagram_token_revoked') {
      // A revoked token cannot be recovered by retrying. Disabling the route
      // stops the CRM offering a reply that could never be delivered.
      await db.rpc('service_disable_instagram_integration', {
        p_artist_id: artistId,
        p_integration_key: stored.integration_key,
        p_error_code: 'instagram_token_revoked',
      });
      await deleteToken(env, artistId);
    }
    throw error;
  }
}

/**
 * Delivers one queued message.
 *
 * Everything authoritative comes from the route the database resolved. The
 * account the message is sent from must be the account the token was issued
 * for, or the CRM would be replying from a different profile than the
 * conversation belongs to.
 */
function instagramDeliver(env, db, fetchImpl) {
  return async (route, message) => {
    if (route?.provider !== 'instagram_login') {
      return { delivered: false, errorCode: 'instagram_provider_unsupported' };
    }
    const routeAccount = typeof route?.configuration?.instagram_user_id === 'string'
      ? route.configuration.instagram_user_id
      : '';
    if (!INSTAGRAM_USER_ID.test(routeAccount)) {
      return { delivered: false, errorCode: 'instagram_account_invalid' };
    }

    let token;
    try {
      token = await usableToken(env, db, route.artist_id, fetchImpl);
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'instagram_token_missing';
      return { delivered: false, errorCode: code };
    }
    if (token.instagram_user_id !== routeAccount) {
      return { delivered: false, errorCode: 'instagram_token_binding_mismatch' };
    }

    const card = message.extras?.bookingCard ?? null;
    const guard = message.extras?.bookingCardGuard;
    // Preparing text and recording an intent does not authorize a later POST.
    // Check the same leased card again after token retrieval/refresh. No
    // provider call has occurred on this path, so a denial is definitive.
    if (guard) {
      let rows;
      try {
        rows = await db.rpc('service_resolve_instagram_booking_card_payload', {
          p_outbox_id: guard.outboxId, p_worker_id: guard.workerId,
        });
      } catch {
        return { delivered: false, errorCode: 'instagram_booking_card_resolution_invalid' };
      }
      const list = Array.isArray(rows) ? rows : rows == null ? [] : [rows];
      const current = list.length === 1 ? list[0] : null;
      if (!current || current.is_booking_card !== true
          || current.booking_card_id !== guard.cardId
          || current.communication_message_id !== guard.messageId
          || current.artist_id !== route.artist_id
          || current.message_text !== card?.text
          || current.confirm_payload !== guard.confirmPayload
          || current.reschedule_payload !== guard.reschedulePayload) {
        return { delivered: false, errorCode: 'instagram_booking_card_resolution_invalid' };
      }
      if (current.delivery_allowed !== true) {
        return { delivered: false, errorCode: 'instagram_booking_card_obsolete' };
      }
    }
    return sendInstagramMessage({
      accessToken: token.access_token,
      instagramUserId: routeAccount,
      recipientId: message.recipientId,
      // A booking card sends its rendered text and quick replies; the short
      // CRM timeline body is never what the client receives.
      body: card ? card.text : message.body,
      quickReplies: card ? card.quickReplies : null,
      fetchImpl,
    });
  };
}

function safeCode(error, fallback) {
  const code = error?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(code) ? code : fallback;
}

/**
 * Enables webhook delivery for one connected account and records what Meta
 * reports. Uses the stored token, renewing it first when it is inside the
 * refresh window, so the same pass also keeps an idle connection alive.
 */
export async function ensureWebhookSubscription(env, db, target, fetchImpl = fetch) {
  let fields = [];
  let errorCode = null;
  try {
    const token = await usableToken(env, db, target.artist_id, fetchImpl);
    if (token.instagram_user_id !== target.instagram_user_id) {
      throw Object.assign(new Error('token account mismatch'), {
        code: 'instagram_token_account_mismatch',
      });
    }
    const result = await enableWebhookSubscription(token.access_token, fetchImpl);
    fields = result.fields;
    if (result.missing.length > 0) errorCode = 'instagram_subscription_incomplete';
  } catch (error) {
    errorCode = safeCode(error, 'instagram_subscription_failed');
  }

  try {
    await db.rpc('service_record_instagram_webhook_subscription', {
      p_artist_id: target.artist_id,
      p_integration_key: target.integration_key,
      p_subscribed_fields: fields,
      p_error_code: errorCode,
    });
  } catch (error) {
    // The Meta-side state is what matters; a lost record only means the next
    // pass asks Meta again.
    console.error('instagram subscription record failed', JSON.stringify({
      code: safeCode(error, 'instagram_subscription_record_failed'),
    }));
  }
  return { fields, errorCode };
}

function subscriptionDue(target, now) {
  const checked = Date.parse(target.webhook_subscription_checked_at ?? '');
  if (!Number.isFinite(checked)) return true;
  const interval = target.webhook_subscription_error ? SUBSCRIPTION_RETRY_MS : SUBSCRIPTION_RECHECK_MS;
  return now - checked >= interval;
}

export async function runInstagramMaintenance(env, fetchImpl = fetch, now = Date.now()) {
  const db = createInstagramSupabase(env, fetchImpl);
  const listed = await db.rpc('service_list_instagram_maintenance_targets', {});
  const targets = (Array.isArray(listed) ? listed : [])
    .filter((row) => UUID.test(row?.artist_id ?? '')
      && INTEGRATION_KEY.test(row?.integration_key ?? '')
      && INSTAGRAM_USER_ID.test(row?.instagram_user_id ?? ''))
    .slice(0, MAX_MAINTENANCE_TARGETS);

  const summary = { ok: true, targets: targets.length, checked: 0, subscribed: 0, failed: 0 };
  for (const target of targets) {
    if (!subscriptionDue(target, now)) continue;
    summary.checked += 1;
    const result = await ensureWebhookSubscription(env, db, target, fetchImpl);
    if (result.errorCode) summary.failed += 1;
    else summary.subscribed += 1;
  }
  return summary;
}

const REEL_RECEIPT_FIELDS = new Set([
  'artist_id', 'media_id', 'published_at', 'placement', 'variant_id', 'render_sha256', 'graduated_at',
]);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ZONED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const zonedTime = (value) => typeof value === 'string' && ZONED_TIME.test(value) && !Number.isNaN(Date.parse(value));

function validReceipt(body) {
  return Object.keys(body).every((key) => REEL_RECEIPT_FIELDS.has(key))
    && typeof body.media_id === 'string' && INSTAGRAM_USER_ID.test(body.media_id)
    && zonedTime(body.published_at)
    && ['trial', 'regular'].includes(body.placement)
    && typeof body.variant_id === 'string' && SHA256_HEX.test(body.variant_id)
    && typeof body.render_sha256 === 'string' && SHA256_HEX.test(body.render_sha256)
    && (body.graduated_at === undefined || (body.placement === 'trial' && zonedTime(body.graduated_at)));
}

function reelStoreFailure(error) {
  const pgcode = typeof error?.pgcode === 'string' ? error.pgcode : '';
  if (pgcode === '23505') return json(409, { error: 'reel_receipt_conflict' });
  if (pgcode === '23503') return json(409, { error: 'instagram_reconnect_required' });
  if (pgcode.startsWith('22') || pgcode === '23514') return json(400, { error: 'invalid_reel_receipt' });
  console.warn(JSON.stringify({ event: 'instagram_reel_store_failed', code: safeFailureCode(error) }));
  return json(503, { error: 'reel_insights_unavailable' });
}

/**
 * Receipts of Reels a person already published, and the readings stored for them.
 *
 * Same authorization as the other operator routes. It never contacts Meta or
 * opens the token vault, and a receipt has no field for a caption or client.
 * It shares the schedule's flags, because it has nothing to serve without it,
 * with the connector's exact service-only RPC admission.
 */
async function reelReceipts(request, url, env, db) {
  if (url.hostname !== INSTAGRAM_PUBLIC_HOST) return null;
  if (url.pathname.replace(/\/+$/, '') !== '/v1/insights/reels') return null;
  if (env?.INSTAGRAM_INSIGHTS_ENABLED !== 'true' || env?.INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED !== 'true') {
    return json(404, { error: 'not_found' });
  }
  const { method } = request;
  if (!['GET', 'POST', 'DELETE'].includes(method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST, DELETE' } });
  }

  const session = bearer(request);
  if (!session) return json(401, { error: 'session_required' });
  let input;
  try {
    input = method === 'POST' ? await readJsonBody(request) : Object.fromEntries(url.searchParams);
  } catch {
    return json(400, { error: 'invalid_request' });
  }
  const artistId = typeof input.artist_id === 'string' ? input.artist_id : '';
  if (!UUID.test(artistId)) return json(400, { error: 'invalid_artist_id' });
  if (method === 'POST' && !validReceipt(input)) return json(400, { error: 'invalid_reel_receipt' });
  if (method === 'DELETE' && !INSTAGRAM_USER_ID.test(input.media_id || '')) return json(400, { error: 'invalid_media_id' });

  let authorised;
  try {
    authorised = await authorizeConnection(db, session, artistId);
  } catch (error) {
    return authorizationFailure(error);
  }
  // Deleting own records stays possible after a disconnect.
  if (method !== 'DELETE' && authorised.is_enabled !== true) {
    return json(409, { error: 'instagram_reconnect_required' });
  }

  const reel = { p_artist_id: artistId, p_media_id: input.media_id };
  try {
    if (method === 'GET') {
      return json(200, { readings: await db.rpc('service_list_reel_insights', { p_artist_id: artistId }) });
    }
    if (method === 'DELETE') {
      return json(200, { deleted: await db.rpc('service_delete_reel_post', reel) === true });
    }
    const added = await db.rpc('service_register_reel_post', {
      ...reel,
      p_published_at: input.published_at,
      p_placement: input.placement,
      p_variant_id: input.variant_id,
      p_render_sha256: input.render_sha256,
    });
    // Both steps are idempotent, so a caller repeats the same request on failure.
    if (input.graduated_at !== undefined) {
      await db.rpc('service_record_reel_graduation', { ...reel, p_graduated_at: input.graduated_at });
    }
    return json(200, { added: added === true });
  } catch (error) {
    return reelStoreFailure(error);
  }
}

/** Explicit manual-owned Reel observation. No experiment receipt is invented. */
async function manualReelObservations(request, url, env, db, fetchImpl = fetch) {
  if (url.hostname !== INSTAGRAM_PUBLIC_HOST || url.pathname.replace(/\/+$/, '') !== '/v1/insights/reels/manual') return null;
  if (env?.INSTAGRAM_INSIGHTS_ENABLED !== 'true' || env?.INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED !== 'true') {
    return json(404, { error: 'not_found' });
  }
  const { method } = request;
  if (!['GET', 'POST', 'DELETE'].includes(method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST, DELETE' } });
  }
  const session = bearer(request);
  if (!session) return json(401, { error: 'session_required' });
  let input;
  try {
    if (method === 'POST') {
      if (url.search) return json(400, { error: 'invalid_reel_receipt' });
      input = await readJsonBody(request);
    } else {
      const entries = [...url.searchParams];
      input = Object.fromEntries(entries);
      if (Object.keys(input).length !== entries.length) return json(400, { error: 'invalid_reel_receipt' });
    }
  } catch { return json(400, { error: 'invalid_reel_receipt' }); }
  const fields = method === 'GET' ? ['artist_id'] : ['artist_id', 'media_id'];
  if (Object.keys(input).length !== fields.length || !fields.every(k => Object.hasOwn(input, k))
      || typeof input.artist_id !== 'string' || !UUID.test(input.artist_id)
      || (method !== 'GET' && (typeof input.media_id !== 'string' || !INSTAGRAM_USER_ID.test(input.media_id)
          || /[^0-9]/.test(input.media_id)))) {
    return json(400, { error: 'invalid_reel_receipt' });
  }
  let authorised;
  try { authorised = await authorizeConnection(db, session, input.artist_id); }
  catch (error) { return authorizationFailure(error); }
  if (method !== 'DELETE' && authorised.is_enabled !== true) {
    return json(409, { error: 'instagram_reconnect_required' });
  }
  const scope = { p_profile_id: authorised.operator_profile_id, p_artist_id: input.artist_id };
  try {
    if (method === 'GET') {
      return json(200, { readings: await db.rpc('service_list_manual_reel_observations', scope) });
    }
    if (method === 'DELETE') {
      return json(200, { deleted: await db.rpc('service_delete_manual_reel_observation', {...scope, p_media_id: input.media_id}) === true });
    }
    // One read group only, same current separate insights grant. The server's
    // exact owner proof and publication timestamp, not a browser claim, become
    // the manual observation receipt. No metrics from this read are stored.
    let first, bundle;
    try {
      first = await loadBoundInsightsConsent(env, authorised);
      const bounded = (target, init) => fetchImpl(target, { ...init, signal: AbortSignal.timeout(10_000) });
      bundle = await getReelInsights({ mediaId: input.media_id, accountId: authorised.instagram_user_id,
        accessToken: first.access_token }, bounded);
    } catch (error) {
      const code = safeFailureCode(error);
      return json(INSIGHTS_FAILURE_STATUS[code] ?? 502, { error: code });
    }
    let current;
    try { current = await authorizeConnection(db, session, input.artist_id); }
    catch (error) { return authorizationFailure(error); }
    if (current.is_enabled !== true || current.operator_profile_id !== authorised.operator_profile_id
        || current.instagram_user_id !== authorised.instagram_user_id || current.integration_key !== authorised.integration_key) {
      return json(409, { error: 'instagram_reconnect_required' });
    }
    let second;
    try { second = await loadBoundInsightsConsent(env, current); }
    catch { return json(409, { error: 'instagram_reconnect_required' }); }
    if (second.connection_anchor !== first.connection_anchor || second.access_token !== first.access_token) {
      return json(409, { error: 'instagram_reconnect_required' });
    }
    const added = await db.rpc('service_register_manual_reel_observation', {
      ...scope, p_media_id: input.media_id, p_published_at: new Date(bundle.media.timestamp).toISOString(),
      p_integration_key: current.integration_key, p_instagram_user_id: current.instagram_user_id,
    });
    return json(200, { added: added === true });
  } catch (error) { return reelStoreFailure(error); }
}

/**
 * Same-age Reel readings on the shared scheduler's maintenance call.
 *
 * Needs both flags. The service-only RPCs are mounted in the canonical migration;
 * no provider authorization or collection is enabled by this source change.
 */
async function runInsightsSchedule(env, db = null, fetchImpl = fetch) {
  if (env?.INSTAGRAM_INSIGHTS_ENABLED !== 'true' || env?.INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED !== 'true') return null;
  try {
    const store = db ?? createInstagramSupabase(env, fetchImpl);
    // A stalled provider read must not hold up the scheduler tick.
    const bounded = (target, init) => fetchImpl(target, { ...init, signal: AbortSignal.timeout(10_000) });
    const summary = await runReelInsightsSchedule({
      claim: () => store.rpc('service_claim_reel_insights', { p_limit: READINGS_PER_TICK }),
      // The slot carries the binding fixed when the Reel was registered; the
      // vault token must still belong to that same account.
      read: (slot) => readBoundReel(env, slot, slot.media_id, bounded),
      record: (slot, bundle) => store.rpc('service_record_reel_insights', {
        p_claim_token: slot.claim_token,
        p_graph_version: INSTAGRAM_GRAPH_VERSION,
        p_bundle: bundle,
      }),
    });
    if (summary.claimed > 0) console.log('instagram reel insights schedule', JSON.stringify(summary));
    return summary;
  } catch (error) {
    console.warn('instagram reel insights schedule failed', JSON.stringify({ code: safeFailureCode(error) }));
    return null;
  }
}

const REEL_LAB_DEPS = Object.freeze({
  json, html, bearer, readJsonBody, authorizeConnection, authorizationFailure, readBoundReel,
  randomState: () => randomB64url(32),
});

async function internalMaintenance(request, url, env) {
  if (url.hostname !== INTERNAL_MAINTENANCE_HOST || url.pathname !== INTERNAL_MAINTENANCE_PATH) {
    return null;
  }
  if (request.method !== 'POST') return json(405, { ok: false, errorCode: 'method_not_allowed' });
  let summary;
  try {
    summary = await runInstagramMaintenance(env);
  } catch (error) {
    summary = { ok: false, errorCode: safeCode(error, 'instagram_maintenance_failed') };
  }
  // The Instagram Worker has no cron of its own (the account's cron triggers
  // are exhausted); the shared production cron calls this endpoint every tick,
  // so the outbound drain and participant enrichment ride the same call when
  // they are switched on. Their failures never hide the maintenance result.
  await runScheduled(env);
  // Last, and never throws: messaging work above is already finished.
  await runInsightsSchedule(env);
  if (env?.INSTAGRAM_REELS_LAB_ENABLED === 'true') await runReelPublishing(env, createInstagramSupabase(env));
  return json(200, summary);
}

const BOOKING_ACTION_PAYLOAD = /^booking_action:[0-9a-f]{64}$/;

/**
 * Booking cards ride the ordinary Instagram outbox. Before a send intent is
 * recorded, the database says whether this job is a card, whether it is still
 * current, and what it must say; an obsolete card is closed, never sent.
 */
function instagramPrepare(db) {
  return async (job, _route, workerId) => {
    // Lifecycle notices use the SAME durable outbox and Meta 24h preflight.
    // A session edit, opt-out or closed window makes the leased intent ineligible
    // before any provider request is started.
    // Code is released before its database migration. Only the exact
    // PostgREST "function not found" response is a safe compatibility case.
    // Once the migration is live, every other RPC error must fail closed.
    let lifecycleRows;
    try {
      lifecycleRows = await db.rpc('service_resolve_instagram_lifecycle_payload', {
        p_outbox_id: job.outbox_id,
        p_worker_id: workerId,
      });
    } catch (error) {
      if (error?.pgcode !== 'PGRST202') throw error;
      lifecycleRows = [{ is_lifecycle: false }];
    }
    const lifecycleList = Array.isArray(lifecycleRows) ? lifecycleRows : lifecycleRows == null ? [] : [lifecycleRows];
    if (lifecycleList.length !== 1) return { skipErrorCode: 'instagram_lifecycle_resolution_invalid' };
    const life = lifecycleList[0];
    if (life?.is_lifecycle === true) {
      if (life.delivery_allowed !== true) return { skipErrorCode: 'instagram_lifecycle_window_closed' };
      const replies = life.quick_replies;
      if (life.communication_message_id !== job.communication_message_id
        || life.artist_id !== job.artist_id
        || typeof life.message_text !== 'string' || !life.message_text.trim()
        || !Array.isArray(replies) || replies.length > 3
        || replies.some((r) => typeof r?.title !== 'string'
            || !BOOKING_ACTION_PAYLOAD.test(r?.payload ?? ''))) {
        return { skipErrorCode: 'instagram_lifecycle_payload_invalid' };
      }
      return { extras: { bookingCard: {
        text: life.message_text,
        quickReplies: replies.length ? replies : null,
      } } };
    }
    const rows = await db.rpc('service_resolve_instagram_booking_card_payload', {
      p_outbox_id: job.outbox_id,
      p_worker_id: workerId,
    });
    const list = Array.isArray(rows) ? rows : rows == null ? [] : [rows];
    if (list.length !== 1) return { skipErrorCode: 'instagram_booking_card_resolution_invalid' };
    const row = list[0];
    if (row?.is_booking_card !== true) return null;
    if (row.delivery_allowed !== true) return { skipErrorCode: 'instagram_booking_card_obsolete' };
    if (row.communication_message_id !== job.communication_message_id
        || row.artist_id !== job.artist_id
        || typeof row.message_text !== 'string' || !row.message_text.trim()
        || !BOOKING_ACTION_PAYLOAD.test(row.confirm_payload ?? '')
        || !BOOKING_ACTION_PAYLOAD.test(row.reschedule_payload ?? '')) {
      return { skipErrorCode: 'instagram_booking_card_payload_invalid' };
    }
    let cancelPayload = null;
    try {
      cancelPayload = await db.rpc('service_resolve_instagram_booking_card_cancel_payload', {
        p_outbox_id: job.outbox_id,
        p_worker_id: workerId,
      });
    } catch (error) {
      if (error?.pgcode !== 'PGRST202') throw error;
      // Existing cards were issued with two buttons. Missing new RPC is
      // permitted only during a worker-before-database protected rollout.
    }
    if (cancelPayload != null && !BOOKING_ACTION_PAYLOAD.test(cancelPayload)) {
      return { skipErrorCode: 'instagram_booking_card_payload_invalid' };
    }
    const quickReplies = [
      { title: row.message_text.includes('Confirm video call:') ? 'Confirm video call' : row.message_text.includes('Confirm all sessions:') ? 'Confirm all dates' : "I'll be there", payload: row.confirm_payload },
      { title: 'Need another time', payload: row.reschedule_payload },
    ];
    if (cancelPayload) quickReplies.push({ title: 'Cancel booking', payload: cancelPayload });
    return {
      extras: {
        bookingCard: { text: row.message_text, quickReplies },
        bookingCardGuard: {
          outboxId: job.outbox_id, workerId, cardId: row.booking_card_id,
          messageId: job.communication_message_id,
          confirmPayload: row.confirm_payload, reschedulePayload: row.reschedule_payload,
        },
      },
    };
  };
}

export async function runInstagramDrain(env, fetchImpl = fetch) {
  const db = createInstagramSupabase(env, fetchImpl);
  return drainCommunicationOutbox({
    supabase: db,
    channel: 'instagram',
    deliver: instagramDeliver(env, db, fetchImpl),
    prepare: instagramPrepare(db),
    workerId: randomWorkerId('instagram-worker'),
  });
}

/**
 * Fills in participant handles learned outside the webhook path.
 *
 * Doing this during ingestion would put a slow, failure-prone Graph call in
 * front of message persistence, which is the one thing the webhook must never
 * risk.
 */
export async function enrichInstagramParticipants(env, fetchImpl = fetch, limit = 10) {
  const db = createInstagramSupabase(env, fetchImpl);
  const pending = await db.rpc('service_list_unenriched_participants', {
    p_channel: 'instagram',
    p_limit: limit,
  });
  const rows = Array.isArray(pending) ? pending : [];
  let enriched = 0;
  let empty = 0;
  // Failure codes only, never an id or a handle: the tick log must say whether
  // Meta refuses profile reads without recording who was looked up.
  const failures = {};

  for (const row of rows) {
    try {
      const token = await usableToken(env, db, row.artist_id, fetchImpl);
      const profile = await getParticipantProfile(row.external_contact_id, token.access_token, fetchImpl);
      if (!profile.username && !profile.name) {
        empty += 1;
        continue;
      }
      await db.rpc('service_update_communication_participant', {
        p_artist_id: row.artist_id,
        p_channel: 'instagram',
        p_external_contact_id: row.external_contact_id,
        p_username: profile.username,
        p_display_label: profile.name,
      });
      enriched += 1;
    } catch (error) {
      // Enrichment is cosmetic. A participant whose profile cannot be read
      // stays addressable by id and is retried on a later tick.
      const code = safeFailureCode(error);
      failures[code] = (failures[code] ?? 0) + 1;
    }
  }

  return { considered: rows.length, enriched, empty, failures };
}

function safeFailureCode(error) {
  const code = error?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(code)
    ? code
    : 'instagram_connector_error';
}

export async function recoverInstagramVoice(env,db=createInstagramSupabase(env),fetchImpl=fetch) {
  const rows=await db.rpc('service_claim_instagram_voice_recovery',{});
  if(!Array.isArray(rows)||rows.length>1) throw new Error('instagram_voice_claim_invalid');
  if(!rows.length) return {claimed:0,requeued:0};
  const job=rows[0];
  let url=null,retry=false,code=null;
  try {
    const token=await loadToken(env,job.artist_id);
    if(token.integration_key!==job.integration_key||token.instagram_user_id!==job.instagram_user_id
      || await providerAccountFingerprint('instagram',token.instagram_user_id)!==job.account_fingerprint)
      throw new InstagramError('instagram_voice_binding_mismatch');
    const value=await getVoiceAttachment({messageId:job.provider_message_id,accountId:job.instagram_user_id,
      contactId:job.external_contact_id,accessToken:token.access_token},fetchImpl);
    if(!isInstagramMediaUrl(value)) throw new InstagramError('instagram_voice_source_invalid');
    url=value;
  } catch(error) {
    code=safeFailureCode(error);
    retry=code==='instagram_voice_unreachable'||code==='instagram_voice_http_429'||/^instagram_voice_http_5[0-9]{2}$/.test(code);
  }
  const result=await db.rpc('service_complete_instagram_voice_recovery',{
    p_job_id:job.job_id,p_recovery_token:job.recovery_token,p_media_url:url,p_retry:retry,
  });
  return {claimed:1,requeued:result?.requeued===true?1:0,...(code?{code}:{})};
}

async function runScheduled(env) {
  if(env?.COMMUNICATION_VOICE_RECOVERY_ENABLED==='true') {
    try { console.log('instagram voice recovery',JSON.stringify(await recoverInstagramVoice(env))); }
    catch(error) { console.warn('instagram voice recovery failed',JSON.stringify({code:safeFailureCode(error)})); }
  }
  if (env?.INSTAGRAM_DRAIN_ENABLED === 'true') {
    try {
      const result = await runInstagramDrain(env);
      console.log('instagram outbox drain', JSON.stringify({
        claimed: result.claimed,
        succeeded: result.succeeded,
        failed: result.failed,
        unrecorded: result.unrecorded,
      }));
    } catch (error) {
      console.error('instagram outbox drain failed', JSON.stringify({
        code: safeFailureCode(error),
      }));
    }
  }

  if (env?.INSTAGRAM_ENRICHMENT_ENABLED === 'true') {
    try {
      const result = await enrichInstagramParticipants(env);
      console.log('instagram participant enrichment', JSON.stringify(result));
    } catch (error) {
      console.error('instagram participant enrichment failed', JSON.stringify({
        code: safeFailureCode(error),
      }));
    }
  }
}

async function enforceRateLimit(request, env, route) {
  const limiter = env?.INSTAGRAM_RATE_LIMIT;
  if (!limiter || typeof limiter.limit !== 'function') return null;
  const address = request.headers.get('CF-Connecting-IP') || 'unknown';
  const result = await limiter.limit({ key: `${route}:${address}` });
  return result.success ? null : json(429, { error: 'rate_limited' });
}

export default {
  async fetch(request, env, ctx) {
    if (isWakeRequest(request,'instagram.internal','/internal/instagram/wake')) return handleDrainWake(env,'INSTAGRAM_DRAIN_ENABLED',runInstagramDrain);
    if (!configured(env)) return json(404, { error: 'not_found' });
    const url = new URL(request.url);

    // Only the shared scheduler reaches this host, over its Service Binding;
    // no public route resolves to instagram.internal.
    const maintained = await internalMaintenance(request, url, env);
    if (maintained) return maintained;

    // The Meta callback must not sit behind the same rate limiter as the
    // operator surface: Meta bursts, and a dropped notification is a lost
    // message.
    if (url.pathname === INSTAGRAM_WEBHOOK_PATH) {
      if (request.method === 'GET') return handleInstagramWebhook(request, env, null);
      let db;
      try {
        db = createInstagramSupabase(env);
      } catch {
        return json(503, { ok: false });
      }
      return handleInstagramWebhook(request, env, db, {
        onInbound: () => {
          // The next shared */5 cron remains the fallback. Event-driven wakeup
          // removes the normal wait without bypassing the durable DB claim,
          // provider send-intent, or annual deduplication guard.
          if (env?.INSTAGRAM_DRAIN_ENABLED === 'true' && typeof ctx?.waitUntil === 'function') {
            ctx.waitUntil(runScheduled(env));
          }
        },
      });
    }

    const limited = await enforceRateLimit(
      request,
      env,
      url.pathname.startsWith('/oauth/') ? 'oauth' : 'connection',
    );
    if (limited) return limited;

    let db;
    try {
      db = createInstagramSupabase(env);
    } catch {
      return json(503, { error: 'unavailable' });
    }

    const start = await startConnection(request, url, env, db);
    if (start) return start;
    const callback = await oauthCallback(request, url, env, db, fetch);
    if (callback) return callback;
    const status = await connectionStatus(request, url, env, db);
    if (status) return status;
    const insights = await reelInsights(request, url, env, db, fetch);
    if (insights) return insights;
    const receipts = await reelReceipts(request, url, env, db);
    if (receipts) return receipts;
    const manual = await manualReelObservations(request, url, env, db, fetch);
    if (manual) return manual;
    const lab = await handleReelLab(request, url, env, db, REEL_LAB_DEPS, fetch);
    if (lab) return lab;
    const disconnected = await disconnect(request, url, env, db);
    if (disconnected) return disconnected;

    return json(404, { error: 'not_found' });
  },

  async scheduled(_controller, env, ctx) {
    if (!configured(env)) return;
    ctx.waitUntil(runScheduled(env));
  },
};

export const __testing = Object.freeze({
  configured,
  bearer,
  stateKey,
  pinnedAccountFor,
  authorizeConnection,
  startConnection,
  oauthCallback,
  connectionStatus,
  reelInsights,
  reelReceipts,
  manualReelObservations,
  runInsightsSchedule,
  REEL_LAB_DEPS,
  disconnect,
  instagramDeliver,
  instagramPrepare,
  internalMaintenance,
  runScheduled,
  safeFailureCode,
  ensureWebhookSubscription,
  runInstagramMaintenance,
  subscriptionDue,
  REDIRECT_URI,
  INSTAGRAM_PUBLIC_HOST,
});
