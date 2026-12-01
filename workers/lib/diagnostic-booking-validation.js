// Shared booking validation, with a separate diagnostic boundary.
// No persistence, network, provider calls, or normal enquiry side effects.
// This module is not an authentication boundary. Only a dedicated diagnostic
// handler may invoke it after obtaining a server-authorized run record.
import { RequestError } from './http.js';
import { parseEnquiryFields, parseEnquiryFiles } from './validation.js';
import { readMetaAdsMeasurementContext } from './meta-ads.js';

export const DIAGNOSTIC_FIELD = 'diagnosticRunToken';
export const DIAGNOSTIC_EMAIL = 'meta-booking-diagnostic@example.invalid';

export function rejectDiagnosticOnOrdinaryIntake(form) {
  // Presence, not truthiness: an empty or malformed token must not downgrade
  // into a normal booking or trigger the emergency email fallback.
  if (form.has(DIAGNOSTIC_FIELD)) {
    throw new RequestError('diagnostic_route_required', 'Diagnostic submissions require the dedicated diagnostic route.', 400);
  }
}

export function applyBookingProjectRequirements(project, { hostedMode, sourceKey, origin }) {
  if (!hostedMode && project && sourceKey === 'vladimir-website' && origin === 'https://vishartattoo.com') {
    project.requiresDesignReference = true;
    project.details.imageRequirements.designReference = true;
  }
}

export async function validateDiagnosticBooking(form, authorizedRun) {
  // The record must have been claimed atomically by the server; this check is
  // only defence in depth, not a replacement for the future private registry.
  if (authorizedRun?.diagnosticOnly !== true
    || authorizedRun.sourceKey !== 'vladimir-website'
    || authorizedRun.origin !== 'https://vishartattoo.com') {
    throw new RequestError('diagnostic_run_invalid', 'Diagnostic run unavailable.', 403);
  }
  const parsed = parseEnquiryFields(form);
  if (parsed.honeypot || !parsed.project
    || parsed.idempotencyKey !== authorizedRun.eventId
    || parsed.enquiry.email !== DIAGNOSTIC_EMAIL
    || parsed.enquiry.preferredReply !== 'Email'
    || parsed.enquiry.phone || parsed.enquiry.instagram
    || form.get('preflight') === '1') {
    throw new RequestError('diagnostic_fixture_invalid', 'Use the diagnostic booking fixture.', 400);
  }
  applyBookingProjectRequirements(parsed.project, {
    hostedMode: false, sourceKey: authorizedRun.sourceKey, origin: authorizedRun.origin,
  });
  const files = await parseEnquiryFiles(form, { project: parsed.project });
  // Use the same measurement eligibility parser as ordinary intake. Reject
  // ambiguous duplicate fields, and require the exact diagnostic page.
  const measurement = form.getAll('metaAdsMeasurementConsent').length === 1
    && form.getAll('metaAdsSourceUrl').length === 1
    ? readMetaAdsMeasurementContext(form, authorizedRun.origin) : null;
  const consentGranted = measurement?.sourceUrl === 'https://vishartattoo.com/booking/';
  // Return only bounded evidence. No descriptions, contacts, filenames,
  // reference bytes, click IDs or advertising cookies survive this boundary.
  return {
    eventId: parsed.idempotencyKey,
    formSchema: parsed.enquiry.formSchema,
    consentGranted,
    files: files.map(file => ({
      mimeType: file.mime_type,
      byteSize: file.byte_size,
      role: file.intake_role,
      checksum: file.checksum,
    })),
  };
}
