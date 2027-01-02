// Reels Lab in the CRM: packages of five finished videos, one review, a limited
// schedule of Trial Reels, and the link to the existing same-age readings.
//
//   GET  /v1/reels/lab?artist_id=            capabilities, packages, readings
//   POST /v1/reels/lab                       one operator action, see ACTIONS
//   GET  /v1/reels/audio?artist_id=&type=&q= Instagram audio metadata
//   GET  /oauth/instagram/publishing/callback
//
// INSTAGRAM_REELS_LAB_ENABLED opens preparation, review and manual linking.
// INSTAGRAM_REELS_PUBLISHING_ENABLED additionally opens the Facebook consent,
// the audio catalogue, approval and the scheduled publishing. Both ship off.
// Rules live in the database (specs/reel-batches); this file moves files,
// reads metadata and sends the one publish call the database allowed.

import { InstagramError, loadToken, messagingAnchor } from './instagram.js';
import {
  containerStatus, createTrialContainer, exchangePublishingCode, findPublished, getAudio, loadPublishingToken,
  publicationTime, publishContainer, publishingApp, publishingAuthorizationUrl, searchAudio, storePublishingToken,
  verifyPublishingGrant,
} from './reel-lab-meta.js';

const HOST = 'instagram.vishartattoo.com';
export const PUBLISHING_REDIRECT_URI = `https://${HOST}/oauth/instagram/publishing/callback`;
const BUCKET = 'reel-packages';
const FORMAT = 'vishar-reels-package/1';
const PUBLICATIONS_PER_TICK = 3;
const MAX_ACTION_BYTES = 64 * 1024;
const STATE_TTL_SECONDS = 600;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGITS = /^[0-9]{5,40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const STYLE = /^[a-z][a-z0-9_]{1,39}$/;
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const zoned = (value) => typeof value === 'string' && ZONED.test(value) && !Number.isNaN(Date.parse(value));
const whole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const caption = (value) => typeof value === 'string' && [...value].length <= 2200 && !value.includes('\0');

const labOn = (env) => env?.INSTAGRAM_REELS_LAB_ENABLED === 'true';
const publishingOn = (env) => labOn(env) && env?.INSTAGRAM_REELS_PUBLISHING_ENABLED === 'true';
const readingsOn = (env) => env?.INSTAGRAM_INSIGHTS_ENABLED === 'true' && env?.INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED === 'true';

const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------------------
// Private files
// ---------------------------------------------------------------------------

function storage(env, fetchImpl) {
  const base = `${new URL(env.SUPABASE_URL).origin}/storage/v1`;
  const headers = { apikey: String(env.SUPABASE_SECRET_KEY).trim() };
  const call = async (path, init = {}) => {
    try {
      return await fetchImpl(`${base}${path}`, { ...init, headers: { ...headers, ...init.headers } });
    } catch {
      throw new InstagramError('reel_storage_unavailable');
    }
  };
  const sign = async (path, body, field, extraHeaders = {}) => {
    const response = await call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...extraHeaders }, body: JSON.stringify(body) });
    const signed = response.ok ? (await response.json().catch(() => null))?.[field] : null;
    if (typeof signed !== 'string' || !signed.startsWith('/object/')) throw new InstagramError('reel_storage_unavailable');
    return `${base}${signed}`;
  };
  return {
    uploadUrl: (path) => sign(`/object/upload/sign/${BUCKET}/${path}`, {}, 'url', { 'x-upsert': 'false' }),
    readUrl: (path, expiresIn) => sign(`/object/sign/${BUCKET}/${path}`, { expiresIn }, 'signedURL'),
    async remove(path) {
      const response = await call(`/object/${BUCKET}/${path}`, { method: 'DELETE' });
      if (!response.ok && response.status !== 404 && response.status !== 400) throw new InstagramError('reel_storage_unavailable');
    },
    /** Size and SHA-256 of what is really stored, without holding it in memory. */
    async measure(path) {
      const response = await call(`/object/authenticated/${BUCKET}/${path}`);
      if (!response.ok || !response.body) throw new InstagramError('reel_file_missing');
      if (typeof crypto.DigestStream !== 'function') {
        const bytes = await response.arrayBuffer();
        return { bytes: bytes.byteLength, sha256: hex(await crypto.subtle.digest('SHA-256', bytes)) };
      }
      const digest = new crypto.DigestStream('SHA-256');
      let bytes = 0;
      await response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) { bytes += chunk.byteLength; controller.enqueue(chunk); },
      })).pipeTo(digest);
      return { bytes, sha256: hex(await digest.digest) };
    },
  };
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** The manifest Video Studio wrote, or null. Its identity is derived again here. */
async function readManifest(manifest, artistSlug) {
  if (manifest?.format !== FORMAT || manifest.profile !== artistSlug
      || !Array.isArray(manifest.items) || manifest.items.length !== 5) return null;
  const items = manifest.items.map((item, index) => ({
    position: index + 1, variant_id: item?.variant_id, render_sha256: item?.render_sha256, bytes: item?.bytes,
    duration_ms: item?.duration_ms, style: item?.style, tempo_bpm: item?.tempo_bpm ?? null,
    caption: item?.caption, cover_ms: item?.cover_ms,
  }));
  const sound = items.every((item, index) => manifest.items[index]?.position === item.position
    && SHA256.test(item.variant_id ?? '') && SHA256.test(item.render_sha256 ?? '')
    && whole(item.bytes, 1, 100 * 1024 * 1024) && whole(item.duration_ms, 3000, 900_000)
    && STYLE.test(item.style ?? '') && caption(item.caption) && whole(item.cover_ms, 0, item.duration_ms - 1)
    && (item.tempo_bpm === null || (Number.isFinite(item.tempo_bpm) && item.tempo_bpm > 0 && item.tempo_bpm <= 400)));
  if (!sound || new Set(items.map((item) => item.render_sha256)).size !== 5
      || new Set(items.map((item) => item.variant_id)).size !== 5) return null;
  const lines = [manifest.profile, ...items.map((item) => `${item.variant_id} ${item.render_sha256}`)];
  const packageId = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(lines.join('\n'))));
  return packageId === manifest.package_id ? { packageId, items } : null;
}

const FAILURES = Object.freeze({
  42501: [403, 'not_permitted'],
  23503: [409, 'instagram_reconnect_required'],
  23505: [409, 'reel_already_used'],
  '23P01': [409, 'reel_schedule_too_close'],
  55006: [409, 'reel_batch_changed'],
  55000: [409, 'reel_state_changed'],
  P0002: [404, 'reel_batch_not_found'],
});
const CODE_STATUS = Object.freeze({
  reel_publishing_consent_missing: 409, reel_publishing_permission_missing: 409, reel_publishing_unavailable: 409,
  instagram_reconnect_required: 409, instagram_insights_permission_missing: 409,
  instagram_reel_not_found: 404, instagram_reel_unverified: 422,
  reel_meta_rate_limited: 429, instagram_rate_limited: 429, reel_meta_refused: 422, reel_file_missing: 409, reel_file_mismatch: 422,
});

function failure(error, json) {
  const pgcode = typeof error?.pgcode === 'string' ? error.pgcode : '';
  if (FAILURES[pgcode]) return json(FAILURES[pgcode][0], { error: FAILURES[pgcode][1] });
  if (pgcode.startsWith('22') || pgcode === '23514') return json(400, { error: 'invalid_reel_request' });
  const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.code) ? error.code : 'reel_lab_unavailable';
  console.warn(JSON.stringify({ event: 'reel_lab_failed', code }));
  if (CODE_STATUS[code]) return json(CODE_STATUS[code], { error: code });
  return json(503, { error: code.startsWith('reel_') ? code : 'reel_lab_unavailable' });
}

// ---------------------------------------------------------------------------
// Capability and consent
// ---------------------------------------------------------------------------

/** The current messaging record this artist's other consents hang on. Read only. */
async function currentConnection(env, binding) {
  const stored = await loadToken(env, binding.artist_id).catch(() => null);
  if (!stored || stored.integration_key !== binding.integration_key
      || stored.instagram_user_id !== binding.instagram_user_id || stored.expires_at <= Date.now()) {
    throw new InstagramError('instagram_reconnect_required');
  }
  return stored;
}

const publishingToken = async (env, binding) => loadPublishingToken(env, await currentConnection(env, binding));
// Only an opaque, domain-separated generation digest enters the database.
const connectionDigest = async (anchor) => hex(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(`reel-publishing-generation:${anchor}`)));
async function grantIdentity(grant) {
  return { p_connection_anchor: await connectionDigest(grant.connection_anchor), p_consent_anchor: grant.consent_anchor };
}
async function approvedToken(env, job) {
  const token = await publishingToken(env, job);
  const identity = await grantIdentity(token);
  if (identity.p_connection_anchor !== job.connection_anchor || identity.p_consent_anchor !== job.consent_anchor) {
    throw new InstagramError('reel_publishing_consent_missing');
  }
  return { token, identity };
}

/** What is stored, not a promise that Meta will accept the next request. */
async function publishingCapability(env, authorised) {
  if (!publishingOn(env)) return { status: 'off', expires_at: null };
  if (!publishingApp(env)) return { status: 'app_not_configured', expires_at: null };
  if (authorised.is_enabled !== true) return { status: 'reconnect_required', expires_at: null };
  try {
    const grant = await publishingToken(env, authorised);
    return { status: 'consented', expires_at: new Date(grant.expires_at).toISOString() };
  } catch (error) {
    return { status: error?.code === 'instagram_reconnect_required' ? 'reconnect_required' : 'consent_needed', expires_at: null };
  }
}

async function startConsent(env, authorised, deps, db) {
  const app = publishingOn(env) ? publishingApp(env) : null;
  if (!app) throw new InstagramError('reel_publishing_unavailable');
  const connection = await currentConnection(env, authorised);
  const generation = await db.rpc('service_reel_consent_binding', {
    p_profile_id: authorised.operator_profile_id, p_artist_id: authorised.artist_id });
  if (!generation?.integration_id || !generation?.integration_updated_at) throw new InstagramError('instagram_reconnect_required');
  const state = deps.randomState();
  await env.INSTAGRAM_OAUTH_STATE.put(`instagram:publishing-state:${state}`, JSON.stringify({
    artist_id: authorised.artist_id, profile_id: authorised.operator_profile_id,
    anchor: await messagingAnchor(connection), generation, created_at: Date.now(),
  }), { expirationTtl: STATE_TTL_SECONDS });
  return { authorize_url: publishingAuthorizationUrl(app, PUBLISHING_REDIRECT_URI, state) };
}

async function consentCallback(request, url, env, db, deps, fetchImpl) {
  const page = (status, message) => deps.html(status, status === 200 ? 'Publishing permission received' : 'Publishing permission not received', message, true);
  const app = publishingOn(env) ? publishingApp(env) : null;
  if (!app || request.method !== 'GET') return page(404, 'Reels publishing is disabled.');
  const state = url.searchParams.get('state') ?? '';
  const code = url.searchParams.get('code') ?? '';
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(state)) return page(400, 'The callback was invalid. Start again from the CRM.');
  const key = `instagram:publishing-state:${state}`;
  const pending = JSON.parse(await env.INSTAGRAM_OAUTH_STATE.get(key) ?? 'null');
  await env.INSTAGRAM_OAUTH_STATE.delete(key);
  if (!pending || Date.now() - pending.created_at > STATE_TTL_SECONDS * 1000 || !code || code.length > 4096) {
    return page(400, 'Nothing was granted, or the request expired. Start again from the CRM.');
  }
  // The operator's rights and the exact connection are checked before the code
  // is spent and again before anything is stored.
  const current = async () => {
    const rows = await db.rpc('service_authorize_instagram_connection', { p_profile_id: pending.profile_id, p_artist_id: pending.artist_id });
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (row?.artist_id !== pending.artist_id || row.is_enabled !== true) throw new InstagramError('instagram_reconnect_required');
    const generation = await db.rpc('service_reel_consent_binding', { p_profile_id: pending.profile_id, p_artist_id: pending.artist_id });
    if (generation?.integration_id !== pending.generation?.integration_id
        || generation?.integration_updated_at !== pending.generation?.integration_updated_at) throw new InstagramError('instagram_reconnect_required');
    const connection = await currentConnection(env, row);
    if (await messagingAnchor(connection) !== pending.anchor) throw new InstagramError('instagram_reconnect_required');
    return connection;
  };
  try {
    await current();
    const grant = await exchangePublishingCode(app, PUBLISHING_REDIRECT_URI, code, fetchImpl);
    await verifyPublishingGrant(grant.accessToken, (await current()).instagram_user_id, fetchImpl);
    const consentAnchor = await storePublishingToken(env, await current(), grant);
    await current();
    if (await db.rpc('service_record_reel_consent', {
      p_profile_id: pending.profile_id, p_artist_id: pending.artist_id,
      p_connection_anchor: await connectionDigest(pending.anchor), p_consent_anchor: consentAnchor,
      p_expires_at: new Date(grant.expiresAt).toISOString(),
      p_integration_id: pending.generation.integration_id, p_integration_updated_at: pending.generation.integration_updated_at,
    }) !== true) throw new InstagramError('instagram_reconnect_required');
    return page(200, 'This artist can now use Instagram audio and scheduled Trial Reels. Nothing was published, and messaging was not changed.');
  } catch (error) {
    const reason = /^[a-z][a-z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'reel_lab_unavailable';
    console.warn(JSON.stringify({ event: 'reel_publishing_consent_failed', code: reason }));
    return page(400, `Use the Facebook login that manages the Page of this same Instagram account and allow every permission. Error reference: ${reason}.`);
  }
}

// ---------------------------------------------------------------------------
// Operator actions
// ---------------------------------------------------------------------------

const ACTIONS = {
  async import({ body, authorised, scope, db }) {
    const manifest = await readManifest(body.manifest, authorised.artist_slug);
    if (!manifest) return null;
    return { batch_id: await db.rpc('service_import_reel_batch', { ...scope, p_package_id: manifest.packageId, p_items: manifest.items }) };
  },

  async upload({ body, scope, db, files }) {
    if (!UUID.test(body.item_id ?? '')) return null;
    const item = { ...scope, p_item_id: body.item_id };
    const before = await db.rpc('service_reel_batch_item', item);
    if (before.verified_at) return { uploaded: true };
    const issued = await db.rpc('service_reel_batch_item', { ...item, p_event: 'upload_issued' });
    return { uploaded: false, attempt_id: issued.upload_attempt, upload_url: await files.uploadUrl(issued.path) };
  },

  async uploaded({ body, scope, db, files }) {
    if (!UUID.test(body.item_id ?? '') || !UUID.test(body.attempt_id ?? '')) return null;
    const item = { ...scope, p_item_id: body.item_id, p_attempt: body.attempt_id };
    const stored = await db.rpc('service_reel_batch_item', { ...item, p_event: 'upload_probe' });
    if (!stored.object_version || stored.upload_attempt !== body.attempt_id) throw new InstagramError('reel_file_missing');
    const real = await files.measure(stored.path);
    if (real.bytes !== stored.bytes || real.sha256 !== stored.render_sha256) {
      await db.rpc('service_reel_batch_item', { ...item, p_event: 'upload_rejected', p_object_version: stored.object_version });
      throw new InstagramError('reel_file_mismatch');
    }
    await db.rpc('service_reel_batch_item', { ...item, p_event: 'upload_verified', p_object_version: stored.object_version });
    return { uploaded: true };
  },

  async preview({ body, scope, db, files }) {
    if (!UUID.test(body.item_id ?? '')) return null;
    const stored = await db.rpc('service_reel_batch_item', { ...scope, p_item_id: body.item_id });
    if (!stored.verified_at) throw new InstagramError('reel_file_missing');
    return { url: await files.readUrl(stored.path, 600) };
  },

  async save({ body, scope, db, env, authorised, fetchImpl }) {
    const edits = body.items;
    if (!UUID.test(body.batch_id ?? '') || !whole(body.revision, 1, 1e6) || !Array.isArray(edits) || edits.length < 1 || edits.length > 5
        || !edits.every((edit) => UUID.test(edit?.id ?? '') && caption(edit.caption) && whole(edit.cover_ms, 0, 900_000)
          && (edit.scheduled_at === null || zoned(edit.scheduled_at)))) return null;
    const items = [];
    let token = null;
    for (const edit of edits) {
      let audio = null;
      if (edit.audio?.source === 'none') audio = { source: 'none' };
      else if (edit.audio?.source === 'manual') {
        if (typeof edit.audio.title !== 'string' || !edit.audio.title.trim() || edit.audio.title.length > 200) return null;
        audio = { source: 'manual', title: edit.audio.title.trim() };
      } else if (edit.audio?.source === 'library') {
        if (!DIGITS.test(edit.audio.audio_id ?? '')) return null;
        // The browser names a track; what is stored about it comes from Meta.
        const stored = (await db.rpc('service_reel_batch_item', { ...scope, p_item_id: edit.id })).audio;
        if (stored?.audio_id === edit.audio.audio_id) audio = stored;
        else {
          if (!publishingOn(env)) throw new InstagramError('reel_publishing_unavailable');
          token ??= await publishingToken(env, authorised);
          audio = await getAudio({ accountId: authorised.instagram_user_id, accessToken: token.access_token, audioId: edit.audio.audio_id }, fetchImpl);
        }
      } else if (edit.audio !== null) return null;
      items.push({ id: edit.id, caption: edit.caption, cover_ms: edit.cover_ms, audio, scheduled_at: edit.scheduled_at });
    }
    return { revision: await db.rpc('service_save_reel_batch', { ...scope, p_batch_id: body.batch_id, p_revision: body.revision, p_items: items }) };
  },

  async approve({ body, scope, db, env, authorised }) {
    if (!UUID.test(body.batch_id ?? '') || !whole(body.revision, 1, 1e6)) return null;
    if (!publishingOn(env) || !publishingApp(env)) throw new InstagramError('reel_publishing_unavailable');
    let identity;
    try { identity = await grantIdentity(await publishingToken(env, authorised)); }
    catch { throw new InstagramError('reel_publishing_unavailable'); }
    return { scheduled: await db.rpc('service_approve_reel_batch', { ...scope, ...identity, p_batch_id: body.batch_id, p_revision: body.revision }) };
  },

  async withdraw({ body, scope, db }) {
    if (!UUID.test(body.batch_id ?? '') || !['reopen', 'cancel'].includes(body.mode)
        || (body.item_id !== undefined && !UUID.test(body.item_id))) return null;
    return { changed: await db.rpc('service_withdraw_reel_batch', { ...scope, p_batch_id: body.batch_id, p_item_id: body.item_id ?? null, p_action: body.mode }) };
  },

  /** A Reel published by hand. Meta, not the browser, proves its owner and time. */
  async link({ body, scope, db, env, authorised, deps, fetchImpl }) {
    if (!UUID.test(body.item_id ?? '') || !DIGITS.test(body.media_id ?? '') || !['trial', 'regular'].includes(body.placement)) return null;
    if (!readingsOn(env)) throw new InstagramError('instagram_insights_permission_missing');
    const bounded = (target, init) => fetchImpl(target, { ...init, signal: AbortSignal.timeout(10_000) });
    const reel = await deps.readBoundReel(env, authorised, body.media_id, bounded);
    return { linked: await db.rpc('service_link_reel_publication', {
      ...scope, p_item_id: body.item_id, p_media_id: body.media_id,
      p_published_at: new Date(reel.media.timestamp).toISOString(), p_placement: body.placement,
    }) };
  },

  /** Records a decision carried out in the Instagram app; Meta has no call for it. */
  async graduate({ body, scope, db }) {
    if (!DIGITS.test(body.media_id ?? '') || !zoned(body.graduated_at)) return null;
    return { recorded: await db.rpc('service_record_reel_graduation', {
      p_artist_id: scope.p_artist_id, p_media_id: body.media_id, p_graduated_at: body.graduated_at }) };
  },

  consent: ({ env, authorised, deps, db }) => startConsent(env, authorised, deps, db),
};
// Closing own records stays possible after a disconnect.
const WITHOUT_CONNECTION = new Set(['withdraw']);

export async function handleReelLab(request, url, env, db, deps, fetchImpl = fetch) {
  if (url.hostname !== HOST) return null;
  const path = url.pathname.replace(/\/+$/, '');
  const { json } = deps;
  if (path === '/oauth/instagram/publishing/callback') return consentCallback(request, url, env, db, deps, fetchImpl);
  if (path !== '/v1/reels/lab' && path !== '/v1/reels/audio') return null;
  if (!labOn(env)) return json(404, { error: 'not_found' });
  const allowed = path === '/v1/reels/lab' ? ['GET', 'POST'] : ['GET'];
  if (!allowed.includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: allowed.join(', ') } });
  }
  const session = deps.bearer(request);
  if (!session) return json(401, { error: 'session_required' });
  let body;
  try {
    body = request.method === 'POST' ? await deps.readJsonBody(request, MAX_ACTION_BYTES) : Object.fromEntries(url.searchParams);
  } catch {
    return json(400, { error: 'invalid_reel_request' });
  }
  if (typeof body.artist_id !== 'string' || !UUID.test(body.artist_id)) return json(400, { error: 'invalid_artist_id' });
  const action = request.method === 'POST' && Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
  if (request.method === 'POST' && !action) return json(400, { error: 'invalid_reel_request' });

  let authorised;
  try {
    authorised = await deps.authorizeConnection(db, session, body.artist_id);
  } catch (error) {
    return deps.authorizationFailure(error);
  }
  const scope = { p_profile_id: authorised.operator_profile_id, p_artist_id: body.artist_id };
  const live = authorised.is_enabled === true;
  try {
    if (action) {
      if (!live && !WITHOUT_CONNECTION.has(body.action)) return json(409, { error: 'instagram_reconnect_required' });
      const result = await action({ body, scope, db, env, authorised, deps, fetchImpl, files: storage(env, fetchImpl) });
      return result ? json(200, result) : json(400, { error: 'invalid_reel_request' });
    }
    if (path === '/v1/reels/audio') {
      const query = (body.q ?? '').trim();
      if (!['music', 'original_sound'].includes(body.type) || query.length > 100) return json(400, { error: 'invalid_reel_request' });
      if (!publishingOn(env)) throw new InstagramError('reel_publishing_unavailable');
      const token = await publishingToken(env, authorised);
      return json(200, { trending: !query, tracks: await searchAudio({
        accountId: authorised.instagram_user_id, accessToken: token.access_token, type: body.type, query }, fetchImpl) });
    }
    const batches = await db.rpc('service_list_reel_batches', scope);
    const readings = live && readingsOn(env) ? await db.rpc('service_list_reel_insights', { p_artist_id: body.artist_id }) : null;
    return json(200, { publishing: await publishingCapability(env, authorised), batches, readings });
  } catch (error) {
    return failure(error, json);
  }
}

// ---------------------------------------------------------------------------
// Scheduled publishing
// ---------------------------------------------------------------------------

/** One step of one video. Every outcome is stored before the next step. */
async function advance(job, { env, files, record, fetchImpl }) {
  if (job.state === 'published' || job.state === 'cancelled') {
    if (!Array.isArray(job.cleanup_paths) || job.cleanup_paths.length < 1 || job.cleanup_paths.length > 3) throw new InstagramError('reel_file_missing');
    for (const path of job.cleanup_paths) await files.remove(path);
    return record('cleaned');
  }
  const { token } = await approvedToken(env, job);
  const meta = { accountId: job.instagram_user_id, accessToken: token.access_token, containerId: job.container_id, mediaId: job.media_id };
  const confirm = async (mediaId) => record('confirmed', await publicationTime({ ...meta, mediaId }, fetchImpl));

  if (job.state === 'scheduled') {
    // Not public yet, so an unclear answer may safely create another container.
    const videoUrl = await files.readUrl(job.path, 3600);
    return record('container', await createTrialContainer({ ...meta, videoUrl, caption: job.caption, coverMs: job.cover_ms, audio: job.audio }, fetchImpl));
  }
  if (job.state === 'confirming') return confirm(job.media_id);

  const status = await containerStatus(meta, fetchImpl);
  if (job.state === 'unknown') {
    if (status === 'ERROR' || status === 'EXPIRED') return record('failed', 'container_not_published');
    const found = status === 'PUBLISHED' ? await findPublished({ ...meta, caption: job.caption, since: Date.parse(job.publish_started_at) }, fetchImpl) : null;
    if (!found) return record('unknown');
    await record('media', found);
    return confirm(found);
  }

  if (status === 'ERROR' || status === 'EXPIRED') return record('failed', 'container_rejected');
  // PUBLISHED without our own publish call is not ours to explain.
  if (status !== 'FINISHED') return record('wait', status === 'PUBLISHED' ? 'container_already_published' : 'container_processing');
  // A status read may take time. Reload the exact approved messaging and
  // publishing generations; begin is the final durable consent/lease fence.
  const fresh = await approvedToken(env, job);
  await record('begin', null, fresh.identity);
  const publishMeta = { ...meta, accessToken: fresh.token.access_token };
  let mediaId;
  try {
    mediaId = await publishContainer(publishMeta, fetchImpl);
  } catch (error) {
    // Even a clear refusal counts only if the container confirms it.
    const after = error?.definite === true ? await containerStatus(meta, fetchImpl).catch(() => null) : null;
    return ['FINISHED', 'ERROR', 'EXPIRED'].includes(after) ? record('failed', error.code) : record('unknown');
  }
  await record('media', mediaId);
  return confirm(mediaId);
}

/** Rides the shared scheduler's maintenance call, after messaging and readings. */
export async function runReelPublishing(env, db, fetchImpl = fetch) {
  if (!labOn(env)) return null;
  const summary = { claimed: 0, done: 0, codes: [] };
  try {
    const jobs = await db.rpc('service_claim_reel_publications', { p_limit: PUBLICATIONS_PER_TICK, p_publish: publishingOn(env) });
    const files = storage(env, fetchImpl);
    for (const job of Array.isArray(jobs) ? jobs : []) {
      summary.claimed += 1;
      let last = null;
      const record = async (event, value = null, identity = {}) => {
        last = event;
        await db.rpc('service_record_reel_publication', { p_claim_token: job.claim_token, p_event: event, p_value: value, ...identity });
      };
      try {
        await advance(job, { env, files, record, fetchImpl });
        summary.done += 1;
      } catch (error) {
        const code = /^[a-z][a-z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'reel_publishing_failed';
        if (!summary.codes.includes(code)) summary.codes.push(code);
        // Before any step a clear refusal is final and everything else waits.
        // After 'begin' or 'media' the stored state already says what is known.
        if (last !== null || job.state === 'published' || job.state === 'cancelled') continue;
        const refused = job.state === 'scheduled' && ['reel_meta_refused', 'reel_audio_not_chosen'].includes(code);
        await record(refused ? 'failed' : 'wait', code).catch(() => {});
      }
    }
    if (summary.claimed > 0) console.log('reel publishing', JSON.stringify(summary));
  } catch (error) {
    console.warn('reel publishing failed', JSON.stringify({ code: /^[a-z][a-z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'reel_publishing_failed' }));
  }
  return summary;
}
