// Pure test-only payload contract. Not an authorization or persistence boundary.
// Future callers must load the run and routing from an atomically claimed,
// owner-authorized private record. Never pass browser-provided objects here.
// No network, credentials, real contacts, attribution cookies or normal outbox writes.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATASET = /^[1-9][0-9]{5,24}$/;
const TEST_CODE = /^TEST[0-9]{1,20}$/;
const SYNTHETIC_EMAIL = 'meta-booking-diagnostic@example.invalid';
const MAX_RUN_SECONDS = 900;

function fail() {
  throw new Error('meta_diagnostic_run_invalid');
}

function canonicalSource(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) fail();
    return url.href;
  } catch { return fail(); }
}

export async function buildMetaDiagnosticPayload(run, route, nowSeconds) {
  if (!run || !route
    || !Number.isSafeInteger(nowSeconds)
    || !UUID.test(run.eventId ?? '')
    || !UUID.test(run.artistId ?? '')
    || !UUID.test(run.bookingSourceId ?? '')
    || run.artistId !== route.artistId
    || run.bookingSourceId !== route.bookingSourceId
    || !DATASET.test(run.datasetId ?? '')
    || run.datasetId !== route.datasetId
    || run.graphApiVersion !== 'v26.0'
    || route.graphApiVersion !== run.graphApiVersion
    || !TEST_CODE.test(run.testEventCode ?? '')
    || run.eventName !== 'Lead'
    || run.intakeState !== 'complete'
    || run.diagnosticOnly !== true
    || run.consentGranted !== true
    || !Number.isSafeInteger(run.issuedAt)
    || !Number.isSafeInteger(run.eventTime)
    || !Number.isSafeInteger(run.expiresAt)
    || run.issuedAt < 1500000000
    || run.eventTime < run.issuedAt
    || run.eventTime > nowSeconds
    || run.expiresAt <= nowSeconds
    || run.expiresAt - run.issuedAt > MAX_RUN_SECONDS
    || canonicalSource(run.sourceUrl) !== canonicalSource(route.sourceUrl)) fail();

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(SYNTHETIC_EMAIL));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return {
    datasetId: route.datasetId,
    graphApiVersion: route.graphApiVersion,
    body: {
      test_event_code: run.testEventCode,
      data: [{
        event_name: 'Lead',
        event_id: run.eventId,
        event_time: run.eventTime,
        action_source: 'website',
        event_source_url: canonicalSource(route.sourceUrl),
        user_data: { em: [hash] },
      }],
    },
  };
}
