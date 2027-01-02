// Narrow Supabase client for the Instagram connector.
//
// The connector has one privileged RPC allow-list. Operator identity is not
// accepted from the browser body: the Worker verifies the supplied CRM session
// with Supabase Auth and only then passes the verified user id to the backend
// authorization RPC. Supabase Auth establishes identity only; artist membership
// and integration capability are still decided by the backend-only database authorization RPC.
//
// The allow-list is the point. A Worker that could call any RPC with the
// service secret would be a general-purpose database credential wherever it
// runs, and a bug in request routing would become privilege escalation.

const BACKEND_RPCS = new Set([
  'service_authorize_instagram_connection',
  'service_resolve_instagram_route',
  'service_set_instagram_integration',
  'service_disable_instagram_integration',
  'service_record_instagram_webhook_subscription',
  'service_list_instagram_maintenance_targets',
  'service_record_instagram_webhook_delivery',
  'service_update_communication_participant',
  'service_list_unenriched_participants',
  'record_communication_inbound_message',
  'record_communication_outbound_echo',
  'service_record_communication_inbound_with_account',
  'service_record_communication_echo_with_account',
  'service_record_outbox_result_with_account',
  // Private media queue: a photo or voice-note CDN URL, never stored on the message.
  'service_queue_communication_media',
  'service_claim_instagram_voice_recovery',
  'service_complete_instagram_voice_recovery',
  'record_communication_read_receipt',
  'claim_communication_outbox',
  'record_communication_outbox_result',
  'resolve_outbox_route',
  'service_begin_communication_send',
  'service_resolve_instagram_booking_card_payload',
  'service_resolve_instagram_booking_card_cancel_payload',
  'service_resolve_instagram_lifecycle_payload',
  'service_apply_instagram_booking_card_action',
  // Dormant Reel receipts and analytics, within this connector only.
  'service_register_reel_post',
  'service_record_reel_graduation',
  'service_delete_reel_post',
  'service_claim_reel_insights',
  'service_record_reel_insights',
  'service_list_reel_insights',
  'service_register_manual_reel_observation',
  'service_list_manual_reel_observations',
  'service_delete_manual_reel_observation',
]);

// Retained as an explicit empty surface so tests can prove no browser-scoped RPC
// remains callable through the privileged Worker adapter.
const USER_RPCS = new Set();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_TOKEN = /^[A-Za-z0-9._~-]{16,8192}$/;
const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]{16,512}$/;
// Secret bindings become HTTP header values. A prefix-only check allowed a
// pasted newline or other non-header byte to survive configuration validation,
// making fetch() throw before Supabase could log the request. Keep this
// deliberately format-focused: the live release gate separately proves the
// key belongs to the production project without ever printing it.
const SECRET_KEY = /^sb_secret_[A-Za-z0-9._~-]{16,512}$/;

export function isSupabaseSecretKey(value) {
  return typeof value === 'string' && SECRET_KEY.test(value.trim());
}

export function isSupabasePublishableKey(value) {
  return typeof value === 'string' && PUBLISHABLE_KEY.test(value.trim());
}

class InstagramSupabaseError extends Error {
  constructor(code, { status = null, pgcode = null } = {}) {
    super(code);
    this.name = 'InstagramSupabaseError';
    this.code = code;
    this.status = status;
    this.pgcode = pgcode;
  }
}

function projectOrigin(env) {
  const value = String(env?.SUPABASE_URL || '').trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new InstagramSupabaseError('instagram_supabase_url_invalid');
  }
  if (
    url.protocol !== 'https:'
    || !/^[a-z0-9]{20}\.supabase\.co$/.test(url.hostname)
    || url.pathname !== '/'
    || url.search
    || url.hash
  ) {
    throw new InstagramSupabaseError('instagram_supabase_url_invalid');
  }
  return url.origin;
}

function safeJsonResponse(response) {
  return response.json().catch(() => null);
}

async function callRpc(origin, name, args, headers, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(`${origin}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(args || {}),
      // Use the same default redirect handling as the live WhatsApp Supabase
      // client. Rejecting redirects at the Workers transport layer prevents
      // Supabase's edge from completing the request and leaves no PostgREST
      // event to diagnose.
    });
  } catch {
    throw new InstagramSupabaseError('instagram_rpc_unavailable');
  }

  const json = await safeJsonResponse(response);
  if (!response.ok) {
    const pgcode = typeof json?.code === 'string' ? json.code : null;
    throw new InstagramSupabaseError(
      pgcode === '42501' ? 'instagram_permission_denied' : 'instagram_rpc_failed',
      { status: response.status, pgcode },
    );
  }
  return json;
}

async function verifySession(origin, publishable, bearer, fetchImpl) {
  if (typeof bearer !== 'string' || !SESSION_TOKEN.test(bearer)) {
    throw new InstagramSupabaseError('instagram_session_invalid', { status: 401 });
  }

  let response;
  try {
    response = await fetchImpl(`${origin}/auth/v1/user`, {
      method: 'GET',
      headers: {
        // A CRM session is a user-scoped Auth request. Supabase's publishable
        // key selects the anonymous gateway consumer while the bearer remains
        // the authoritative user session. The backend secret is reserved for
        // the allow-listed service RPC surface below.
        apikey: publishable,
        authorization: `Bearer ${bearer}`,
        accept: 'application/json',
      },
      // Keep redirect responses observable as an upstream failure. `error`
      // turns a redirect into a rejected fetch promise and hides the actual
      // HTTP status behind a transport error in the Workers runtime.
      redirect: 'manual',
    });
  } catch {
    throw new InstagramSupabaseError('instagram_session_verification_request_failed');
  }

  const json = await safeJsonResponse(response);
  if (response.status === 401 || response.status === 403) {
    throw new InstagramSupabaseError('instagram_session_invalid', { status: 401 });
  }
  if (!response.ok) {
    throw new InstagramSupabaseError('instagram_session_verification_upstream_failed', {
      status: response.status,
    });
  }
  if (!UUID.test(json?.id || '')) {
    throw new InstagramSupabaseError('instagram_session_verification_response_invalid', {
      status: response.status,
    });
  }
  return { id: json.id };
}

export function createInstagramSupabase(env, fetchImpl = fetch) {
  const origin = projectOrigin(env);
  const secret = String(env?.SUPABASE_SECRET_KEY || '').trim();
  if (!isSupabaseSecretKey(secret)) {
    throw new InstagramSupabaseError('instagram_supabase_secret_unavailable');
  }
  const publishable = String(env?.SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!isSupabasePublishableKey(publishable)) {
    throw new InstagramSupabaseError('instagram_supabase_publishable_unavailable');
  }

  return {
    async verifyUser(bearer) {
      return verifySession(origin, publishable, bearer, fetchImpl);
    },
    async rpc(name, args) {
      if (!BACKEND_RPCS.has(name)) {
        throw new InstagramSupabaseError('instagram_backend_rpc_not_allowed');
      }
      try {
        return await callRpc(origin, name, args, { apikey: secret }, fetchImpl);
      } catch (error) {
        // Supabase occasionally answers a valid secret-key request with 401.
        // The shared client (workers/lib/supabase.js) retries that once; this
        // client did not, so one stray 401 failed Instagram maintenance and
        // marked the whole shared scheduler tick as an exception. The same
        // single retry is applied here; any other failure is not retried.
        if (error instanceof InstagramSupabaseError && error.status === 401) {
          return callRpc(origin, name, args, { apikey: secret }, fetchImpl);
        }
        throw error;
      }
    },
  };
}

export const __testing = Object.freeze({
  BACKEND_RPCS,
  USER_RPCS,
  SECRET_KEY,
  PUBLISHABLE_KEY,
  projectOrigin,
  verifySession,
  InstagramSupabaseError,
});
