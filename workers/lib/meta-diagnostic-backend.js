// Server-only adapter for the isolated diagnostic RPCs. Never return this
// client or its credentials to the browser. No arbitrary RPC selection.
import { createSupabaseClient } from './supabase.js';

export function createMetaDiagnosticBackend(env, fetchImpl = fetch) {
  if (env?.META_BOOKING_DIAGNOSTICS_ENABLED !== 'true') throw new Error('diagnostic_unavailable');
  const client = createSupabaseClient(env, fetchImpl);
  return Object.freeze({
    claimRun({ token, eventId, origin }) {
      return client.rpc('service_claim_meta_booking_diagnostic', {
        p_token: token, p_event_id: eventId, p_origin: origin,
      });
    },
    persistEvidence({ eventId, formSchema, consentGranted, referenceCount }) {
      return client.rpc('service_persist_meta_booking_diagnostic', {
        p_event_id: eventId, p_form_schema: formSchema,
        p_consent_granted: consentGranted, p_reference_count: referenceCount,
      });
    },
    claimDelivery(eventId) {
      return client.rpc('service_claim_meta_booking_diagnostic_delivery', { p_event_id: eventId });
    },
    acknowledgeDelivery({ eventId, leaseId, succeeded, retryable, errorCode }) {
      return client.rpc('service_ack_meta_booking_diagnostic_delivery', {
        p_event_id: eventId, p_lease_id: leaseId, p_succeeded: succeeded,
        p_retryable: retryable, p_error_code: errorCode,
      });
    },
  });
}
