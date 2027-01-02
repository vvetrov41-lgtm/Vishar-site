// Narrow Supabase client for the trusted Worker.
//
// This client can call only the RPCs listed below. It has no generic table
// endpoint, no query builder and no way to send arbitrary SQL - the backend key
// it carries is powerful, so the call surface is kept deliberately small.
//
// The key is never logged, never echoed in an error, and never returned to a
// caller.

import { createBackendResponseObserver } from './supabase-diagnostics.js';
import { ConfigurationError, RequestError } from './http.js';
import { statusClass } from './logging.js';

/** Existing durable intake / delivery operations plus the hosted durable intake. */
export const ALLOWED_RPCS = new Set([
  'create_trusted_enquiry_intake',
  'create_hosted_enquiry_intake',
  'mark_enquiry_file_uploaded',
  'finalize_enquiry_intake',
  'fail_enquiry_intake',
  'record_outbox_attempt',
  'resolve_outbox_route',
  'list_incomplete_intakes',
  'claim_telegram_outbox_by_id',
  'claim_telegram_outbox',
  'record_telegram_outbox_result',
  'claim_calendar_outbox',
  'record_calendar_outbox_result',
  // Issue #1596: attempt receipt and the bounded requeue after a reconnect.
  'service_record_calendar_attempt',
  'service_run_calendar_oauth_recovery',
  'service_claim_calendar_recovery_outbox',
  'claim_google_contact_outbox',
  'record_google_contact_outbox_result',
  'claim_calendar_availability_outbox',
  'record_calendar_availability_outbox_result',
  'claim_whatsapp_outbox',
  'claim_whatsapp_outbox_by_id',
  'record_whatsapp_inbound_message',
  // The same ingestion and acknowledgement with the observed provider account.
  'service_record_communication_inbound_with_account',
  // Signed inbound WhatsApp sender profile; cosmetic label only.
  'service_update_communication_participant',
  'service_record_communication_echo_with_account',
  'service_record_outbox_result_with_account',
  // A reaction with the message it was put on; same backend-only ingestion.
  'service_record_whatsapp_reaction',
  // Only the signed WhatsApp webhook may request bounded video/document caption
  // retention, under the same service-role/artist-bound RPC authorization.
  'service_record_whatsapp_media_caption',
  // Private, artist-bound audio queue. No generic media or storage access.
  'service_queue_whatsapp_audio_transcription',
  'service_claim_whatsapp_audio_transcriptions',
  'service_complete_whatsapp_audio_transcription',
  // Photos and remaining voice notes (specs/messages-media): private, leased
  // queue; the drain uploads only to the path the database accepts.
  'service_queue_communication_media',
  'service_claim_communication_media',
  'service_complete_communication_media',
  'service_stage_communication_audio',
  'record_whatsapp_message_status',
  // A reply typed in the WhatsApp Business app (Coexistence echo). Never opens
  // a conversation; idempotent on the provider message id.
  'record_communication_outbound_echo',
  'record_whatsapp_outbox_result',
  'service_begin_communication_send',
  'service_resolve_whatsapp_booking_card_payload',
  'service_resolve_whatsapp_lifecycle_payload',
  'service_claim_whatsapp_template_smoke_test',
  'service_record_whatsapp_template_smoke_result',
  'service_claim_lifecycle_whatsapp_template_targets',
  'service_record_lifecycle_whatsapp_template_status',
  'service_record_lifecycle_whatsapp_template_failure',
  // Meta-reviewed Utility candidates: provider-only maintenance, no client send.
  'service_claim_whatsapp_template_proposals',
  'service_record_whatsapp_template_proposal',
  'service_apply_whatsapp_booking_card_action',
  'service_claim_booking_card_template_targets',
  'service_record_booking_card_template_status',
  'service_claim_video_booking_template_targets',
  'service_record_video_booking_template_status',
  // Read-only Meta Coexistence evidence (enum values and Graph codes only).
  'service_claim_whatsapp_coexistence_targets',
  'service_record_whatsapp_coexistence_state',
]);

/** Read-only, aggregated and suppressed Meta funnel counts for Meta Analytics. */
export const META_FUNNEL_RPCS = new Set(['service_meta_crm_funnel']);

/** Authenticated server-to-server marketing spend cache, never public intake. */
// Separate capability: never add the M08 pair to the shared client union.
const MUSE_M08_RPCS = new Set(['service_muse_m08_admit', 'service_muse_m08_reconcile']);
export const MARKETING_CREATIVE_OBSERVATION_RPCS = new Set(['service_marketing_creative_observation_identity','service_store_marketing_creative_observations']);
export const MARKETING_SPEND_RPCS = new Set(['service_marketing_spend_identity', 'service_store_marketing_spend_snapshot', 'service_notify_marketing_spend_outage']);

/** Consent-gated attribution stays outside the pinned intake allow-list. */
export const TOUCH_ATTRIBUTION_RPCS = new Set(['service_record_enquiry_touch_attribution']);

/** Inbound review capture only; no payload reads or classifier dispatch. */
export const MUSE_META_CAPTURE_RPCS = new Set(['service_capture_muse_meta_refs']);

/** Meta Ads is deliberately separate from the legacy intake RPC surface. */
export const META_ADS_RPCS = new Set([
  'service_record_meta_attribution',
  'claim_meta_conversion_outbox',
  'record_meta_conversion_outbox_result',
]);

/** Diagnostic-only operations. No owner RPCs or general CRM mutations. */
export const META_DIAGNOSTIC_RPCS = new Set([
  'service_claim_meta_booking_diagnostic',
  'service_persist_meta_booking_diagnostic',
  'service_claim_meta_booking_diagnostic_delivery',
  'service_ack_meta_booking_diagnostic_delivery',
]);

/** Phase F-G Telegram operations. Kept separate so the legacy intake surface stays pinned. */
export const TELEGRAM_SELF_SERVICE_RPCS = new Set([
  'service_complete_telegram_link',
  'service_route_telegram_enquiry_notification',
  'service_resolve_telegram_destination',
  'service_claim_telegram_notifications',
  'service_record_telegram_notification_result',
]);

/** Derived CRM AI backend operations. Never selected by model output. */
export const CRM_AGENT_RPCS = new Set([
  'service_claim_crm_agent_jobs',
  'service_complete_client_ai_state_job',
  'service_complete_reference_image_job',
  'service_prepare_enquiry_derivative',
  'service_prepare_new_enquiry_derivative',
  'service_reserve_enquiry_derivative',
  'service_finalize_enquiry_derivative',
  'service_prepare_completed_enquiry_derivative',
  'service_reserve_completed_enquiry_derivative',
  'service_finalize_completed_enquiry_derivative',
  'service_claim_enquiry_derivative_cleanup',
  'service_confirm_enquiry_derivative_cleanup',
  'service_pick_enquiry_derivative_cleanup',
  'service_verify_enquiry_derivative_cleanup',
  'service_fail_crm_agent_job',
  'service_telegram_client_ai_digest',
  // Phase 6a bounded convergence sweep (schedules ordinary refreshes only).
  'service_converge_client_ai_briefs',
  // Phase 3: bounded classifier result for the latest client message.
  'service_record_client_reply_state',
  'service_reserve_clef_reply_shadow',
  'service_reserve_clef_reply_shadow_residual',
  'service_reserve_clef_reply_shadow_paid_v41',
  'service_record_clef_reply_shadow',
  'service_telegram_today_pulse',
]);

/** Dormant-gated transfer-proof classification queue; Worker never calls the direct record writer. */
export const TRANSFER_PROOF_RPCS = new Set([
  'service_enqueue_transfer_proof_job',
  'service_claim_transfer_proof_jobs',
  'service_complete_transfer_proof_job',
  'service_reserve_transfer_proof_inference',
  'service_defer_transfer_proof_quota',
]);

/**
 * AI run telemetry: bounded codes and counts only, fail-open. Kept apart from
 * the job RPCs so the job surfaces stay pinned.
 */
export const AI_TELEMETRY_RPCS = new Set([
  'service_record_ai_run',
  // Phase 2 deterministic-attention shadow evidence (aggregate counts only).
  'service_record_attention_shadow',
]);

/** Retention phase 1: throttled daily dry run. Audits only, never deletes. */
export const RETENTION_RPCS = new Set([
  'service_run_retention_dry_run',
]);

/**
 * Intake semantic preflight telemetry: version, status, categories, provider
 * outcome and latency only. Never enquiry text. Fail-open.
 */
export const INTAKE_PREFLIGHT_RPCS = new Set([
  'service_record_intake_preflight',
  'service_mark_intake_preflight_submitted',
]);

/** Existing generic automation engine backend surface. Never exposed to public callers. */
export const AUTOMATION_BACKEND_RPCS = new Set([
  'service_run_automation_tick',
]);

/** System-only bounded AI claims and results; never selected by model output. */
export const ENQUIRY_AI_RPCS = new Set([
  'service_claim_enquiry_ai_jobs',
  'service_complete_enquiry_ai_job',
  'service_fail_enquiry_ai_job',
  // Manual enquiry translation (20261004160000): one job by id, on a click.
  'service_claim_enquiry_translation',
  'service_complete_enquiry_translation',
  'service_fail_enquiry_translation',
]);

/** Scheduler liveness proof is separate from the automation execution surface. */
export const AUTOMATION_HEARTBEAT_RPCS = new Set([
  'service_record_automation_scheduler_heartbeat',
]);

export const LIFECYCLE_ALERT_RPCS = new Set([
  'service_sweep_lifecycle_failure_alerts',
  // Audit H-1: bounded one-shot revival of outage dead letters. Counts only.
  'service_recover_transient_dead_outbox',
  // Audit H-5: daily operator alerts for dead outbox and failed AI jobs.
  'service_sweep_operational_failure_alerts',
  'service_sweep_marketing_delivery_alerts',
  // 2026-09-30: personal reminders for clients waiting on a reply.
  'service_sweep_unanswered_client_reminders',
]);

/** Appointment client-action capability surface, kept separate from booking resolvers. */
export const APPOINTMENT_CLIENT_ACTION_RPCS = new Set([
  'service_resolve_appointment_client_action',
  'service_apply_appointment_client_action',
]);

/** Private arrival guide: one read-only resolver, separate from the action capabilities. */
export const PRIVATE_ARRIVAL_GUIDE_RPCS = new Set([
  'service_resolve_private_arrival_guide',
]);

/** Existing read-only registry/hosted public-edge lookups. */
export const READ_ONLY_RPCS = new Set([
  'resolve_booking_source_public',
  'resolve_hosted_booking_source',
]);

/** Canonical /book/{slug} lookup reuses the existing backend-only source resolver. */
export const PUBLIC_SLUG_LOOKUP_RPCS = new Set([
  'resolve_booking_source',
]);

export class SupabaseError extends Error {
  constructor(code, status) {
    // The message deliberately carries no provider body: a PostgREST error can
    // echo the submitted row, which would put client data into the logs.
    super(`supabase request failed (${statusClass(status)})`);
    this.name = 'SupabaseError';
    this.code = code;
    this.status = status;
  }
}

export function readSupabaseConfig(env) {
  const rawUrl = typeof env?.SUPABASE_URL === 'string' ? env.SUPABASE_URL.trim() : '';
  const secretKey = typeof env?.SUPABASE_SECRET_KEY === 'string' ? env.SUPABASE_SECRET_KEY.trim() : '';
  const legacyServiceRoleKey = typeof env?.SUPABASE_SERVICE_ROLE_KEY === 'string'
    ? env.SUPABASE_SERVICE_ROLE_KEY.trim()
    : '';

  if (secretKey && legacyServiceRoleKey) {
    throw new ConfigurationError(
      'supabase_key_conflict',
      'Configure one Supabase backend key, not both the secret and legacy service-role key.'
    );
  }

  if (secretKey && !secretKey.startsWith('sb_secret_')) {
    throw new ConfigurationError(
      'invalid_supabase_secret_key',
      'The Supabase secret key is not in the expected format.'
    );
  }

  if (legacyServiceRoleKey.startsWith('sb_secret_')) {
    throw new ConfigurationError(
      'supabase_secret_key_misnamed',
      'Configure a Supabase secret key through SUPABASE_SECRET_KEY.'
    );
  }

  if (!rawUrl || (!secretKey && !legacyServiceRoleKey)) {
    throw new ConfigurationError('supabase_not_configured', 'The booking system is not configured.');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new ConfigurationError(
      'invalid_supabase_url',
      'The booking database URL is not valid.'
    );
  }

  if (
    parsedUrl.protocol !== 'https:'
    || !/^[a-z0-9-]+\.supabase\.co$/i.test(parsedUrl.hostname)
    || parsedUrl.port
    || parsedUrl.username
    || parsedUrl.password
    || parsedUrl.pathname !== '/'
    || parsedUrl.search
    || parsedUrl.hash
  ) {
    throw new ConfigurationError(
      'invalid_supabase_url',
      'Configure the HTTPS project root URL from Supabase.'
    );
  }

  const url = parsedUrl.origin;
  const authHeaders = secretKey
    ? { apikey: secretKey }
    : {
        apikey: legacyServiceRoleKey,
        Authorization: `Bearer ${legacyServiceRoleKey}`,
      };

  return {
    url,
    authHeaders,
    keyKind: secretKey ? 'secret' : 'legacy_service_role',
  };
}

export function createSupabaseClient(env, fetchImpl = fetch) {
  return createScopedSupabaseClient(env, fetchImpl, 'shared');
}
export function createMuseM08SupabaseClient(env, fetchImpl = fetch) {
  return createScopedSupabaseClient(env, fetchImpl, 'muse');
}
export function createTransferProofSupabaseClient(env, fetchImpl = fetch) {
  return createScopedSupabaseClient(env, fetchImpl, 'transfer_proof');
}
function createScopedSupabaseClient(env, fetchImpl, scope) {
  const museOnly = scope === 'muse';
  const transferProofOnly = scope === 'transfer_proof';
  const { url, authHeaders, keyKind } = readSupabaseConfig(env);
  const observe = createBackendResponseObserver('shared_backend', keyKind);

  async function rpc(name, args) {
    if (
      transferProofOnly ? !TRANSFER_PROOF_RPCS.has(name)
      : museOnly ? !MUSE_M08_RPCS.has(name) : !ALLOWED_RPCS.has(name)
      && !META_ADS_RPCS.has(name)
      && !MUSE_META_CAPTURE_RPCS.has(name)
      && !META_DIAGNOSTIC_RPCS.has(name)
      && !META_FUNNEL_RPCS.has(name)
      && !MARKETING_SPEND_RPCS.has(name)
      && !MARKETING_CREATIVE_OBSERVATION_RPCS.has(name)
      && !TOUCH_ATTRIBUTION_RPCS.has(name)
      && !TELEGRAM_SELF_SERVICE_RPCS.has(name)
      && !CRM_AGENT_RPCS.has(name)
      && !AI_TELEMETRY_RPCS.has(name)
      && !RETENTION_RPCS.has(name)
      && !INTAKE_PREFLIGHT_RPCS.has(name)
      && !AUTOMATION_BACKEND_RPCS.has(name)
      && !ENQUIRY_AI_RPCS.has(name)
      && !AUTOMATION_HEARTBEAT_RPCS.has(name)
      && !LIFECYCLE_ALERT_RPCS.has(name)
      && !APPOINTMENT_CLIENT_ACTION_RPCS.has(name)
      && !PRIVATE_ARRIVAL_GUIDE_RPCS.has(name)
      && !READ_ONLY_RPCS.has(name)
      && !PUBLIC_SLUG_LOOKUP_RPCS.has(name)
    ) {
      throw new ConfigurationError('rpc_not_allowed', 'That database operation is not available.');
    }

    let diagnostics;
    const request = async (attempt) => {
      const startedAt = Date.now();
      // A service RPC can mutate data even if its acknowledgement never
      // reaches this Worker. Abort a hung request but NEVER automatically
      // retry an ambiguous outcome: the durable send-intent / database
      // idempotency contract, not a second POST, must resolve it.
      //
      // Bound the body read as well as the initial headers. An HTTP 5xx is
      // also not evidence that a side-effecting RPC was rolled back.
      const signal = AbortSignal.timeout(15000);
      let response;
      try {
        response = await fetchImpl(`${url}/rest/v1/rpc/${name}`, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(args ?? {}),
          signal,
        });
      } catch {
        // Intentionally suppress provider/network exception strings because
        // they may contain request fields or client data.
        throw new SupabaseError('database_result_unknown', 504);
      }
      diagnostics = await observe(name, response, startedAt, attempt);
      return response;
    };

    let response = await request(1);

    if (!museOnly && !response.ok && response.status === 401 && keyKind === 'secret') {
      response = await request(2);
    }

    if (!response.ok) {
      // A 4xx that is not about credentials, timeouts or throttling is the
      // database refusing this request (RPC raise, constraint, missing route).
      // Retrying cannot change the answer, so it must not be recorded as an
      // outage: audit H-1 found permanent "no destination" refusals burning
      // every retry and dead-lettering as `database_unavailable`.
      const rejected = response.status >= 400
        && response.status < 500
        && ![401, 403, 408, 429].includes(response.status);
      const error = new SupabaseError(rejected ? 'database_rejected' : 'database_unavailable', response.status);
      error.supabaseCode = diagnostics.supabase_code;
      if (rejected && diagnostics.rejection_reason === 'invalid_client_email'
          && (name === 'create_trusted_enquiry_intake' || name === 'create_hosted_enquiry_intake')) {
        error.rejectionReason = diagnostics.rejection_reason;
      }
      throw error;
    }

    try {
      return await response.json();
    } catch {
      // Successful response headers do not prove the Worker received the
      // result. Preserve uncertainty rather than silently replaying POST.
      throw new SupabaseError('database_result_unknown', 504);
    }
  }

  return { url, rpc, authHeaders, keyKind };
}

export function toRequestError(error) {
  if (error instanceof RequestError || error instanceof ConfigurationError) return error;
  if (error instanceof SupabaseError) {
    const retryable = error.status >= 500 || error.status === 429;
    return new RequestError(
      retryable ? 'database_unavailable' : 'enquiry_rejected',
      retryable
        ? 'We could not save your enquiry just now. Please try again in a moment.'
        : 'We could not save your enquiry. Please check the details and try again.',
      retryable ? 503 : 400
    );
  }
  return new RequestError('unexpected_error', 'Something went wrong. Please try again.', 500);
}
