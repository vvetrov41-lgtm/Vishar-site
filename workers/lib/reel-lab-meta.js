// Everything Reels Lab says to Meta for publishing, and its separate consent.
//
// The Instagram Audio API and a Reel with `audio_configuration` exist only for
// Facebook Login, not for the Instagram Login that messaging and insights use.
// So publishing has its own per-artist Facebook Login credential. It never
// replaces, refreshes or reads as a messaging or insights token.
// https://developers.facebook.com/documentation/instagram-platform/content-publishing/audio-api
// https://developers.facebook.com/documentation/instagram-platform/content-publishing#trial-reels-posts

import {
  INSTAGRAM_GRAPH_VERSION, InstagramError, messagingAnchor, openToken, publishingTokenKey, sealToken,
} from './instagram.js';

const GRAPH = `https://graph.facebook.com/${INSTAGRAM_GRAPH_VERSION}`;
const ID = /^[0-9]{5,40}$/;
const REQUIRED_PERMISSIONS = ['instagram_basic', 'instagram_content_publish'];
const RATE_CODES = new Set([4, 17, 32, 613]);

// ---------------------------------------------------------------------------
// Consent
// ---------------------------------------------------------------------------

/** The Facebook app is configured separately; without it nothing can be granted. */
export function publishingApp(env) {
  const id = String(env?.FACEBOOK_LOGIN_APP_ID ?? '').trim();
  const secret = String(env?.FACEBOOK_LOGIN_APP_SECRET ?? '').trim();
  const configId = String(env?.FACEBOOK_LOGIN_CONFIG_ID ?? '').trim();
  return ID.test(id) && secret.length >= 16 && ID.test(configId) ? { id, secret, configId } : null;
}

export function publishingAuthorizationUrl(app, redirectUri, state) {
  const url = new URL(`https://www.facebook.com/${INSTAGRAM_GRAPH_VERSION}/dialog/oauth`);
  // Facebook Login for Business: the permission set lives in the configuration.
  for (const [key, value] of Object.entries({
    client_id: app.id, config_id: app.configId, redirect_uri: redirectUri, state, response_type: 'code',
  })) url.searchParams.set(key, value);
  return url.toString();
}

export async function exchangePublishingCode(app, redirectUri, code, fetchImpl) {
  const exchange = async (params) => {
    const url = new URL(`${GRAPH}/oauth/access_token`);
    for (const [key, value] of Object.entries({ client_id: app.id, client_secret: app.secret, ...params })) {
      url.searchParams.set(key, value);
    }
    const body = await send(fetchImpl, url, {});
    if (typeof body.access_token !== 'string' || body.access_token.length < 20 || body.access_token.length > 8192) {
      throw new InstagramError('facebook_token_response_invalid');
    }
    return body;
  };
  const short = await exchange({ redirect_uri: redirectUri, code });
  const long = await exchange({ grant_type: 'fb_exchange_token', fb_exchange_token: short.access_token });
  const seconds = Number(long.expires_in);
  if (!Number.isFinite(seconds) || seconds < 3600) throw new InstagramError('facebook_token_response_invalid');
  return { accessToken: long.access_token, expiresAt: Date.now() + Math.min(seconds, 60 * 86400) * 1000 };
}

/** Proves the permissions and that this login manages exactly the connected account. */
export async function verifyPublishingGrant(accessToken, accountId, fetchImpl) {
  const granted = await read(fetchImpl, '/me/permissions', {}, accessToken);
  const names = (Array.isArray(granted.data) ? granted.data : [])
    .filter((row) => row?.status === 'granted').map((row) => row.permission);
  if (!REQUIRED_PERMISSIONS.every((name) => names.includes(name))) {
    throw new InstagramError('reel_publishing_permission_missing');
  }
  const pages = await read(fetchImpl, '/me/accounts', { fields: 'instagram_business_account{id}', limit: '100' }, accessToken);
  if (!(Array.isArray(pages.data) ? pages.data : []).some((page) => page?.instagram_business_account?.id === accountId)) {
    throw new InstagramError('reel_publishing_wrong_account');
  }
}

export async function storePublishingToken(env, messaging, grant) {
  const anchor = await messagingAnchor(messaging);
  const consent_anchor = crypto.randomUUID();
  const sealed = await sealToken({
    v: 1, consent_anchor, artist_id: messaging.artist_id, integration_key: messaging.integration_key,
    instagram_user_id: messaging.instagram_user_id, connection_anchor: anchor, publishing_granted: true,
    access_token: grant.accessToken, expires_at: grant.expiresAt,
  }, env.INSTAGRAM_TOKEN_ENCRYPTION_KEY);
  await env.INSTAGRAM_OAUTH_TOKENS.put(publishingTokenKey(messaging.artist_id, anchor), sealed,
    { expiration: Math.floor(grant.expiresAt / 1000) });
  return consent_anchor;
}

/** Only for the same artist, account and connection generation that consented. */
export async function loadPublishingToken(env, messaging) {
  const anchor = await messagingAnchor(messaging);
  const value = await env.INSTAGRAM_OAUTH_TOKENS.get(publishingTokenKey(messaging.artist_id, anchor));
  if (!value) throw new InstagramError('reel_publishing_consent_missing');
  const record = await openToken(value, env.INSTAGRAM_TOKEN_ENCRYPTION_KEY);
  if (typeof record.consent_anchor !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.consent_anchor) || record.publishing_granted !== true || record.artist_id !== messaging.artist_id
      || record.integration_key !== messaging.integration_key || record.connection_anchor !== anchor
      || record.instagram_user_id !== messaging.instagram_user_id || record.expires_at <= Date.now()) {
    throw new InstagramError('reel_publishing_consent_missing');
  }
  return record;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/**
 * One request. `definite` on the error says whether Meta certainly refused it:
 * a timeout, 5xx, redirect or unreadable answer does not prove that.
 */
async function send(fetchImpl, url, init) {
  let response;
  try {
    response = await fetchImpl(String(url), { ...init, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw Object.assign(new InstagramError('reel_meta_unreachable'), { definite: false });
  }
  const body = await response.json().catch(() => null);
  if (response.ok && body && typeof body === 'object') return body;
  // Only Meta's numeric code is read; its text can quote the request.
  const code = body?.error?.code;
  const definite = response.status >= 400 && response.status < 500 && response.status !== 408
    && Number.isInteger(code) && body.error.is_transient !== true && ![1, 2].includes(code);
  const name = response.status === 429 || RATE_CODES.has(code) ? 'reel_meta_rate_limited'
    : code === 190 ? 'reel_publishing_consent_missing'
      : code === 10 || (code >= 200 && code <= 299) ? 'reel_publishing_permission_missing'
        : definite ? 'reel_meta_refused' : 'reel_meta_unreachable';
  throw Object.assign(new InstagramError(name), { definite });
}

function read(fetchImpl, path, query, accessToken) {
  const url = new URL(`${GRAPH}${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return send(fetchImpl, url, { headers: { Authorization: `Bearer ${accessToken}` } });
}

function post(fetchImpl, path, body, accessToken) {
  return send(fetchImpl, `${GRAPH}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const identifier = (value) => {
  if (typeof value !== 'string' || !ID.test(value)) {
    throw Object.assign(new InstagramError('reel_meta_response_invalid'), { definite: false });
  }
  return value;
};

// ---------------------------------------------------------------------------
// Audio: metadata only. The temporary file link Meta returns is dropped here.
// ---------------------------------------------------------------------------

const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

function track(row) {
  if (typeof row?.audio_id !== 'string' || !ID.test(row.audio_id)) return null;
  let preview = null;
  try {
    const url = new URL(row.on_platform_audio_preview_link);
    if (url.protocol === 'https:' && /(^|\.)instagram\.com$/.test(url.hostname) && url.href.length <= 500) preview = url.href;
  } catch { /* Meta may omit it */ }
  return {
    source: 'library',
    audio_id: row.audio_id,
    title: text(row.title, 200),
    artist: text(row.display_artist, 200) ?? text(row.ig_username, 200),
    duration_ms: Number.isInteger(row.duration_in_ms) && row.duration_in_ms > 0 ? row.duration_in_ms : null,
    preview_url: preview,
  };
}

/** Meta's own order; without a query that is its trending list. */
export async function searchAudio({ accountId, accessToken, type, query }, fetchImpl) {
  const body = await read(fetchImpl, '/ig_audio', {
    audio_type: type, user_id: accountId, ...(query ? { search_query: query } : {}),
  }, accessToken);
  if (!Array.isArray(body.audio)) throw new InstagramError('reel_meta_response_invalid');
  return body.audio.slice(0, 50).map(track).filter(Boolean);
}

export async function getAudio({ accountId, accessToken, audioId }, fetchImpl) {
  const found = track(await read(fetchImpl, `/${audioId}`, { user_id: accountId }, accessToken));
  if (found?.audio_id !== audioId) throw new InstagramError('reel_meta_response_invalid');
  return found;
}

// ---------------------------------------------------------------------------
// Trial Reel
// ---------------------------------------------------------------------------

/** Always a manual Trial Reel. There is no branch that creates an ordinary one. */
export function trialContainer({ videoUrl, caption, coverMs, audio }) {
  if (audio?.source !== 'none' && !(audio?.source === 'library' && ID.test(audio.audio_id ?? ''))) {
    throw Object.assign(new InstagramError('reel_audio_not_chosen'), { definite: true });
  }
  return {
    media_type: 'REELS',
    video_url: videoUrl,
    caption,
    thumb_offset: coverMs,
    trial_params: { graduation_strategy: 'MANUAL' },
    ...(audio.source === 'library' ? { audio_configuration: { audio_id: audio.audio_id, audio_volume: 100 } } : {}),
  };
}

export async function createTrialContainer({ accountId, accessToken, ...input }, fetchImpl) {
  return identifier((await post(fetchImpl, `/${accountId}/media`, trialContainer(input), accessToken)).id);
}

export async function containerStatus({ containerId, accessToken }, fetchImpl) {
  const body = await read(fetchImpl, `/${containerId}`, { fields: 'status_code' }, accessToken);
  return ['EXPIRED', 'ERROR', 'FINISHED', 'IN_PROGRESS', 'PUBLISHED'].includes(body.status_code) ? body.status_code : null;
}

export async function publishContainer({ accountId, containerId, accessToken }, fetchImpl) {
  return identifier((await post(fetchImpl, `/${accountId}/media_publish`, { creation_id: containerId }, accessToken)).id);
}

/** When Meta says this Reel went out; the 24/72/168h readings count from it. */
export async function publicationTime({ mediaId, accessToken }, fetchImpl) {
  const body = await read(fetchImpl, `/${mediaId}`, { fields: 'id,timestamp,media_product_type' }, accessToken);
  const time = Date.parse(body.timestamp);
  if (body.id !== mediaId || body.media_product_type !== 'REELS' || !Number.isFinite(time)) {
    throw new InstagramError('reel_meta_response_invalid');
  }
  return new Date(time).toISOString();
}

/** Looks for a lost result. Anything but exactly one match stays unknown. */
export async function findPublished({ accountId, accessToken, caption, since }, fetchImpl) {
  const body = await read(fetchImpl, `/${accountId}/media`,
    { fields: 'id,caption,timestamp,media_product_type', limit: '25' }, accessToken);
  const matches = (Array.isArray(body.data) ? body.data : []).filter((row) => row?.media_product_type === 'REELS'
    && (row.caption ?? '') === caption && Date.parse(row.timestamp) >= since - 60_000 && ID.test(String(row.id)));
  return matches.length === 1 && typeof matches[0].id === 'string' ? matches[0].id : null;
}
