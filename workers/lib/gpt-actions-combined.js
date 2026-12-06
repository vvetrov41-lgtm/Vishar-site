import {wakeAfterBookingRpc,wakeAfterApprovedEmail} from './booking-wake-dispatch.js';
import { handleGptActionsRequest as handleCoreGptActionsRequest } from './gpt-actions.js';
import { routeForFullGptAction } from './gpt-full-actions.js';
import { ACTIVITY_TIMESTAMP_PATTERN, routeForDomainOperation } from './gpt-domain-operations.js';
import { callProvider } from './gpt-provider-proxy.js';
import { handleGptCloudflareControlRequest } from './gpt-cloudflare-control.js';
import { handleGptWebResearchRequest } from './gpt-web-research.js';

const MAX_BODY_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 128 * 1024;
const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
});

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function configured(env) {
  return env?.GPT_ACTIONS_ENABLED === 'true'
    && typeof env?.SUPABASE_URL === 'string'
    && /^https:\/\/[a-z0-9]+\.supabase\.co$/.test(env.SUPABASE_URL)
    && typeof env?.SUPABASE_PUBLISHABLE_KEY === 'string'
    && env.SUPABASE_PUBLISHABLE_KEY.length >= 20;
}

function bearer(request) {
  const value = request.headers.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(value);
  return match?.[1] || null;
}

async function readJson(request) {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('application/json')) throw new Error('unsupported_media_type');
  const declared = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new Error('body_too_large');
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new Error('body_too_large');
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('invalid_json_object');
    return parsed;
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_json_object') throw error;
    throw new Error('invalid_json');
  }
}

function clientListRoute(request, url) {
  if (request.method.toUpperCase() !== 'GET' || url.pathname.replace(/\/+$/, '') !== '/v1/clients') return null;
  for (const key of url.searchParams.keys()) {
    if (['artist_id', 'oauth_client_id', 'integration_key', 'sql', 'rpc'].includes(key)) {
      throw new Error(`forbidden_field:${key}`);
    }
    if (key !== 'limit') throw new Error(`unexpected_field:${key}`);
  }
  const rawLimit = url.searchParams.get('limit');
  let limit = 25;
  if (rawLimit != null && rawLimit !== '') {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('invalid_field:limit');
  }
  return { rpc: 'gpt_list_clients', payload: { p_limit: limit }, responseKind: 'list' };
}

const CONTEXT_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

// The unified GPT is one OAuth application shared by every CRM human, so it
// needs one place to ask "which Artists may I act for, and which one am I on?".
//
// This is the only route that accepts an artist_id, and it accepts it as a
// selector rather than as authority: public.gpt_artist_context re-derives the
// caller's memberships from their own OAuth token before it stores or returns
// anything, and refuses an Artist they do not hold. Every other route still
// rejects artist_id outright, which is why this parser is written here instead
// of reusing the operational mapper's exactObject().
function contextRoute(request, url, body) {
  if (url.pathname.replace(/\/+$/, '') !== '/v1/context') return null;
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'POST') return null;

  for (const key of url.searchParams.keys()) {
    if (['oauth_client_id', 'integration_key', 'capability', 'provider', 'sql', 'rpc'].includes(key)) {
      throw new Error(`forbidden_field:${key}`);
    }
    throw new Error(`unexpected_field:${key}`);
  }

  if (method === 'GET') {
    return { rpc: 'gpt_artist_context', payload: { p_artist_id: null }, responseKind: 'object' };
  }

  if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('invalid_json_object');
  for (const forbidden of [
    'oauth_client_id', 'integration_key', 'capability', 'provider', 'scope',
    'profile_id', 'sql', 'query', 'rpc',
  ]) {
    if (Object.prototype.hasOwnProperty.call(body, forbidden)) throw new Error(`forbidden_field:${forbidden}`);
  }
  const unexpected = Object.keys(body).filter((key) => key !== 'artist_id');
  if (unexpected.length) throw new Error(`unexpected_field:${unexpected[0]}`);

  const artistId = body.artist_id;
  if (artistId == null || artistId === '') throw new Error('required_field:artist_id');
  if (typeof artistId !== 'string' || !CONTEXT_UUID.test(artistId)) throw new Error('invalid_field:artist_id');
  return { rpc: 'gpt_artist_context', payload: { p_artist_id: artistId }, responseKind: 'object' };
}

// Database refusals whose exact message is a fixed, reviewed string get a
// specific explanation. Any other message stays hidden behind the generic text,
// so arbitrary database wording never crosses this boundary.
const KNOWN_VALIDATION_MESSAGES = Object.freeze({
  'WhatsApp free-form window is closed for this client':
    'The client has not written on WhatsApp in the last 24 hours, so a free-form WhatsApp reply cannot be sent and nothing was queued. Use an approved WhatsApp template or email instead; free-form replies work again for 24 hours after the client writes on WhatsApp.',
});

function safeRpcError(status, text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  const code = typeof parsed?.code === 'string' ? parsed.code : 'upstream_error';
  const messages = {
    '40001': 'The CRM record changed since it was read. Refresh it before changing it.',
    '42501': 'This action is not permitted for the current GPT or artist scope.',
    '23503': 'A referenced CRM record was not found.',
    '23514': 'The request violates CRM validation rules.',
  };
  const known = code === '23514' && typeof parsed?.message === 'string'
    && Object.prototype.hasOwnProperty.call(KNOWN_VALIDATION_MESSAGES, parsed.message)
    ? KNOWN_VALIDATION_MESSAGES[parsed.message]
    : null;
  const message = code === '22023' && typeof parsed?.message === 'string'
    ? parsed.message.slice(0, 300)
    : known || messages[code] || 'The CRM action could not be completed.';
  const mapped = status === 401 ? 401
    : status === 403 || code === '42501' ? 403
      : code === '40001' ? 409
        : code === '23503' ? 404
          : status >= 400 && status < 500 ? 400
            : 502;
  return json(mapped, { error: code, message });
}

const STORAGE_PATH = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,500}$/;

// Deletes the private Storage object named by a gpt_prepare_* RPC before the
// manifest RPC runs. Returns an error Response to stop, or null to continue.
async function removeStorageObjectFirst(route, token, env, fetchImpl) {
  const headers = {
    authorization: `Bearer ${token}`,
    apikey: env.SUPABASE_PUBLISHABLE_KEY,
    'content-type': 'application/json',
    accept: 'application/json',
  };
  const prepared = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/${route.storageRemoval.prepareRpc}`, {
    method: 'POST', headers, body: JSON.stringify(route.payload), redirect: 'manual',
  });
  const text = await prepared.text();
  if (!prepared.ok) return safeRpcError(prepared.status, text);
  let plan;
  try { plan = JSON.parse(text); } catch { return json(502, { error: 'invalid_upstream_response' }); }
  if (plan?.bucket !== route.storageRemoval.bucket) return json(502, { error: 'invalid_upstream_response' });
  const path = plan.storage_path;
  if (path == null) return null;
  if (typeof path !== 'string' || !STORAGE_PATH.test(path) || path.includes('..')) {
    return json(502, { error: 'invalid_upstream_response' });
  }
  const deleted = await fetchImpl(`${env.SUPABASE_URL}/storage/v1/object/${route.storageRemoval.bucket}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}`, apikey: env.SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ prefixes: [path] }),
    redirect: 'manual',
  });
  if (deleted.status === 401) return json(401, { error: 'oauth_token_required' });
  if (deleted.status === 403) return json(403, { error: '42501', message: 'This action is not permitted for the current GPT or artist scope.' });
  if (!deleted.ok && deleted.status !== 404) return json(502, { error: 'storage_unavailable' });
  return null;
}

const ACTIVITY_FIELDS = Object.freeze(["activity_id","occurred_at","event_type","actor_kind","actor_name","client_id","enquiry_id","project_id","session_id"]);
const ACTIVITY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVITY_TIME = new RegExp(ACTIVITY_TIMESTAMP_PATTERN);
function isActivityRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).length !== ACTIVITY_FIELDS.length
      || !ACTIVITY_FIELDS.every(key => Object.hasOwn(row, key))) return false;
  return typeof row.activity_id === 'string' && ACTIVITY_UUID.test(row.activity_id)
    && typeof row.occurred_at === 'string' && ACTIVITY_TIME.exec(row.occurred_at)?.[0] === row.occurred_at
    && Number.isFinite(Date.parse(row.occurred_at))
    && typeof row.event_type === 'string' && typeof row.actor_kind === 'string'
    && (row.actor_name === null || typeof row.actor_name === 'string')
    && ['client_id', 'enquiry_id', 'project_id', 'session_id'].every(key =>
      row[key] === null || (typeof row[key] === 'string' && ACTIVITY_UUID.test(row[key])));
}

const FIRST_REPLY_FIELDS = Object.freeze(["enquiry_id","answered","first_reply_at","first_reply_source","attestation_source","outside_crm_channel","outside_crm_recorded_at"]);
function isFirstReplyState(row, enquiryId) {
  if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).length !== FIRST_REPLY_FIELDS.length
      || !FIRST_REPLY_FIELDS.every(key => Object.hasOwn(row, key))) return false;
  return typeof row.enquiry_id === 'string' && ACTIVITY_UUID.test(row.enquiry_id)
    && row.enquiry_id.toLowerCase() === enquiryId.toLowerCase()
    && typeof row.answered === 'boolean'
    && ['first_reply_source','attestation_source','outside_crm_channel'].every(key =>
      row[key] === null || typeof row[key] === 'string')
    && ['first_reply_at','outside_crm_recorded_at'].every(key =>
      row[key] === null || (typeof row[key] === 'string'
        && ACTIVITY_TIME.exec(row[key])?.[0] === row[key] && Number.isFinite(Date.parse(row[key]))));
}

async function handleFullRequest(request, env, fetchImpl, ctx) {
  if (!configured(env)) return json(404, { error: 'not_found' });
  const token = bearer(request);
  if (!token) return json(401, { error: 'oauth_token_required' });

  const url = new URL(request.url);
  let body = {};
  try {
    if (!['GET', 'HEAD'].includes(request.method.toUpperCase())) body = await readJson(request);
    const route = contextRoute(request, url, body)
      || clientListRoute(request, url)
      || routeForFullGptAction(request, url, body)
      || routeForDomainOperation(request, url, body);
    if (!route) return null;

    if (route.storageRemoval) {
      const removal = await removeStorageObjectFirst(route, token, env, fetchImpl);
      if (removal) return removal;
    }

    const response = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/${route.rpc}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        apikey: env.SUPABASE_PUBLISHABLE_KEY,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(route.payload),
      // `manual`, never the `error` redirect mode: the Workers runtime rejects
      // that mode and throws before the subrequest is dispatched. A redirect
      // arrives here as a 3xx response and is refused as a non-ok status below.
      redirect: 'manual',
    });

    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
      return json(502, { error: 'upstream_response_too_large' });
    }
    if (!response.ok) return safeRpcError(response.status, text);

    let parsed;
    try { parsed = text ? JSON.parse(text) : null; }
    catch { return json(502, { error: 'invalid_upstream_response' }); }

    // Provider-backed operation: the RPC above was only the authorization.
    if (route.responseKind === 'provider') {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return json(502, { error: 'invalid_upstream_response' });
      return await callProvider(route, parsed, token, env, fetchImpl);
    }
    wakeAfterBookingRpc(route.rpc,token,env,ctx,fetchImpl);
    wakeAfterApprovedEmail(route,parsed,env,ctx);
    if (route.responseKind === 'single-row') {
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return json(404, { error: route.notFoundError || 'record_not_found' });
      }
      return json(200, parsed[0]);
    }
    if (route.responseKind === 'strict-first-reply') {
      if (!isFirstReplyState(parsed, route.payload.p_enquiry_id)) return json(502, { error: 'invalid_upstream_response' });
      return json(200, parsed);
    }
    if (route.responseKind === 'strict-activity-list') {
      if (!Array.isArray(parsed) || parsed.length > (route.payload.p_limit ?? 30) || !parsed.every(isActivityRow)) {
        return json(502, { error: 'invalid_upstream_response' });
      }
      return json(200, parsed);
    }
    if (route.responseKind === 'list') return json(200, Array.isArray(parsed) ? parsed : []);
    // Unified domain wrappers return jsonb: an object, an array or a scalar.
    if (route.responseKind === 'json') {
      return json(200, parsed !== null && typeof parsed === 'object' ? parsed : { result: parsed });
    }
    return json(200, parsed && typeof parsed === 'object' ? parsed : {});
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'invalid_request';
    if (reason === 'body_too_large') return json(413, { error: reason });
    if (reason === 'unsupported_media_type') return json(415, { error: reason });
    const [kind, field] = reason.split(':', 2);
    if (['unexpected_field', 'forbidden_field', 'required_field', 'invalid_field'].includes(kind)) {
      return json(400, { error: kind, field });
    }
    if (reason === 'invalid_json' || reason === 'invalid_json_object') return json(400, { error: reason });
    return json(502, { error: 'gateway_error' });
  }
}

export async function handleGptActionsRequest(request, env, fetchImpl = fetch, ctx) {
  // Cloudflare control is routed before ordinary CRM actions because Worker-code
  // deployment has a deliberately larger bounded request body. The handler does
  // not inspect non-Cloudflare bodies before falling through.
  const cloudflareControl = await handleGptCloudflareControlRequest(request.clone(), env, fetchImpl);
  if (cloudflareControl) return cloudflareControl;

  // Web Research shares the same production host guard, rate limit and no-follow
  // fetch boundary as every other GPT Action.
  const webResearch = await handleGptWebResearchRequest(request.clone(), env, fetchImpl);
  if (webResearch) return webResearch;

  // Use a clone because the extension parser may inspect a request body before
  // deciding that a path belongs to the unchanged core handler.
  const extended = await handleFullRequest(request.clone(), env, fetchImpl, ctx);
  if (extended) return extended;
  return handleCoreGptActionsRequest(request, env, fetchImpl, ctx);
}

export const __testing = Object.freeze({ configured, bearer, clientListRoute, contextRoute, handleFullRequest });
