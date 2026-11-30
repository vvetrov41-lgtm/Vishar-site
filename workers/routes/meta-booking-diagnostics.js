// Isolated diagnostic intake orchestration. Not wired to a public route yet.
// The injected backend adapters must be trusted, service-authorized RPCs.
// Ordinary intake, uploads, fallback email, preflight AI and business outbox
// are deliberately absent from this module.
import { DIAGNOSTIC_FIELD, validateDiagnosticBooking } from '../lib/diagnostic-booking-validation.js';
import { parseBoundedMultipartFormData, RequestError } from '../lib/http.js';

const ORIGIN = 'https://vishartattoo.com';
const TOKEN = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
function reply(status, body) {
  return Response.json(body, { status, headers: HEADERS });
}
function validClaim(run, eventId) {
  return run?.diagnosticOnly === true && run.eventId === eventId
    && run.origin === ORIGIN && run.sourceKey === 'vladimir-website'
    && UUID.test(run.artistId ?? '') && UUID.test(run.bookingSourceId ?? '')
    && /^[1-9][0-9]{5,24}$/.test(run.datasetId ?? '')
    && run.graphApiVersion === 'v26.0'
    && /^TEST[0-9]{1,20}$/.test(run.testEventCode ?? '');
}
export async function handleDiagnosticIntake(request, env, { claimRun, persistEvidence } = {}) {
  if (env?.META_BOOKING_DIAGNOSTICS_ENABLED !== 'true') return reply(404, { ok: false, code: 'not_found' });
  if (request.method !== 'POST') return reply(405, { ok: false, code: 'method_not_allowed' });
  if (request.headers.get('Origin') !== ORIGIN) return reply(403, { ok: false, code: 'origin_denied' });
  if (typeof claimRun !== 'function' || typeof persistEvidence !== 'function')
    return reply(503, { ok: false, code: 'diagnostic_unavailable' });
  if (!/^multipart\/form-data\b/i.test(request.headers.get('Content-Type') ?? ''))
    return reply(415, { ok: false, code: 'multipart_required' });
  let form;
  try { form = await parseBoundedMultipartFormData(request); }
  catch { return reply(400, { ok: false, code: 'diagnostic_invalid_form' }); }
  const tokens = form.getAll(DIAGNOSTIC_FIELD);
  const ids = form.getAll('idempotencyKey');
  if (tokens.length !== 1 || typeof tokens[0] !== 'string' || !TOKEN.test(tokens[0])
    || ids.length !== 1 || typeof ids[0] !== 'string' || !UUID.test(ids[0]))
    return reply(403, { ok: false, code: 'diagnostic_run_invalid' });
  let run;
  try { run = await claimRun({ token: tokens[0], eventId: ids[0], origin: ORIGIN }); }
  catch { return reply(403, { ok: false, code: 'diagnostic_run_invalid' }); }
  if (!validClaim(run, ids[0])) return reply(403, { ok: false, code: 'diagnostic_run_invalid' });
  let evidence;
  try { evidence = await validateDiagnosticBooking(form, run); }
  catch (error) {
    return reply(error instanceof RequestError ? error.status : 400, { ok: false, code: 'diagnostic_validation_failed' });
  }
  // Only redacted evidence reaches the database adapter. The database must
  // atomically persist it against the claimed, unexpired run. A separate
  // diagnostic delivery lease may later select consented runs; no test event
  // is dispatched here.
  let stored;
  try {
    stored = await persistEvidence({
      eventId: run.eventId, formSchema: evidence.formSchema,
      consentGranted: evidence.consentGranted, referenceCount: evidence.files.length,
    });
  } catch { return reply(503, { ok: false, code: 'diagnostic_persistence_failed' }); }
  if (stored?.eventId !== run.eventId || stored?.intakeState !== 'complete'
    || stored?.consentGranted !== evidence.consentGranted)
    return reply(503, { ok: false, code: 'diagnostic_persistence_failed' });
  // The browser must not use normal conversion handling for this response.
  // Browser test-session dispatch is a separate gate, not enabled here.
  return reply(200, {
    ok: true, diagnosticOnly: true, eventId: run.eventId,
    intakeState: 'complete', consentGranted: evidence.consentGranted,
    browserLeadAllowed: false,
  });
}
