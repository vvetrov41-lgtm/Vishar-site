// WhatsApp outbox drain.
//
// Structure follows the Telegram drain: bounded claim, strict validation of
// the claimed job, artist route resolution, one provider call, then a
// lease-owned acknowledgement. Delivery is at least once. If Meta accepts a
// message and the acknowledgement then fails, the lease is left to expire and
// a later attempt may resend rather than silently losing the message; that
// outcome is reported as `unrecorded` instead of being claimed as a rollback.

import { ProviderRouteError } from './provider-routing.js';
import { isReadableFamily, readableAllowed, readableBookingSendAllowed } from './readable-booking-contract.mjs';
import { createSupabaseClient } from './supabase.js';
import { sendWhatsappMessage, sendWhatsappTemplate, sendWhatsappUtilityTemplate } from './whatsapp.js';

const WHATSAPP_KIND = 'whatsapp_message';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORKER_ID = /^[a-z][a-z0-9_-]{2,127}$/;
const INTEGRATION_KEY = /^[a-z][a-z0-9_-]{2,79}$/;
const WA_ID = /^[0-9]{6,20}$/;
const DEFAULT_LEASE_SECONDS = 120;
const DEFAULT_LIMIT = 10;

export class WhatsappDrainError extends Error {
  constructor(code) {
    super('WhatsApp outbox job is unavailable');
    this.name = 'WhatsappDrainError';
    this.code = code;
  }
}

function randomWorkerId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `whatsapp-worker-${suffix}`;
}

function validateWorkerInputs(workerId, leaseSeconds) {
  if (!WORKER_ID.test(workerId ?? '')) throw new WhatsappDrainError('whatsapp_worker_id_invalid');
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 600) {
    throw new WhatsappDrainError('whatsapp_lease_invalid');
  }
}

function validateExplicitInputs(outboxId, workerId, leaseSeconds) {
  if (!UUID.test(outboxId ?? '')) throw new WhatsappDrainError('whatsapp_outbox_id_invalid');
  validateWorkerInputs(workerId, leaseSeconds);
}

function validateAutomaticInputs(workerId, limit, leaseSeconds) {
  validateWorkerInputs(workerId, leaseSeconds);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new WhatsappDrainError('whatsapp_limit_invalid');
  }
}

function validateClaimedJob(job, expectedOutboxId = null) {
  const attemptCount = Number(job?.attempt_count);
  const maxAttempts = Number(job?.max_attempts);
  const body = job?.body;
  if (
    !UUID.test(job?.outbox_id ?? '')
    || (expectedOutboxId !== null && job.outbox_id !== expectedOutboxId)
    || !UUID.test(job?.artist_id ?? '')
    || !UUID.test(job?.whatsapp_message_id ?? '')
    || !UUID.test(job?.conversation_id ?? '')
    || job?.kind !== WHATSAPP_KIND
    || !INTEGRATION_KEY.test(job?.integration_key ?? '')
    || !WA_ID.test(job?.contact_wa_id ?? '')
    || typeof body !== 'string'
    || !body.trim()
    || !Number.isInteger(attemptCount)
    || attemptCount < 0
    || !Number.isInteger(maxAttempts)
    || maxAttempts < 1
    || job?.job_valid !== true
  ) {
    throw new WhatsappDrainError('whatsapp_job_invalid');
  }
  return { ...job, attempt_count: attemptCount, max_attempts: maxAttempts };
}

/**
 * The route the database returns must agree with the job in every field that
 * decides where the message goes. A disagreement means the outbox row and the
 * integration disagree about the artist, which must never be resolved by
 * guessing.
 */
function validateWhatsappRoute(route, job) {
  if (
    route?.outbox_id !== job.outbox_id
    || route?.artist_id !== job.artist_id
    || route?.kind !== WHATSAPP_KIND
    || route?.integration_type !== 'whatsapp'
    || route?.provider !== 'meta_cloud_api'
    || route?.integration_key !== job.integration_key
  ) {
    throw new ProviderRouteError('provider_route_invalid');
  }
  return route;
}

function firstRow(value) {
  return Array.isArray(value) ? value[0] : value;
}

function validateBookingTemplatePayload(payload, job) {
  if (!payload || payload.is_booking_card !== true) return null;
  if (
    payload.communication_message_id !== job.whatsapp_message_id
    || payload.artist_id !== job.artist_id
    || typeof payload.delivery_allowed !== 'boolean'
    || !UUID.test(payload.booking_card_id ?? '')
    || !Array.isArray(payload.body_parameters)
    || typeof payload.template_name !== 'string'
    || typeof payload.template_language !== 'string'
    || typeof payload.location_name !== 'string'
    || typeof payload.location_address !== 'string'
    || !Number.isFinite(Number(payload.location_latitude))
    || !Number.isFinite(Number(payload.location_longitude))
    || typeof payload.confirm_payload !== 'string'
    || typeof payload.reschedule_payload !== 'string'
  ) {
    throw new WhatsappDrainError('whatsapp_booking_card_payload_invalid');
  }
  if (isReadableFamily(payload.template_name) && !readableAllowed(payload.template_name,payload.template_language,job.artist_id,payload.body_parameters)) {
    throw new WhatsappDrainError('whatsapp_booking_card_payload_invalid');
  }
  return {
    ...(isReadableFamily(payload.template_name)?{
      readableApproval: payload.readable_approval,
      readableOptIn: payload.readable_opt_in,
    }:{}),
    templateName: payload.template_name,
    language: payload.template_language,
    bodyParameters: payload.body_parameters,
    location: {
      name: payload.location_name,
      address: payload.location_address,
      latitude: Number(payload.location_latitude),
      longitude: Number(payload.location_longitude),
    },
    quickReplies: [payload.confirm_payload, payload.reschedule_payload],
    deliveryAllowed: payload.delivery_allowed,
  };
}

const LIFECYCLE_PURPOSES = new Set([
  'session_reminder_72h', 'session_reminder_24h',
  'post_session_aftercare', 'post_session_checkin',
  'consultation_reminder',
  // Artist-initiated healing question (specs/google-review-request): exactly
  // one approved template with one body parameter, the client's first name.
  'healing_check',
]);
function validateLifecycleTemplatePayload(payload, job) {
  if (!payload || payload.is_lifecycle !== true) return null;
  const reviewedActionSpec = ({
    vishar_lifecycle_consultation_v3: { purpose: 'consultation_reminder', body: 3, actions: 2 },
    vishar_lifecycle_consultation_v4: { purpose: 'consultation_reminder', body: 3, actions: 2 },
    vishar_lifecycle_reminder_72h_v3: { purpose: 'session_reminder_72h', body: 2, actions: 2 },
    vishar_lifecycle_reminder_72h_v5: { purpose: 'session_reminder_72h', body: 2, actions: 2 },
    vishar_lifecycle_reminder_24h_v3: { purpose: 'session_reminder_24h', body: 2, actions: 1 },
    vishar_lifecycle_reminder_24h_v4: { purpose: 'session_reminder_24h', body: 2, actions: 1 },
    vishar_lifecycle_reminder_24h_v5: { purpose: 'session_reminder_24h', body: 2, actions: 1 },
    vishar_lifecycle_consultation_v5: { purpose: 'consultation_reminder', body: 3, actions: 1 },
    vishar_lifecycle_consultation_v6: { purpose: 'consultation_reminder', body: 3, actions: 1 },
    vishar_lifecycle_consultation_v7: { purpose: 'consultation_reminder', body: 3, actions: 1 },
    vishar_lifecycle_consultation_video_v1: { purpose: 'consultation_reminder', body: 3, actions: 1 },
    vishar_lifecycle_consultation_video_v2: { purpose: 'consultation_reminder', body: 3, actions: 1 },
  })[payload.template_name] ?? null;
  if (payload.communication_message_id !== job.whatsapp_message_id
      || payload.artist_id !== job.artist_id
      || typeof payload.delivery_allowed !== 'boolean'
      || isReadableFamily(payload.template_name)
      || !LIFECYCLE_PURPOSES.has(payload.purpose)
      || typeof payload.template_name !== 'string'
      || !/^[a-z0-9_]{1,512}$/.test(payload.template_name)
      || typeof payload.template_language !== 'string'
      || !/^[a-z]{2}(?:_[A-Z]{2})?$/.test(payload.template_language)
      || !Array.isArray(payload.body_parameters)
      || payload.body_parameters.length < 1 || payload.body_parameters.length > 10
      || payload.body_parameters.some((v) =>
        typeof v !== 'string' || !v.trim() || v.length > 1024)
      || ((payload.purpose === 'healing_check')
        !== (payload.template_name === 'vishar_healing_check_v1'))
      || (payload.purpose === 'healing_check' && payload.body_parameters.length !== 1)
      || (reviewedActionSpec && (
        payload.purpose !== reviewedActionSpec.purpose
        || payload.body_parameters.length !== reviewedActionSpec.body + reviewedActionSpec.actions
        || payload.body_parameters.slice(reviewedActionSpec.body).some(
          x => !/^booking_action:[0-9a-f]{64}$/.test(x))
        || new Set(payload.body_parameters.slice(reviewedActionSpec.body)).size
          !== reviewedActionSpec.actions))) {
    throw new WhatsappDrainError('whatsapp_lifecycle_payload_invalid');
  }
  return {
    purpose: payload.purpose,
    templateName: payload.template_name,
    language: payload.template_language,
    bodyParameters: payload.body_parameters,
    deliveryAllowed: payload.delivery_allowed,
  };
}

function safeErrorCode(error) {
  const code = error instanceof WhatsappDrainError || error instanceof ProviderRouteError
    ? error.code
    : error?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(code)
    ? code
    : 'whatsapp_connector_error';
}

async function recordResult(supabase, outboxId, workerId, succeeded, {
  providerMessageId = null,
  errorCode = null,
} = {}) {
  return supabase.rpc('record_whatsapp_outbox_result', {
    p_outbox_id: outboxId,
    p_worker_id: workerId,
    p_succeeded: succeeded,
    p_provider_message_id: succeeded ? providerMessageId : null,
    p_error_code: succeeded ? null : errorCode,
  });
}

async function recordFailure(supabase, outboxId, workerId, errorCode) {
  try {
    await recordResult(supabase, outboxId, workerId, false, { errorCode });
    return { outcome: 'failed', errorCode };
  } catch {
    return { outcome: 'unrecorded', errorCode };
  }
}

export async function processClaimedWhatsappJob(env, {
  supabase,
  claimedJob,
  workerId,
  expectedOutboxId = null,
  fetchImpl = fetch,
}) {
  let job;
  try {
    job = validateClaimedJob(claimedJob, expectedOutboxId);
  } catch (error) {
    const errorCode = safeErrorCode(error);
    if (!UUID.test(claimedJob?.outbox_id ?? '')) {
      return { outcome: 'unrecorded', errorCode };
    }
    return recordFailure(supabase, claimedJob.outbox_id, workerId, errorCode);
  }

  let delivery;
  try {
    const resolved = await supabase.rpc('resolve_outbox_route', {
      p_outbox_id: job.outbox_id,
    });
    const route = validateWhatsappRoute(firstRow(resolved), job);

    // A lifecycle Utility notification is a first-class template. Resolve it
    // before the booking-card resolver, which otherwise treats any template
    // communication message as an invalid booking card.
    const lifecycleRows = await supabase.rpc('service_resolve_whatsapp_lifecycle_payload', {
      p_outbox_id: job.outbox_id,
      p_worker_id: workerId,
    });
    const lifecycleList = Array.isArray(lifecycleRows) ? lifecycleRows
      : lifecycleRows == null ? [] : [lifecycleRows];
    if (lifecycleList.length !== 1) {
      throw new WhatsappDrainError('whatsapp_lifecycle_resolution_invalid');
    }
    const lifecycleEnvelope = lifecycleList[0];
    const lifecycleTemplate = validateLifecycleTemplatePayload(lifecycleEnvelope, job);
    if (lifecycleEnvelope?.is_lifecycle === true && !lifecycleTemplate) {
      throw new WhatsappDrainError('whatsapp_lifecycle_payload_invalid');
    }
    if (lifecycleTemplate && !lifecycleTemplate.deliveryAllowed) {
      return recordFailure(supabase, job.outbox_id, workerId, 'whatsapp_lifecycle_obsolete');
    }
    let bookingTemplate = null;
    if (!lifecycleTemplate) {
      const payloadRows = await supabase.rpc('service_resolve_whatsapp_booking_card_payload', {
        p_outbox_id: job.outbox_id,
        p_worker_id: workerId,
      });
      const payloadList = Array.isArray(payloadRows)
        ? payloadRows
        : payloadRows == null
          ? []
          : [payloadRows];
      if (payloadList.length !== 1) {
        throw new WhatsappDrainError('whatsapp_booking_card_resolution_invalid');
      }
      const payloadEnvelope = payloadList[0];
      bookingTemplate = validateBookingTemplatePayload(payloadEnvelope, job);
      if (payloadEnvelope?.is_booking_card === true && !bookingTemplate) {
        throw new WhatsappDrainError('whatsapp_booking_card_payload_invalid');
      }
      if (bookingTemplate && bookingTemplate.deliveryAllowed !== true) {
        return recordFailure(supabase, job.outbox_id, workerId, 'whatsapp_booking_card_obsolete');
      }

    }

    // Reject v5 before durable intent unless both the deployment flag and
    // private, account-bound resolver evidence permit this exact template.
    if (bookingTemplate && isReadableFamily(bookingTemplate.templateName)
        && !readableBookingSendAllowed(env,route,bookingTemplate)) {
      return recordFailure(supabase,job.outbox_id,workerId,'whatsapp_booking_card_obsolete');
    }

    // Durable send intent (audit M-2). A job that already carries one came
    // back without a recorded result: the client may have the message, so it
    // is dead-lettered for the owner instead of being sent a second time.
    const intent = firstRow(await supabase.rpc('service_begin_communication_send', {
      p_outbox_id: job.outbox_id,
      p_worker_id: workerId,
    }));
    if (intent?.proceed !== true) {
      const readableIneligible=bookingTemplate && isReadableFamily(bookingTemplate.templateName)
        && intent?.proceed===false && intent?.reason==='readable_booking_ineligible';
      return recordFailure(supabase, job.outbox_id, workerId,
        readableIneligible?'whatsapp_readable_preflight_refused':'communication_send_result_unknown');
    }

    delivery = lifecycleTemplate
      ? await sendWhatsappUtilityTemplate(
        env,
        route,
        {
          to: job.contact_wa_id,
          purpose: lifecycleTemplate.purpose,
          templateName: lifecycleTemplate.templateName,
          language: lifecycleTemplate.language,
          bodyParameters: lifecycleTemplate.bodyParameters,
        },
        fetchImpl
      )
      : bookingTemplate
        ? await sendWhatsappTemplate(
        env,
        route,
        {
          to: job.contact_wa_id,
          templateName: bookingTemplate.templateName,
          language: bookingTemplate.language,
          bodyParameters: bookingTemplate.bodyParameters,
          location: bookingTemplate.location,
          quickReplies: bookingTemplate.quickReplies,
          readableApproval: bookingTemplate.readableApproval,
          readableOptIn: bookingTemplate.readableOptIn,
          readableIntentDeadline: intent.readable_approval_deadline,
          readableIntentAuthority: intent.readable_authority,
        },
        fetchImpl
      )
      : await sendWhatsappMessage(
        env,
        route,
        { to: job.contact_wa_id, body: job.body },
        fetchImpl
      );
  } catch (error) {
    return recordFailure(supabase, job.outbox_id, workerId, safeErrorCode(error));
  }

  if (!delivery.delivered) {
    if (Number.isInteger(delivery.metaErrorCode)
        && delivery.metaErrorCode > 0 && delivery.metaErrorCode <= 999999) {
      console.warn('whatsapp provider refusal', JSON.stringify({
        code: delivery.errorCode,
        meta_code: delivery.metaErrorCode,
        http_class: delivery.statusClass,
      }));
    }
    return recordFailure(
      supabase,
      job.outbox_id,
      workerId,
      safeErrorCode({ code: delivery.errorCode })
    );
  }

  try {
    await recordResult(supabase, job.outbox_id, workerId, true, {
      providerMessageId: delivery.providerMessageId,
    });
    return { outcome: 'succeeded' };
  } catch {
    // Meta has already accepted the message. The send intent recorded above
    // makes the next claim dead-letter the job for the owner instead of
    // sending the client a duplicate.
    return { outcome: 'unrecorded', errorCode: 'whatsapp_acknowledgement_failed' };
  }
}

export async function drainWhatsappOutboxById(env, {
  outboxId,
  workerId = randomWorkerId(),
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  fetchImpl = fetch,
} = {}) {
  validateExplicitInputs(outboxId, workerId, leaseSeconds);
  const supabase = createSupabaseClient(env, fetchImpl);
  const claimedRows = await supabase.rpc('claim_whatsapp_outbox_by_id', {
    p_outbox_id: outboxId,
    p_worker_id: workerId,
    p_lease_seconds: leaseSeconds,
  });

  const rows = Array.isArray(claimedRows)
    ? claimedRows
    : claimedRows == null
      ? []
      : [claimedRows];
  if (rows.length === 0) {
    return { claimed: false, outboxId, outcome: 'not_claimed' };
  }
  if (rows.length !== 1) {
    throw new WhatsappDrainError('whatsapp_claim_invalid');
  }

  const processed = await processClaimedWhatsappJob(env, {
    supabase,
    claimedJob: rows[0],
    workerId,
    expectedOutboxId: outboxId,
    fetchImpl,
  });
  return { claimed: true, outboxId, ...processed };
}

export async function drainWhatsappOutbox(env, {
  workerId = randomWorkerId(),
  limit = DEFAULT_LIMIT,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  fetchImpl = fetch,
} = {}) {
  validateAutomaticInputs(workerId, limit, leaseSeconds);
  const supabase = createSupabaseClient(env, fetchImpl);
  const claimed = await supabase.rpc('claim_whatsapp_outbox', {
    p_worker_id: workerId,
    p_limit: limit,
    p_lease_seconds: leaseSeconds,
  });
  const rows = Array.isArray(claimed)
    ? claimed
    : claimed == null
      ? []
      : [claimed];
  if (rows.length > limit) {
    throw new WhatsappDrainError('whatsapp_claim_invalid');
  }

  const aggregate = { claimed: rows.length, succeeded: 0, failed: 0, unrecorded: 0 };
  for (const claimedJob of rows) {
    const processed = await processClaimedWhatsappJob(env, {
      supabase,
      claimedJob,
      workerId,
      fetchImpl,
    });
    aggregate[processed.outcome] += 1;
  }
  return aggregate;
}

export const __testing = {
  WHATSAPP_KIND,
  safeErrorCode,
  validateAutomaticInputs,
  validateClaimedJob,
  validateExplicitInputs,
  validateWhatsappRoute,
  validateBookingTemplatePayload,
};
