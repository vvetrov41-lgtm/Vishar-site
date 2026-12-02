import test from 'node:test';
import assert from 'node:assert/strict';

import {
  META_ADS_CONFIG,
  __testing,
  readMetaAdsMeasurementContext,
} from './lib/meta-ads.js';

function form(values = {}) {
  return {
    get(name) {
      return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : null;
    },
  };
}

test('Meta measurement is disabled without explicit consent', () => {
  const context = readMetaAdsMeasurementContext(form({
    metaAdsSourceUrl: 'https://vishartattoo.com/booking/',
    metaAdsFbp: 'fb.1.1789400000000.1234567890',
  }), 'https://vishartattoo.com');
  assert.equal(context, null);
});

test('Meta measurement accepts consented first-party attribution only', () => {
  const context = readMetaAdsMeasurementContext(form({
    metaAdsMeasurementConsent: 'granted',
    metaAdsSourceUrl: 'https://vishartattoo.com/booking/?utm_source=meta#form',
    metaAdsFbp: 'fb.1.1789400000000.1234567890',
    metaAdsFbc: 'fb.1.1789400000000.ABC123',
  }), 'https://vishartattoo.com');

  assert.deepEqual(context, {
    sourceUrl: 'https://vishartattoo.com/booking/',
    fbp: 'fb.1.1789400000000.1234567890',
    fbc: 'fb.1.1789400000000.ABC123',
  });
});

test('Meta measurement rejects source-origin substitution', () => {
  const context = readMetaAdsMeasurementContext(form({
    metaAdsMeasurementConsent: 'granted',
    metaAdsSourceUrl: 'https://evil.example/booking/',
    metaAdsFbp: 'fb.1.1789400000000.1234567890',
  }), 'https://vishartattoo.com');
  assert.equal(context, null);
});

test('Meta cookie identifiers are validated but not hashed client-side', () => {
  assert.equal(
    __testing.sanitizeCookieValue('fb.1.1789400000000.1234567890'),
    'fb.1.1789400000000.1234567890',
  );
  assert.equal(__testing.sanitizeCookieValue('not a meta cookie'), '');
});

test('email normalization is deterministic and privacy-preserving hash is SHA-256', async () => {
  assert.equal(__testing.normalizeEmail('  USER@Example.COM '), 'user@example.com');
  assert.equal(
    await __testing.sha256Hex('user@example.com'),
    'b4c9a289323b21a01c3e940f150eb9b8c542587f1abfd8f0e1cc1ffc5e475514',
  );
});

test('UK phone normalization produces Meta-compatible country digits', () => {
  assert.equal(__testing.normalizePhone('07123 456 789'), '447123456789');
  assert.equal(__testing.normalizePhone('+44 7123 456 789'), '447123456789');
  assert.equal(__testing.normalizePhone('0044 7123 456 789'), '447123456789');
});

test('artist integration key resolves only its own backend secret binding', () => {
  assert.equal(
    __testing.secretBindingName('meta_ads_vladimir', 'ACCESS_TOKEN'),
    'META_ADS_VLADIMIR_ACCESS_TOKEN',
  );
  assert.equal(
    __testing.secretBindingName('meta_ads_kristina', 'ACCESS_TOKEN'),
    'META_ADS_KRISTINA_ACCESS_TOKEN',
  );
  assert.throws(() => __testing.secretBindingName('meta_ads_vladimir/../kristina', 'ACCESS_TOKEN'));
});

test('production never reads a Meta test event code', () => {
  const env = {
    VISHAR_ENVIRONMENT: 'production',
    META_ADS_VLADIMIR_TEST_EVENT_CODE: 'TEST123',
  };
  assert.equal(__testing.readTestEventCode(env, 'meta_ads_vladimir'), null);
});

test('Meta HTTP errors distinguish retryable from terminal failures', () => {
  assert.equal(__testing.classifyHttpFailure(429).retryable, true);
  assert.equal(__testing.classifyHttpFailure(503).retryable, true);
  assert.equal(__testing.classifyHttpFailure(401).retryable, false);
  assert.equal(__testing.classifyHttpFailure(403).retryable, false);
  assert.equal(__testing.classifyHttpFailure(400).retryable, false);
});

test('claimed jobs fail closed on artist/config/event mismatch', () => {
  const base = {
    outbox_id: '11111111-1111-4111-8111-111111111111',
    artist_id: '22222222-2222-4222-8222-222222222222',
    enquiry_id: '33333333-3333-4333-8333-333333333333',
    project_id: null,
    attempt_count: 0,
    max_attempts: 8,
    event_name: 'Lead',
    event_id: '44444444-4444-4444-8444-444444444444',
    event_time: 1789400000,
    integration_key: 'meta_ads_vladimir',
    dataset_id: '1729215778134902',
    graph_api_version: 'v26.0',
    event_source_url: 'https://vishartattoo.com/booking/',
    fbp: null,
    fbc: null,
    email: 'user@example.com',
    phone: null,
    job_valid: true,
  };
  assert.equal(__testing.validateClaimedJob(base).event_name, 'Lead');
  assert.throws(() => __testing.validateClaimedJob({ ...base, job_valid: false }));
  assert.throws(() => __testing.validateClaimedJob({ ...base, graph_api_version: 'v25.0' }));
  assert.throws(() => __testing.validateClaimedJob({ ...base, integration_key: 'meta_ads_kristina', job_valid: false }));
});

test('Graph API version remains pinned to audited production contract', () => {
  assert.equal(META_ADS_CONFIG.graphApiVersion, 'v26.0');
});


test('booking-host relay accepts only the owned booking landing page', () => {
  const form = {
    metaAdsMeasurementConsent: 'granted',
    metaAdsSourceUrl: 'https://booking.vishartattoo.com/?utm_source=ig#form',
    metaAdsFbp: 'fb.1.1789400000000.1234567890',
  };
  assert.deepEqual(
    readMetaAdsMeasurementContext(
      { get: (name) => form[name] ?? null },
      'https://vishartattoo.com',
    ),
    {
      sourceUrl: 'https://booking.vishartattoo.com/',
      fbp: 'fb.1.1789400000000.1234567890',
      fbc: null,
    },
  );
  assert.equal(
    readMetaAdsMeasurementContext(
      { get: (name) => ({ ...form, metaAdsSourceUrl: 'https://booking.vishartattoo.com/another-path' })[name] ?? null },
      'https://vishartattoo.com',
    ),
    null,
  );
  assert.equal(
    readMetaAdsMeasurementContext({ get: (name) => form[name] ?? null }, 'https://www.vishartattoo.com'),
    null,
  );
  assert.equal(
    readMetaAdsMeasurementContext({ get: (name) => form[name] ?? null }, 'https://evil.example'),
    null,
  );
});

import { buildMetaDiagnosticPayload } from './lib/meta-diagnostic-payload.js';

const diagnosticRoute = {
  artistId: '11111111-1111-4111-8111-111111111111',
  bookingSourceId: '22222222-2222-4222-8222-222222222222',
  datasetId: '2246231750105085',
  graphApiVersion: 'v26.0',
  sourceUrl: 'https://vishartattoo.com/booking/',
};
const diagnosticRun = {
  ...diagnosticRoute,
  eventId: '33333333-3333-4333-8333-333333333333',
  eventName: 'Lead',
  intakeState: 'complete',
  diagnosticOnly: true,
  consentGranted: true,
  issuedAt: 1796076000,
  eventTime: 1796076010,
  expiresAt: 1796076900,
  testEventCode: 'TEST12345',
};
const diagnosticNow = 1796076020;

test('diagnostic payload always has test code, shared Lead id and synthetic-only match data', async () => {
  const result = await buildMetaDiagnosticPayload({
    ...diagnosticRun, email: 'private@example.com', phone: '07123456789',
    fbp: 'fb.1.123.456', fbc: 'fb.1.123.abc', idea: 'private',
  }, diagnosticRoute, diagnosticNow);
  assert.equal(result.datasetId, diagnosticRoute.datasetId);
  assert.equal(result.body.test_event_code, 'TEST12345');
  assert.equal(result.body.data.length, 1);
  assert.equal(result.body.data[0].event_id, diagnosticRun.eventId);
  assert.equal(result.body.data[0].event_name, 'Lead');
  assert.deepEqual(Object.keys(result.body.data[0].user_data), ['em']);
  assert.deepEqual(result.body.data[0].user_data.em, [await __testing.sha256Hex('meta-booking-diagnostic@example.invalid')]);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.deepEqual(result, await buildMetaDiagnosticPayload(diagnosticRun, diagnosticRoute, diagnosticNow));
});

test('diagnostics fail closed for invalid consent, state, test code, artist, dataset and expiry', async () => {
  const invalid = [
    { consentGranted: false }, { intakeState: 'files_pending' },
    { diagnosticOnly: false }, { testEventCode: '' }, { testEventCode: 'not-a-test' },
    { datasetId: '1729215778134902' },
    { artistId: '44444444-4444-4444-8444-444444444444' },
    { bookingSourceId: '55555555-5555-4555-8555-555555555555' },
    { graphApiVersion: 'v25.0' }, { eventName: 'BookedClient' },
    { eventId: 'bad' }, { eventTime: diagnosticNow + 1 },
    { expiresAt: diagnosticNow }, { expiresAt: diagnosticRun.issuedAt + 901 },
    { sourceUrl: 'https://vishartattoo.com/booking/?token=private' },
    { sourceUrl: 'https://example.invalid/booking/' },
  ];
  for (const patch of invalid) {
    await assert.rejects(
      buildMetaDiagnosticPayload({ ...diagnosticRun, ...patch }, diagnosticRoute, diagnosticNow),
      /meta_diagnostic_run_invalid/,
      JSON.stringify(patch),
    );
  }
});

import { sendMetaBookingDiagnostic } from './lib/meta-ads.js';

const diagnosticTransportRoute = { ...diagnosticRoute, integrationKey: 'meta_ads_vladimir' };
const diagnosticEnv = {
  VISHAR_ENVIRONMENT: 'production', META_BOOKING_DIAGNOSTICS_ENABLED: 'true',
  META_DIAGNOSTIC_PROVIDER_SEND_ENABLED: 'true',
  META_DIAGNOSTIC_ISOLATED_DATASET_ID: '2246231750105085',
  META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN: 'synthetic-test-token-not-real',
  META_DIAGNOSTIC_VERIFIED_TEST_DATASET_ID: '2246231750105085',
  META_DIAGNOSTIC_VERIFIED_TEST_CODE: diagnosticRun.testEventCode,
  META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT: new Date((diagnosticNow+600)*1000).toISOString(),
  META_ADS_VLADIMIR_ACCESS_TOKEN: 'test-normal-token-must-not-be-used',
  META_ADS_VLADIMIR_TEST_EVENT_CODE: 'TEST99999',
};

test('diagnostic transport uses isolated dataset and credential with per-run test code', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, payload:JSON.parse(init.body), redirect:init.redirect});
    assert.equal(init.headers.Authorization, 'Bearer synthetic-test-token-not-real');
    return Response.json({events_received:1});
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.deepEqual(await sendMetaBookingDiagnostic(diagnosticEnv, {
      run:diagnosticRun, route:diagnosticTransportRoute, nowSeconds:diagnosticNow, fetchImpl,
    }), {delivered:true});
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0].url, 'https://graph.facebook.com/v26.0/2246231750105085/events');
  assert.equal(calls[0].redirect, 'manual');
  assert.equal(calls[0].payload.test_event_code, diagnosticRun.testEventCode);
  assert.equal(calls[0].payload.data[0].event_id, diagnosticRun.eventId);
  assert.equal(JSON.stringify(calls[0]).includes('TEST99999'), false);
});

test('diagnostic transport never calls Meta without valid test authorization and consent', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return Response.json({events_received:1}); };
  const baseline = {run:diagnosticRun, route:diagnosticTransportRoute, nowSeconds:diagnosticNow, fetchImpl};
  for (const patch of [
    {run:{...diagnosticRun,testEventCode:''}},
    {run:{...diagnosticRun,consentGranted:false}},
    {run:{...diagnosticRun,expiresAt:diagnosticNow}},
    {route:{...diagnosticTransportRoute,integrationKey:'meta_ads_kristina'}},
    {route:{...diagnosticTransportRoute,datasetId:'1729215778134902'}},
  ]) {
    await assert.rejects(sendMetaBookingDiagnostic(diagnosticEnv, {...baseline,...patch}));
  }
  await assert.rejects(sendMetaBookingDiagnostic({...diagnosticEnv,META_BOOKING_DIAGNOSTICS_ENABLED:'false'},baseline));
  for (const liveDataset of ['2163876287819749','1729215778134902']) {
    await assert.rejects(sendMetaBookingDiagnostic({...diagnosticEnv,META_DIAGNOSTIC_ISOLATED_DATASET_ID:liveDataset},{
      ...baseline,run:{...diagnosticRun,datasetId:liveDataset},route:{...diagnosticTransportRoute,datasetId:liveDataset},
    }));
  }
  await assert.rejects(sendMetaBookingDiagnostic({...diagnosticEnv,META_DIAGNOSTIC_PROVIDER_SEND_ENABLED:'false'},baseline));
  await assert.rejects(sendMetaBookingDiagnostic({...diagnosticEnv,META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN:''},baseline));
  for (const patch of [
    {META_DIAGNOSTIC_VERIFIED_TEST_DATASET_ID:'2163876287819749'},
    {META_DIAGNOSTIC_VERIFIED_TEST_CODE:'TEST99999'},
    {META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT:new Date((diagnosticNow+10)*1000).toISOString()},
    {META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT:new Date((diagnosticNow+901)*1000).toISOString()},
    {META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT:undefined},
  ]) await assert.rejects(sendMetaBookingDiagnostic({...diagnosticEnv,...patch},baseline));
  assert.equal(calls,0);
});

test('diagnostic provider acknowledgement distinguishes rejection and retryable failure', async () => {
  for (const [status, code, retryable] of [[302,'meta_request_rejected',false],[429,'meta_rate_limited',true],[503,'meta_provider_unavailable',true],[403,'meta_auth_rejected',false]]) {
    await assert.rejects(sendMetaBookingDiagnostic(diagnosticEnv, {
      run:diagnosticRun,route:diagnosticTransportRoute,nowSeconds:diagnosticNow,
      fetchImpl:async()=>new Response('{}',{status}),
    }), error=>error.code===code && error.retryable===retryable);
  }
  await assert.rejects(sendMetaBookingDiagnostic(diagnosticEnv, {
    run:diagnosticRun,route:diagnosticTransportRoute,nowSeconds:diagnosticNow,
    fetchImpl:async()=>Response.json({events_received:0}),
  }), error=>error.code==='meta_response_invalid');
});

import { processMetaBookingDiagnostic } from './lib/meta-diagnostic-delivery.js';
const diagnosticLease = {
  run: diagnosticRun, route: diagnosticTransportRoute, attempt: 1,
  leaseId: '66666666-6666-4666-8666-666666666666', leaseUntil: diagnosticNow + 30,
};
test('diagnostic delivery only acknowledges actual provider receipt', async () => {
  const acknowledgements = [];
  const result = await processMetaBookingDiagnostic(diagnosticEnv, diagnosticRun.eventId, {
    claimDelivery: async () => diagnosticLease,
    acknowledgeDelivery: async value => { acknowledgements.push(value); return true; },
    now: () => diagnosticNow,
    fetchImpl: async () => Response.json({events_received:1}),
  });
  assert.deepEqual(result, {outcome:'succeeded'});
  assert.deepEqual(acknowledgements, [{eventId:diagnosticRun.eventId, leaseId:diagnosticLease.leaseId,
    succeeded:true,retryable:false,errorCode:null}]);
});

test('diagnostic delivery preserves retryable failures and unrecorded acknowledgements', async () => {
  const acknowledgements = [];
  const adapters = {
    claimDelivery: async () => diagnosticLease,
    acknowledgeDelivery: async value => { acknowledgements.push(value); return true; },
    now: () => diagnosticNow,
    fetchImpl: async () => new Response('{}',{status:503}),
  };
  assert.deepEqual(await processMetaBookingDiagnostic(diagnosticEnv, diagnosticRun.eventId, adapters),
    {outcome:'failed',errorCode:'meta_provider_unavailable',retryable:true});
  assert.equal(acknowledgements[0].retryable,true);
  assert.deepEqual(await processMetaBookingDiagnostic(diagnosticEnv, diagnosticRun.eventId,{
    ...adapters,fetchImpl:async()=>Response.json({events_received:1}),acknowledgeDelivery:async()=>false,
  }),{outcome:'unrecorded'});
});

test('diagnostic delivery never sends for absent, expired, mismatched or exhausted leases', async () => {
  let sends=0, acks=0;
  const adapters={
    now:()=>diagnosticNow,
    fetchImpl:async()=>{sends+=1;return Response.json({events_received:1});},
    acknowledgeDelivery:async()=>{acks+=1;return true;},
  };
  for(const job of [null,{...diagnosticLease,leaseUntil:diagnosticNow},
    {...diagnosticLease,attempt:4},{...diagnosticLease,run:{...diagnosticRun,eventId:'different'}}]){
    const result=await processMetaBookingDiagnostic(diagnosticEnv,diagnosticRun.eventId,{...adapters,claimDelivery:async()=>job});
    assert.notEqual(result.outcome,'succeeded');
  }
  let claims=0;
  for(const patch of [
    {META_DIAGNOSTIC_VERIFIED_TEST_CODE:undefined},
    {META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT:new Date(diagnosticNow*1000).toISOString()},
    {META_DIAGNOSTIC_PROVIDER_SEND_ENABLED:'false'},
  ]) {
    assert.deepEqual(await processMetaBookingDiagnostic({...diagnosticEnv,...patch},diagnosticRun.eventId,{
      ...adapters,claimDelivery:async()=>{claims++;return diagnosticLease;}
    }),{outcome:'unavailable'});
  }
  assert.equal(claims,0);
  assert.deepEqual(await processMetaBookingDiagnostic(diagnosticEnv,diagnosticRun.eventId,{
    ...adapters,claimDelivery:async()=>({...diagnosticLease,run:{...diagnosticRun,testEventCode:'TEST99999'}})
  }),{outcome:'unrecorded'});
  assert.equal(sends,0);
  assert.equal(acks,0);
});

import { createMetaDiagnosticBackend } from './lib/meta-diagnostic-backend.js';
test('diagnostic backend uses exact narrow RPCs and does not expose owner or normal intake operations', async () => {
  const calls = [];
  const backendEnv = {...diagnosticEnv, SUPABASE_URL:'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY:'test-backend-key'};
  const backend = createMetaDiagnosticBackend(backendEnv, async (url, init) => {
    calls.push({name:new URL(url).pathname.split('/').pop(),args:JSON.parse(init.body)});
    return Response.json(true);
  });
  assert.equal(Object.isFrozen(backend), true);
  assert.deepEqual(Object.keys(backend).sort(), ['acknowledgeDelivery','claimDelivery','claimRun','persistEvidence']);
  const eventId = diagnosticRun.eventId;
  const leaseId = diagnosticLease.leaseId;
  await backend.claimRun({token:'a'.repeat(64),eventId,origin:'https://vishartattoo.com'});
  await backend.persistEvidence({eventId,formSchema:'enquiry-v2',consentGranted:true,referenceCount:1, email:'must-not-pass'});
  await backend.claimDelivery(eventId);
  assert.equal(await backend.acknowledgeDelivery({eventId,leaseId,succeeded:true,retryable:false,errorCode:null}),true);
  assert.deepEqual(calls,[
    {name:'service_claim_meta_booking_diagnostic',args:{p_token:'a'.repeat(64),p_event_id:eventId,p_origin:'https://vishartattoo.com'}},
    {name:'service_persist_meta_booking_diagnostic',args:{p_event_id:eventId,p_form_schema:'enquiry-v2',p_consent_granted:true,p_reference_count:1}},
    {name:'service_claim_meta_booking_diagnostic_delivery',args:{p_event_id:eventId}},
    {name:'service_ack_meta_booking_diagnostic_delivery',args:{p_event_id:eventId,p_lease_id:leaseId,p_succeeded:true,p_retryable:false,p_error_code:null}},
  ]);
  assert.throws(()=>createMetaDiagnosticBackend({...backendEnv,META_BOOKING_DIAGNOSTICS_ENABLED:'false'}));
});
