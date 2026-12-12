// WhatsApp outbox drain tests.
//
// Meta is mocked at the transport boundary: one injected `fetchImpl` answers
// both Supabase RPCs and graph.facebook.com, records every call, and throws on
// any URL the drain was not supposed to touch. No network request is made and
// no credential exists — the fixtures are obviously-synthetic strings.

import assert from 'node:assert/strict';
import { sendWhatsappTemplate, sendWhatsappUtilityTemplate } from '../workers/lib/whatsapp.js';
import { bindingNameFor } from '../workers/lib/provider-routing.js';
import {
  drainWhatsappOutbox,
  drainWhatsappOutboxById,
  __testing,
} from '../workers/lib/whatsapp-drain.js';

let passes = 0;
let failures = 0;

async function test(name, run) {
  try {
    await run();
    passes += 1;
  } catch (error) {
    failures += 1;
    console.error(`FAIL: ${name}`);
    console.error(error);
  }
}

const VLADIMIR_KEY = 'vladimir-production';
const KRISTINA_KEY = 'kristina-production';

const vladimirPhoneNumberId = '100000000000001';
const vladimirToken = 'unit-test-vladimir-access-token';
const kristinaPhoneNumberId = '100000000000002';
const kristinaToken = 'unit-test-kristina-access-token';

const env = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'unit-test-service-role',
  [bindingNameFor('whatsapp', VLADIMIR_KEY)]: JSON.stringify({
    phoneNumberId: vladimirPhoneNumberId,
    accessToken: vladimirToken,
    wabaId: 'unit-test-vladimir-waba',
    appSecret: 'unit-test-vladimir-app-secret',
  }),
  [bindingNameFor('whatsapp', KRISTINA_KEY)]: JSON.stringify({
    phoneNumberId: kristinaPhoneNumberId,
    accessToken: kristinaToken,
    wabaId: 'unit-test-kristina-waba',
    appSecret: 'unit-test-kristina-app-secret',
  }),
};

const VLADIMIR_OUTBOX = '9e111111-1111-4111-8111-111111111111';
const KRISTINA_OUTBOX = '9e222222-2222-4222-8222-222222222222';

function claimedJob(overrides = {}) {
  return {
    outbox_id: VLADIMIR_OUTBOX,
    artist_id: 'a1111111-1111-4111-8111-111111111111',
    kind: 'whatsapp_message',
    whatsapp_message_id: '9d111111-1111-4111-8111-111111111111',
    conversation_id: '9c111111-1111-4111-8111-111111111111',
    integration_key: VLADIMIR_KEY,
    contact_wa_id: '447700900001',
    body: 'Thanks for getting in touch about your sleeve.',
    attempt_count: 0,
    max_attempts: 8,
    job_valid: true,
    ...overrides,
  };
}

function route(overrides = {}) {
  return {
    outbox_id: VLADIMIR_OUTBOX,
    artist_id: 'a1111111-1111-4111-8111-111111111111',
    kind: 'whatsapp_message',
    integration_type: 'whatsapp',
    provider: 'meta_cloud_api',
    integration_key: VLADIMIR_KEY,
    external_account_label: 'Synthetic Vladimir WhatsApp',
    configuration: { coexistence: true },
    ...overrides,
  };
}

const kristinaJob = claimedJob({
  outbox_id: KRISTINA_OUTBOX,
  artist_id: 'a2222222-2222-4222-8222-222222222222',
  whatsapp_message_id: '9d222222-2222-4222-8222-222222222222',
  conversation_id: '9c222222-2222-4222-8222-222222222222',
  integration_key: KRISTINA_KEY,
  contact_wa_id: '447700900002',
});
const kristinaRoute = route({
  outbox_id: KRISTINA_OUTBOX,
  artist_id: 'a2222222-2222-4222-8222-222222222222',
  integration_key: KRISTINA_KEY,
  external_account_label: 'Synthetic Kristina WhatsApp',
});

function makeFetch({
  claim = [claimedJob()],
  automaticClaim = claim,
  resolvedRoute = [route()],
  routesByOutbox = {},
  bookingPayloadsByOutbox = {},
  lifecyclePayloadsByOutbox = {},
  graphStatus = 200,
  graphBody = { messages: [{ id: 'wamid.SYNTHETICSEND0001' }] },
  acknowledgementStatus = 200,
  sendIntent = { proceed: true },
} = {}) {
  const rpcCalls = [];
  const graphCalls = [];
  const sequence = [];
  const fetchImpl = async (url, init = {}) => {
    const value = String(url);
    if (value.includes('/rest/v1/rpc/')) {
      const name = value.split('/').pop();
      const args = JSON.parse(init.body || '{}');
      rpcCalls.push({ name, args });
      sequence.push(name);
      if (name === 'service_begin_communication_send') return Response.json(sendIntent);
      if (name === 'claim_whatsapp_outbox_by_id') return Response.json(claim);
      if (name === 'claim_whatsapp_outbox') return Response.json(automaticClaim);
      if (name === 'resolve_outbox_route') {
        return Response.json(routesByOutbox[args.p_outbox_id] ?? resolvedRoute);
      }
      if (name === 'service_resolve_whatsapp_lifecycle_payload') {
        if (Object.prototype.hasOwnProperty.call(lifecyclePayloadsByOutbox, args.p_outbox_id)) {
          return Response.json(lifecyclePayloadsByOutbox[args.p_outbox_id]);
        }
        const job = [...automaticClaim, ...claim].find((entry) => entry?.outbox_id === args.p_outbox_id);
        return Response.json([{
          is_lifecycle: false, communication_message_id: job?.whatsapp_message_id ?? null,
          artist_id: job?.artist_id ?? null, template_name: null, template_language: null,
          purpose: null, body_parameters: null, delivery_allowed: false,
        }]);
      }
      if (name === 'service_resolve_whatsapp_booking_card_payload') {
        if (Object.prototype.hasOwnProperty.call(bookingPayloadsByOutbox, args.p_outbox_id)) {
          return Response.json(bookingPayloadsByOutbox[args.p_outbox_id]);
        }
        const job = [...automaticClaim, ...claim].find((entry) => entry?.outbox_id === args.p_outbox_id);
        return Response.json([{
          is_booking_card: false,
          booking_card_id: null,
          communication_message_id: job?.whatsapp_message_id ?? null,
          artist_id: job?.artist_id ?? null,
          delivery_allowed: true,
        }]);
      }
      if (name === 'record_whatsapp_outbox_result') {
        return Response.json({
          outbox_id: args.p_outbox_id,
          status: args.p_succeeded ? 'succeeded' : 'failed',
        }, { status: acknowledgementStatus });
      }
      throw new Error(`unexpected RPC ${name}`);
    }
    if (value.startsWith('https://graph.facebook.com/')) {
      sequence.push('graph');
      graphCalls.push({
        url: value,
        authorization: init.headers?.Authorization,
        body: JSON.parse(init.body || '{}'),
      });
      return Response.json(graphBody, { status: graphStatus });
    }
    throw new Error(`unexpected URL ${value}`);
  };
  return { fetchImpl, rpcCalls, graphCalls, sequence };
}

await test('a successful send acknowledges with the provider message id', async () => {
  const { fetchImpl, rpcCalls, graphCalls } = makeFetch();
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });

  assert.deepEqual(result, { claimed: true, outboxId: VLADIMIR_OUTBOX, outcome: 'succeeded' });
  assert.equal(graphCalls.length, 1);
  assert.equal(
    graphCalls[0].url,
    `https://graph.facebook.com/v25.0/${vladimirPhoneNumberId}/messages`
  );
  assert.equal(graphCalls[0].body.messaging_product, 'whatsapp');
  assert.equal(graphCalls[0].body.to, '447700900001');
  assert.equal(graphCalls[0].body.text.body, 'Thanks for getting in touch about your sleeve.');
  assert.equal(graphCalls[0].body.text.preview_url, false);

  const ack = rpcCalls.find((call) => call.name === 'record_whatsapp_outbox_result');
  assert.equal(ack.args.p_succeeded, true);
  assert.equal(ack.args.p_provider_message_id, 'wamid.SYNTHETICSEND0001');
  assert.equal(ack.args.p_error_code, null);
});

await test('a booking card uses an approved template with location and exactly two quick replies', async () => {
  const confirmPayload = `booking_action:${'a'.repeat(64)}`;
  const reschedulePayload = `booking_action:${'b'.repeat(64)}`;
  const { fetchImpl, rpcCalls, graphCalls } = makeFetch({
    bookingPayloadsByOutbox: {
      [VLADIMIR_OUTBOX]: [{
        is_booking_card: true,
        booking_card_id: '8b111111-1111-4111-8111-111111111111',
        communication_message_id: '9d111111-1111-4111-8111-111111111111',
        artist_id: 'a1111111-1111-4111-8111-111111111111',
        template_name: 'booking_card_tattoo_v1',
        template_language: 'en_GB',
        body_parameters: ['James', 'Vladimir', '10 November 2026', '10:00', '£250', '£730'],
        location_name: 'Synthetic Studio',
        location_address: '1 Synthetic Street, London',
        location_latitude: 51.500001,
        location_longitude: -0.100001,
        confirm_payload: confirmPayload,
        reschedule_payload: reschedulePayload,
        delivery_allowed: true,
      }],
    },
  });

  const result = await drainWhatsappOutboxById(env, {
    outboxId: VLADIMIR_OUTBOX,
    fetchImpl,
  });

  assert.equal(result.outcome, 'succeeded');
  assert.equal(graphCalls.length, 1);
  const sent = graphCalls[0].body;
  assert.equal(sent.type, 'template');
  assert.equal(sent.template.name, 'booking_card_tattoo_v1');
  assert.equal(sent.template.language.code, 'en_GB');
  assert.deepEqual(sent.template.components[0], {
    type: 'header',
    parameters: [{
      type: 'location',
      location: {
        latitude: 51.500001,
        longitude: -0.100001,
        name: 'Synthetic Studio',
        address: '1 Synthetic Street, London',
      },
    }],
  });
  assert.deepEqual(
    sent.template.components[1].parameters.map((parameter) => parameter.text),
    ['James', 'Vladimir', '10 November 2026', '10:00', '£250', '£730']
  );
  assert.equal(sent.template.components[2].sub_type, 'quick_reply');
  assert.equal(sent.template.components[2].index, '0');
  assert.equal(sent.template.components[2].parameters[0].payload, confirmPayload);
  assert.equal(sent.template.components[3].sub_type, 'quick_reply');
  assert.equal(sent.template.components[3].index, '1');
  assert.equal(sent.template.components[3].parameters[0].payload, reschedulePayload);

  const resolver = rpcCalls.find((call) => call.name === 'service_resolve_whatsapp_booking_card_payload');
  assert.equal(resolver.args.p_outbox_id, VLADIMIR_OUTBOX);
  assert.match(resolver.args.p_worker_id, /^whatsapp-worker-/);

  const serialisedResult = JSON.stringify(result);
  assert.equal(serialisedResult.includes(confirmPayload), false);
  assert.equal(serialisedResult.includes(reschedulePayload), false);
});

await test('an obsolete booking card fails before durable send intent or Meta contact', async () => {
  const { fetchImpl, rpcCalls, graphCalls } = makeFetch({
    bookingPayloadsByOutbox: {
      [VLADIMIR_OUTBOX]: [{
        is_booking_card: true,
        booking_card_id: '8b111111-1111-4111-8111-111111111111',
        communication_message_id: '9d111111-1111-4111-8111-111111111111',
        artist_id: 'a1111111-1111-4111-8111-111111111111',
        template_name: 'booking_card_tattoo_v1',
        template_language: 'en_GB',
        body_parameters: ['James'],
        location_name: 'Synthetic Studio',
        location_address: '1 Synthetic Street, London',
        location_latitude: 51.5,
        location_longitude: -0.1,
        confirm_payload: `booking_action:${'a'.repeat(64)}`,
        reschedule_payload: `booking_action:${'b'.repeat(64)}`,
        delivery_allowed: false,
      }],
    },
  });

  const result = await drainWhatsappOutboxById(env, {
    outboxId: VLADIMIR_OUTBOX,
    fetchImpl,
  });

  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'whatsapp_booking_card_obsolete');
  assert.equal(graphCalls.length, 0);
  assert.equal(rpcCalls.some((call) => call.name === 'service_begin_communication_send'), false);
});

await test('each artist sends through their own Meta phone number and token', async () => {
  const { fetchImpl, graphCalls } = makeFetch({
    automaticClaim: [claimedJob(), kristinaJob],
    routesByOutbox: {
      [VLADIMIR_OUTBOX]: [route()],
      [KRISTINA_OUTBOX]: [kristinaRoute],
    },
  });
  const result = await drainWhatsappOutbox(env, { fetchImpl });

  assert.deepEqual(result, { claimed: 2, succeeded: 2, failed: 0, unrecorded: 0 });
  assert.equal(graphCalls.length, 2);
  assert.ok(graphCalls[0].url.includes(vladimirPhoneNumberId));
  assert.equal(graphCalls[0].authorization, `Bearer ${vladimirToken}`);
  assert.ok(graphCalls[1].url.includes(kristinaPhoneNumberId));
  assert.equal(graphCalls[1].authorization, `Bearer ${kristinaToken}`);
  // Neither artist's credential may appear on the other's request.
  assert.ok(!graphCalls[0].url.includes(kristinaPhoneNumberId));
  assert.ok(!graphCalls[1].url.includes(vladimirPhoneNumberId));
});

await test('a missing artist binding fails closed without contacting Meta', async () => {
  const kristinaOnlyEnv = {
    SUPABASE_URL: env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
    [bindingNameFor('whatsapp', KRISTINA_KEY)]: env[bindingNameFor('whatsapp', KRISTINA_KEY)],
  };
  const { fetchImpl, rpcCalls, graphCalls } = makeFetch();
  const result = await drainWhatsappOutboxById(kristinaOnlyEnv, {
    outboxId: VLADIMIR_OUTBOX,
    fetchImpl,
  });

  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'provider_binding_missing');
  assert.equal(graphCalls.length, 0, 'no provider call may be attempted without a binding');
  const ack = rpcCalls.find((call) => call.name === 'record_whatsapp_outbox_result');
  assert.equal(ack.args.p_succeeded, false);
  assert.equal(ack.args.p_error_code, 'provider_binding_missing');
});

await test('a route naming a different artist is refused', async () => {
  const { fetchImpl, graphCalls } = makeFetch({
    resolvedRoute: [route({ artist_id: 'a2222222-2222-4222-8222-222222222222' })],
  });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });

  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'provider_route_invalid');
  assert.equal(graphCalls.length, 0);
});

await test('a route naming a different integration key is refused', async () => {
  const { fetchImpl, graphCalls } = makeFetch({
    resolvedRoute: [route({ integration_key: KRISTINA_KEY })],
  });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });

  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'provider_route_invalid');
  assert.equal(graphCalls.length, 0, 'a mismatched key must never reach the other artist');
});

await test('an invalid claimed job is failed without a provider call', async () => {
  for (const [label, overrides] of [
    ['job_valid false', { job_valid: false }],
    ['empty body', { body: '   ' }],
    ['bad contact', { contact_wa_id: 'not-a-number' }],
    ['bad integration key', { integration_key: 'Vladimir Production' }],
    ['wrong kind', { kind: 'telegram_notification' }],
  ]) {
    const { fetchImpl, graphCalls } = makeFetch({ claim: [claimedJob(overrides)] });
    const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
    assert.equal(result.outcome, 'failed', label);
    assert.equal(result.errorCode, 'whatsapp_job_invalid', label);
    assert.equal(graphCalls.length, 0, label);
  }
});

await test('provider failures are classified into safe codes', async () => {
  for (const [status, expected] of [
    [401, 'whatsapp_credentials_rejected'],
    [403, 'whatsapp_credentials_rejected'],
    [429, 'whatsapp_rate_limited'],
    [500, 'whatsapp_provider_unavailable'],
    [503, 'whatsapp_provider_unavailable'],
    // A timeout is transient even though it is reported as a 4xx. The
    // database dead-letters `whatsapp_rejected` on its first report, so a
    // status another attempt can cure must never be mapped to it.
    [408, 'whatsapp_provider_unavailable'],
    [400, 'whatsapp_rejected'],
    [404, 'whatsapp_rejected'],
  ]) {
    const { fetchImpl, rpcCalls } = makeFetch({ graphStatus: status });
    const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
    assert.equal(result.outcome, 'failed', `status ${status}`);
    assert.equal(result.errorCode, expected, `status ${status}`);
    const ack = rpcCalls.find((call) => call.name === 'record_whatsapp_outbox_result');
    assert.match(ack.args.p_error_code, /^[a-z][a-z0-9_]{2,63}$/);
  }
});

await test('a response without a message id is not treated as delivered', async () => {
  const { fetchImpl } = makeFetch({ graphBody: { messages: [] } });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'whatsapp_response_invalid');
});

await test('a failed acknowledgement is reported as unrecorded, not as success', async () => {
  const { fetchImpl } = makeFetch({ acknowledgementStatus: 500 });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.equal(result.outcome, 'unrecorded');
  assert.equal(result.errorCode, 'whatsapp_acknowledgement_failed');
});

await test('a durable send intent is recorded before Meta is contacted', async () => {
  const { fetchImpl, rpcCalls, sequence } = makeFetch();
  await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  const intent = rpcCalls.find((call) => call.name === 'service_begin_communication_send');
  assert.equal(intent.args.p_outbox_id, VLADIMIR_OUTBOX);
  assert.ok(sequence.indexOf('service_begin_communication_send') < sequence.indexOf('graph'),
    'the intent must be durable before the provider call');
});

await test('a job retried after an unrecorded send is dead-lettered, never resent', async () => {
  const { fetchImpl, rpcCalls, graphCalls } = makeFetch({ sendIntent: { proceed: false, reason: 'send_result_unknown' } });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.equal(graphCalls.length, 0, 'the client must not receive the message twice');
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'communication_send_result_unknown');
  const ack = rpcCalls.find((call) => call.name === 'record_whatsapp_outbox_result');
  assert.equal(ack.args.p_error_code, 'communication_send_result_unknown');
});

await test('an unavailable intent store fails the attempt before any send', async () => {
  const { fetchImpl, graphCalls } = makeFetch({ sendIntent: { message: 'down' } });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.equal(graphCalls.length, 0);
  assert.equal(result.outcome, 'failed');
});

await test('an unclaimed job performs no provider call', async () => {
  const { fetchImpl, graphCalls } = makeFetch({ claim: [] });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.deepEqual(result, { claimed: false, outboxId: VLADIMIR_OUTBOX, outcome: 'not_claimed' });
  assert.equal(graphCalls.length, 0);
});

await test('exactly one message is sent per claimed job', async () => {
  const { fetchImpl, graphCalls } = makeFetch();
  await drainWhatsappOutbox(env, { fetchImpl });
  assert.equal(graphCalls.length, 1, 'a single drain pass must not duplicate a send');
});

await test('the claim batch is bounded and server-honoured', async () => {
  await assert.rejects(
    () => drainWhatsappOutbox(env, { limit: 21, fetchImpl: makeFetch().fetchImpl }),
    (error) => error.code === 'whatsapp_limit_invalid'
  );
  await assert.rejects(
    () => drainWhatsappOutbox(env, { limit: 0, fetchImpl: makeFetch().fetchImpl }),
    (error) => error.code === 'whatsapp_limit_invalid'
  );
  // A server returning more rows than requested is a protocol violation.
  const { fetchImpl } = makeFetch({ automaticClaim: [claimedJob(), kristinaJob] });
  await assert.rejects(
    () => drainWhatsappOutbox(env, { limit: 1, fetchImpl }),
    (error) => error.code === 'whatsapp_claim_invalid'
  );
});

await test('lease and worker id bounds are enforced before any claim', async () => {
  await assert.rejects(
    () => drainWhatsappOutbox(env, { leaseSeconds: 29, fetchImpl: makeFetch().fetchImpl }),
    (error) => error.code === 'whatsapp_lease_invalid'
  );
  await assert.rejects(
    () => drainWhatsappOutbox(env, { leaseSeconds: 601, fetchImpl: makeFetch().fetchImpl }),
    (error) => error.code === 'whatsapp_lease_invalid'
  );
  await assert.rejects(
    () => drainWhatsappOutbox(env, { workerId: 'BAD ID', fetchImpl: makeFetch().fetchImpl }),
    (error) => error.code === 'whatsapp_worker_id_invalid'
  );
  await assert.rejects(
    () => drainWhatsappOutboxById(env, { outboxId: 'not-a-uuid', fetchImpl: makeFetch().fetchImpl }),
    (error) => error.code === 'whatsapp_outbox_id_invalid'
  );
});

await test('the claim carries the lease the worker asked for', async () => {
  const { fetchImpl, rpcCalls } = makeFetch();
  await drainWhatsappOutbox(env, { workerId: 'whatsapp-worker-fixed', limit: 5, leaseSeconds: 90, fetchImpl });
  const claim = rpcCalls.find((call) => call.name === 'claim_whatsapp_outbox');
  assert.deepEqual(claim.args, {
    p_worker_id: 'whatsapp-worker-fixed',
    p_limit: 5,
    p_lease_seconds: 90,
  });
});

await test('no result ever carries a token, phone number id or message body', async () => {
  const { fetchImpl } = makeFetch();
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  const serialised = JSON.stringify(result);
  for (const secret of [vladimirToken, kristinaToken, vladimirPhoneNumberId, kristinaPhoneNumberId]) {
    assert.ok(!serialised.includes(secret), `result leaked ${secret}`);
  }
  assert.ok(!serialised.includes('447700900001'), 'result leaked the contact number');
  assert.ok(!serialised.includes('sleeve'), 'result leaked the message body');
});

await test('unknown errors collapse to one generic connector code', () => {
  assert.equal(__testing.safeErrorCode(new Error('boom')), 'whatsapp_connector_error');
  assert.equal(__testing.safeErrorCode({ code: 'Not A Code' }), 'whatsapp_connector_error');
  assert.equal(__testing.safeErrorCode({ code: 'whatsapp_rate_limited' }), 'whatsapp_rate_limited');
});

await test('consultation v3 sends three visible parameters and two appointment quick replies', async () => {
  const params = ['Kristina', '8 November 2026 12:00',
    'Label Tattoo Kensington, London W14 8RL',
    'booking_action:' + 'a'.repeat(64),
    'booking_action:' + 'b'.repeat(64)];
  const { fetchImpl, graphCalls, rpcCalls } = makeFetch({
    lifecyclePayloadsByOutbox: {
      [VLADIMIR_OUTBOX]: [{
        is_lifecycle: true,
        communication_message_id: claimedJob().whatsapp_message_id,
        artist_id: claimedJob().artist_id,
        purpose: 'consultation_reminder',
        template_name: 'vishar_lifecycle_consultation_v3',
        template_language: 'en_GB', body_parameters: params,
        delivery_allowed: true,
      }],
    },
  });
  const result = await drainWhatsappOutboxById(env, {
    outboxId: VLADIMIR_OUTBOX, fetchImpl,
  });
  assert.equal(result.outcome, 'succeeded');
  assert.equal(graphCalls.length, 1);
  const components = graphCalls[0].body.template.components;
  assert.equal(graphCalls[0].body.template.name, 'vishar_lifecycle_consultation_v3');
  assert.equal(components.length, 3);
  assert.deepEqual(components[0].parameters.map(p => p.text), params.slice(0, 3));
  assert.equal(components[1].sub_type, 'quick_reply');
  assert.equal(components[1].index, '0');
  assert.equal(components[1].parameters[0].payload, params[3]);
  assert.equal(components[2].sub_type, 'quick_reply');
  assert.equal(components[2].index, '1');
  assert.equal(components[2].parameters[0].payload, params[4]);
  assert.equal(rpcCalls.filter(c => c.name === 'service_begin_communication_send').length, 1);
});

await test('consultation v3 malformed or duplicate action token fails without Meta contact', async () => {
  const { fetchImpl, graphCalls } = makeFetch();
  for (const params of [
    ['Alex', 'tomorrow', 'studio', 'not-a-token', 'booking_action:' + 'b'.repeat(64)],
    ['Alex', 'tomorrow', 'studio', 'booking_action:' + 'a'.repeat(64), 'booking_action:' + 'a'.repeat(64)],
    ['Alex', 'tomorrow', 'studio'],
  ]) {
    const result = await sendWhatsappUtilityTemplate(env, route(), {
      to: '447700900001', purpose: 'consultation_reminder',
      templateName: 'vishar_lifecycle_consultation_v3', language: 'en_GB',
      bodyParameters: params,
    }, fetchImpl);
    assert.equal(result.delivered, false);
    assert.equal(result.errorCode, 'whatsapp_template_invalid');
  }
  assert.equal(graphCalls.length, 0);
});

await test('reviewed booking v2 and cash v3 are body-only with immutable Meta URL buttons', async () => {
  for (const [templateName, bodyParameters] of [
    ['booking_card_tattoo_v2', ['Alex', 'Monday 16 November', '12:00', '£250', 'Remaining balance on the day', '£730']],
    ['booking_card_tattoo_cash_v3', ['Alex', 'Monday 16 November', '12:00', '£250', 'Remaining balance on the day', '£730']],
    ['booking_card_tattoo_cash_v4', ['Alex', 'Monday 16 November', '12:00', '£250', 'Remaining balance on the day', '£730']],
    ['booking_card_consultation_v2', ['Alex', 'Monday 16 November', '12:00']],
    ['booking_card_consultation_v4', ['Alex', 'Monday 16 November', '12:00']],
    ['booking_card_video_consultation_v2', ['Alex', 'Monday 16 November', '12:00']],
  ]) {
    const { fetchImpl, graphCalls } = makeFetch();
    const result = await sendWhatsappTemplate(env, route(), {
      to: '447700900001', templateName, language: 'en_GB',
      bodyParameters, location: null, quickReplies: [],
    }, fetchImpl);
    assert.equal(result.delivered, true);
    assert.equal(graphCalls.length, 1);
    assert.deepEqual(graphCalls[0].body.template.components, [{
      type: 'body', parameters: bodyParameters.map(text => ({ type: 'text', text })),
    }]);
  }
});

await test('reviewed booking v2 rejects incorrect parameter arity before Meta request', async () => {
  const { fetchImpl, graphCalls } = makeFetch();
  const result = await sendWhatsappTemplate(env, route(), {
    to: '447700900001', templateName: 'booking_card_tattoo_v2',
    language: 'en_GB', bodyParameters: ['Alex', 'tomorrow'],
    location: null, quickReplies: [],
  }, fetchImpl);
  assert.equal(result.delivered, false);
  assert.equal(result.errorCode, 'whatsapp_template_invalid');
  assert.equal(graphCalls.length, 0);
});


await test('approved cash v3 rejects invalid arity without contacting Meta',async()=>{
  const {fetchImpl,graphCalls}=makeFetch();
  const result=await sendWhatsappTemplate(env,route(),{
    to:'447700900001',templateName:'booking_card_tattoo_cash_v3',
    language:'en_GB',bodyParameters:['Alex','tomorrow'],
    location:null,quickReplies:[],
  },fetchImpl);
  assert.equal(result.delivered,false);
  assert.equal(result.errorCode,'whatsapp_template_invalid');
  assert.equal(graphCalls.length,0);
});

await test('reviewed lifecycle templates separate visible body from action tokens', async () => {
  const confirm = 'booking_action:' + 'a'.repeat(64);
  const reschedule = 'booking_action:' + 'b'.repeat(64);
  for (const [templateName, purpose, params, bodyCount] of [
    ['vishar_lifecycle_reminder_72h_v3', 'session_reminder_72h',
      ['Alex', 'Monday 16 November 12:00', confirm, reschedule], 2],
    ['vishar_lifecycle_reminder_72h_v5', 'session_reminder_72h',
      ['Alex', 'Monday 16 November 12:00', confirm, reschedule], 2],
    ['vishar_lifecycle_reminder_24h_v3', 'session_reminder_24h',
      ['Alex', '12:00', reschedule], 2],
    ['vishar_lifecycle_consultation_v4', 'consultation_reminder',
      ['Alex', 'Monday 16 November 12:00', 'In person, London', confirm, reschedule], 3],
  ]) {
    const { fetchImpl, graphCalls } = makeFetch();
    const result = await sendWhatsappUtilityTemplate(env, route(), {
      to: '447700900001', purpose, templateName, language: 'en_GB', bodyParameters: params,
    }, fetchImpl);
    assert.equal(result.delivered, true);
    assert.equal(graphCalls.length, 1);
    const components = graphCalls[0].body.template.components;
    assert.deepEqual(components[0].parameters.map(p => p.text), params.slice(0, bodyCount));
    assert.deepEqual(components.slice(1).map(p => p.parameters[0].payload), params.slice(bodyCount));
    assert.deepEqual(components.slice(1).map(p => p.index),
      params.slice(bodyCount).map((_, index) => String(index)));
    assert.equal(components.length, 1 + params.length - bodyCount);
  }
});

await test('new URL + reschedule templates keep button index one', async () => {
  const token='booking_action:'+'9'.repeat(64);
  for (const [name,purpose,params,expectedIndex] of [
    ['vishar_lifecycle_reminder_24h_v4','session_reminder_24h',['Alex','12:00',token],'1'],
    ['vishar_lifecycle_reminder_24h_v5','session_reminder_24h',['Alex','12:00',token],'1'],
    ['vishar_lifecycle_consultation_v5','consultation_reminder',
      ['Alex','Monday 16 November 12:00','Label Tattoo Private, London',token],'1'],
    ['vishar_lifecycle_consultation_video_v1','consultation_reminder',
      ['Alex','Monday 16 November 12:00','Video consultation',token],'0'],
    ['vishar_lifecycle_consultation_v7','consultation_reminder',
      ['Alex','Monday 16 November 12:00','York House',token],'1'],
    ['vishar_lifecycle_consultation_video_v2','consultation_reminder',
      ['Alex','Monday 16 November 12:00','Video consultation',token],'0'],
  ]) {
    const {fetchImpl,graphCalls}=makeFetch();
    const result=await sendWhatsappUtilityTemplate(env,route(),{
      to:'447700900001',purpose,templateName:name,language:'en_GB',bodyParameters:params,
    },fetchImpl);
    assert.equal(result.delivered,true);
    assert.equal(graphCalls.length,1);
    const components=graphCalls[0].body.template.components;
    assert.equal(components.length,2);
    assert.equal(components[1].sub_type,'quick_reply');
    assert.equal(components[1].index,expectedIndex);
    assert.deepEqual(components[0].parameters.map(p => p.text), params.slice(0, -1));
    assert.equal(components[1].parameters[0].payload,token);
  }
});

await test('reviewed lifecycle templates reject missing, duplicate, or mismatched actions', async () => {
  const confirm = 'booking_action:' + 'a'.repeat(64);
  const { fetchImpl, graphCalls } = makeFetch();
  for (const [templateName, purpose, params] of [
    ['vishar_lifecycle_reminder_72h_v3', 'session_reminder_72h', ['Alex', 'tomorrow', confirm, confirm]],
    ['vishar_lifecycle_reminder_24h_v3', 'session_reminder_24h', ['Alex', '12:00']],
    ['vishar_lifecycle_reminder_24h_v5', 'session_reminder_24h', ['Alex', '12:00']],
    ['vishar_lifecycle_reminder_72h_v5', 'session_reminder_72h', ['Alex', 'tomorrow', confirm, confirm]],
    ['vishar_lifecycle_consultation_v4', 'consultation_reminder', ['Alex', 'tomorrow', 'Studio', 'nope', confirm]],
    ['vishar_lifecycle_reminder_72h_v3', 'session_reminder_24h',
      ['Alex', 'tomorrow', confirm, 'booking_action:' + 'b'.repeat(64)]],
  ]) {
    const result = await sendWhatsappUtilityTemplate(env, route(), {
      to: '447700900001', purpose, templateName, language: 'en_GB', bodyParameters: params,
    }, fetchImpl);
    assert.equal(result.delivered, false);
    assert.equal(result.errorCode, 'whatsapp_template_invalid');
  }
  assert.equal(graphCalls.length, 0);
});

await test('body-only lifecycle Utility template is sent without booking-card components', async () => {
  const { fetchImpl, graphCalls } = makeFetch();
  const result = await sendWhatsappUtilityTemplate(env, route(), {
    to: '447700900001',
    purpose: 'post_session_checkin',
    templateName: 'lifecycle_checkin_v1',
    language: 'en_GB',
    bodyParameters: ['Alex', 'https://vishartattoo.com/aftercare/'],
  }, fetchImpl);
  assert.deepEqual(result, {
    delivered: true, providerMessageId: 'wamid.SYNTHETICSEND0001',
  });
  assert.equal(graphCalls.length, 1);
  assert.equal(graphCalls[0].body.type, 'template');
  assert.equal(graphCalls[0].body.template.name, 'lifecycle_checkin_v1');
  assert.deepEqual(graphCalls[0].body.template.components, [{
    type: 'body', parameters: [
      { type: 'text', text: 'Alex' },
      { type: 'text', text: 'https://vishartattoo.com/aftercare/' },
    ],
  }]);
  assert.ok(graphCalls[0].url.includes(vladimirPhoneNumberId));
});

await test('utility template uses Kristina binding and never falls back to Vladimir', async () => {
  const { fetchImpl, graphCalls } = makeFetch();
  const result = await sendWhatsappUtilityTemplate(env, kristinaRoute, {
    to: '447700900002', purpose: 'session_reminder_72h',
    templateName: 'kristina_session_reminder_72h', language: 'en_GB',
    bodyParameters: ['17, 18 and 19 November'],
  }, fetchImpl);
  assert.equal(result.delivered, true);
  assert.equal(graphCalls.length, 1);
  assert.ok(graphCalls[0].url.includes(kristinaPhoneNumberId));
  assert.ok(!graphCalls[0].url.includes(vladimirPhoneNumberId));
  assert.equal(graphCalls[0].authorization, `Bearer ${kristinaToken}`);
});

await test('invalid lifecycle template is refused before contacting Meta', async () => {
  const { fetchImpl, graphCalls } = makeFetch();
  const shared = {
    to: '447700900001', templateName: 'test_v1',
    language: 'en_GB', bodyParameters: ['Example'],
  };
  for (const message of [
    { ...shared, purpose: 'booking_card_tattoo' },
    { ...shared, purpose: 'post_session_aftercare', language: 'bad-language' },
    { ...shared, purpose: 'session_reminder_24h', bodyParameters: [] },
    { ...shared, purpose: 'session_reminder_24h', bodyParameters: [' '.repeat(3)] },
  ]) {
    const result = await sendWhatsappUtilityTemplate(env, route(), message, fetchImpl);
    assert.deepEqual(result, { delivered: false, errorCode: 'whatsapp_template_invalid' });
  }
  assert.equal(graphCalls.length, 0);
});

await test('lifecycle Utility payload passes current-snapshot guard and sends one body-only template', async () => {
  const { fetchImpl, rpcCalls, graphCalls } = makeFetch({
    lifecyclePayloadsByOutbox: {
      [VLADIMIR_OUTBOX]: [{
        is_lifecycle: true,
        communication_message_id: claimedJob().whatsapp_message_id,
        artist_id: claimedJob().artist_id,
        purpose: 'post_session_checkin',
        template_name: 'vishar_lifecycle_checkin_v1',
        template_language: 'en_GB',
        body_parameters: ['Alex', 'Vladimir', 'https://vishartattoo.com/aftercare/'],
        delivery_allowed: true,
      }],
    },
  });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.equal(result.outcome, 'succeeded');
  assert.equal(graphCalls.length, 1);
  assert.equal(graphCalls[0].body.type, 'template');
  assert.equal(graphCalls[0].body.template.components.length, 1);
  assert.deepEqual(graphCalls[0].body.template.components[0].parameters.map(x => x.text),
    ['Alex', 'Vladimir', 'https://vishartattoo.com/aftercare/']);
  assert.equal(rpcCalls.some(x => x.name === 'service_resolve_whatsapp_booking_card_payload'), false);
  assert.equal(rpcCalls.filter(x => x.name === 'service_begin_communication_send').length, 1);
});

await test('healing question payload sends the one-parameter approved template', async () => {
  const { fetchImpl, graphCalls } = makeFetch({
    lifecyclePayloadsByOutbox: {
      [VLADIMIR_OUTBOX]: [{
        is_lifecycle: true, communication_message_id: claimedJob().whatsapp_message_id,
        artist_id: claimedJob().artist_id, purpose: 'healing_check',
        template_name: 'vishar_healing_check_v1', template_language: 'en_GB',
        body_parameters: ['Alex'], delivery_allowed: true,
      }],
    },
  });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.equal(result.outcome, 'succeeded');
  assert.equal(graphCalls.length, 1);
  assert.equal(graphCalls[0].body.template.name, 'vishar_healing_check_v1');
  assert.deepEqual(graphCalls[0].body.template.components,
    [{ type: 'body', parameters: [{ type: 'text', text: 'Alex' }] }]);
});

await test('healing purpose and template name must match exactly', async () => {
  for (const payload of [
    { purpose: 'healing_check', template_name: 'vishar_lifecycle_checkin_v1', body_parameters: ['Alex'] },
    { purpose: 'post_session_checkin', template_name: 'vishar_healing_check_v1', body_parameters: ['Alex'] },
    { purpose: 'healing_check', template_name: 'vishar_healing_check_v1', body_parameters: ['Alex', 'Vladimir'] },
  ]) {
    const { fetchImpl, graphCalls } = makeFetch({
      lifecyclePayloadsByOutbox: {
        [VLADIMIR_OUTBOX]: [{
          is_lifecycle: true, communication_message_id: claimedJob().whatsapp_message_id,
          artist_id: claimedJob().artist_id, template_language: 'en_GB',
          delivery_allowed: true, ...payload,
        }],
      },
    });
    const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.errorCode, 'whatsapp_lifecycle_payload_invalid');
    assert.equal(graphCalls.length, 0);
  }
  for (const message of [
    { purpose: 'healing_check', templateName: 'vishar_lifecycle_checkin_v1', bodyParameters: ['Alex'] },
    { purpose: 'healing_check', templateName: 'vishar_healing_check_v1', bodyParameters: ['Alex', 'x'] },
  ]) {
    const result = await sendWhatsappUtilityTemplate(env, route(),
      { to: '447700900001', language: 'en_GB', ...message }, async () => { throw new Error('no call'); });
    assert.deepEqual(result, { delivered: false, errorCode: 'whatsapp_template_invalid' });
  }
});

await test('stale lifecycle block never records send intent or contacts Meta', async () => {
  const { fetchImpl, rpcCalls, graphCalls } = makeFetch({
    lifecyclePayloadsByOutbox: {
      [VLADIMIR_OUTBOX]: [{
        is_lifecycle: true, communication_message_id: claimedJob().whatsapp_message_id,
        artist_id: claimedJob().artist_id, purpose: 'post_session_aftercare',
        template_name: 'vishar_lifecycle_aftercare_v1', template_language: 'en_GB',
        body_parameters: ['Alex', 'Vladimir', 'https://vishartattoo.com/aftercare/'],
        delivery_allowed: false,
      }],
    },
  });
  const result = await drainWhatsappOutboxById(env, { outboxId: VLADIMIR_OUTBOX, fetchImpl });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'whatsapp_lifecycle_obsolete');
  assert.equal(graphCalls.length, 0);
  assert.equal(rpcCalls.some(x => x.name === 'service_begin_communication_send'), false);
});

await test('video card sends body and confirmation replies without location header', async () => {
  let sent;
  const fetchImpl = async (url, init = {}) => {
    sent = JSON.parse(init.body);
    return Response.json({ messages: [{ id: 'wamid.SYNTHETICVIDEO1' }] });
  };
  const result = await sendWhatsappTemplate(env, route(), {
    to: '447700900001',
    templateName: 'booking_card_video_consultation_v1',
    language: 'en_GB',
    bodyParameters: ['Daniel', 'Vladimir', 'Thursday, 5 November 2026', '11:00'],
    quickReplies: [
      'booking_action:' + 'a'.repeat(64),
      'booking_action:' + 'b'.repeat(64),
    ],
    location: null,
  }, fetchImpl);
  assert.equal(result.delivered, true);
  assert.equal(sent.template.components.some((v) => v.type === 'header'), false);
  assert.equal(sent.template.components[0].type, 'body');
  assert.equal(sent.template.components.length, 3);
});

// Permanent runtime v5 transport, dormant unless the deployment flag and
// private resolver evidence both agree. Everything below uses mock Graph/RPC.
function readableFixture(templateName,bodyParameters){
  const credentials={phoneNumberId:vladimirPhoneNumberId,accessToken:vladimirToken,
    wabaId:'10001',credentialGeneration:'11111111-1111-4111-8111-111111111111'};
  const enabledEnv={...env,WHATSAPP_READABLE_BOOKING_V5_ENABLED:'true',
    [bindingNameFor('whatsapp',VLADIMIR_KEY)]:JSON.stringify(credentials)};
  const identity={artistId:route().artist_id,integrationKey:VLADIMIR_KEY,templateName,
    language:'en_GB',wabaId:credentials.wabaId,phoneNumberId:credentials.phoneNumberId,
    credentialGeneration:credentials.credentialGeneration,providerTemplateId:'10003',authorityEpoch:'1'};
  const approved={...identity,evidenceRevision:'33333333-3333-4333-8333-333333333333',status:'APPROVED',lastFailureCode:null,verifiedAt:new Date().toISOString()};
  const optIn={...identity,enabled:true};
  const message={to:'447700900001',templateName,language:'en_GB',bodyParameters,
    location:null,quickReplies:[],readableApproval:approved,readableOptIn:optIn,
    readableIntentDeadline:new Date(Date.parse(approved.verifiedAt)+86400000).toISOString(),
    readableIntentAuthority:{...identity,evidenceRevision:approved.evidenceRevision}};
  const payload={is_booking_card:true,booking_card_id:'8b111111-1111-4111-8111-111111111111',
    communication_message_id:claimedJob().whatsapp_message_id,artist_id:route().artist_id,
    template_name:templateName,template_language:'en_GB',body_parameters:bodyParameters,
    location_name:'Synthetic Studio',location_address:'1 Synthetic Street, London',
    location_latitude:51.5,location_longitude:-0.1,confirm_payload:'booking_action:'+'a'.repeat(64),
    reschedule_payload:'booking_action:'+'b'.repeat(64),delivery_allowed:true,
    readable_approval:approved,readable_opt_in:optIn};
  return {enabledEnv,message,payload,credentials};
}

function readableIntent(payload){
  const verified=Date.parse(payload?.readable_approval?.verifiedAt);
  return {proceed:true,readable_authority:payload?.readable_approval,readable_approval_deadline:Number.isFinite(verified)?new Date(verified+86400000).toISOString():null};
}

await test('v5 exact arities, matching approval and body-only serialization',async()=>{
  const {__testing:proposal}=await import('../workers/lib/whatsapp-reviewed-proposals.js');
  const {readableBody}=await import('../workers/lib/readable-booking-contract.mjs');
  const rows=[];
  for(let n=1;n<=12;n++)for(const unequal of [false,true]){
    const template_name='booking_card_tattoo_cash_'+(n===1?'single':n===2?'pair':'group_'+n)+'_v5';
    const body_parameters=['Alex',...Array.from({length:n},(_,i)=>(i+1)+' Feb 2030, 10:00–17:00'+(unequal&&n>1?' (£'+(700+i)+' due)':'')),
      '£9,800','£2,500','£7,300'+(n>1&&!unequal?' (£730 per session)':'')];
    rows.push({scenario:n+'-'+unequal,payload:{template_name,body_parameters}});
  }
  if(process.env.VISHAR_READABLE_PREVIEWS){
    const {readFileSync}=await import('node:fs');
    const previews=readFileSync(process.env.VISHAR_READABLE_PREVIEWS,'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(previews.length,24);
    rows.splice(0,rows.length,...previews);
  }
  for(const {payload,scenario} of rows){
    const {enabledEnv,message}=readableFixture(payload.template_name,payload.body_parameters);
    const def=proposal.definition({artist_id:route().artist_id,kind:payload.template_name.replace('booking_card_tattoo','booking_tattoo'),
      template_name:payload.template_name,template_language:'en_GB',arrival_guide_url:'https://vishartattoo.com/arrival/0123456789abcdef0123456789abcdef/',
      preparation_guide_url:'https://vishartattoo.com/faq/'});
    const body=readableBody(message.templateName,message.bodyParameters);
    assert.equal(body,def.components[0].text.replace(/\{\{(\d+)\}\}/g,(_,i)=>message.bodyParameters[Number(i)-1]),scenario);
    if(payload.rendered_text)assert.equal(body,payload.rendered_text,scenario);
    const accepted=makeFetch();
    assert.equal((await sendWhatsappTemplate(enabledEnv,route(),message,accepted.fetchImpl)).delivered,true,scenario);
    assert.deepEqual(accepted.graphCalls[0].body.template.components,[{type:'body',parameters:message.bodyParameters.map(text=>({type:'text',text}))}],scenario);
    for(const [r,m] of [
      [route(),{...message,bodyParameters:message.bodyParameters.slice(0,-1)}],
      [route(),{...message,bodyParameters:[...message.bodyParameters,'extra']}],
      [route(),{...message,bodyParameters:['A\nB',...message.bodyParameters.slice(1)]}],
      [route(),{...message,bodyParameters:['A\tB',...message.bodyParameters.slice(1)]}],
      [route(),{...message,bodyParameters:['A     B',...message.bodyParameters.slice(1)]}],
      [route(),{...message,bodyParameters:['A'.repeat(1024),...message.bodyParameters.slice(1)]}],
      [route(),{...message,language:'en_US'}],
      [kristinaRoute,message],
      [route(),{...message,templateName:'booking_card_tattoo_cash_group_13_v5'}],
      [route(),{...message,templateName:'booking_card_tattoo_cash_group_12_v6'}],
      [route(),{...message,templateName:'booking_card_tattoo_v1',bodyParameters:Array(11).fill('a')}],
    ]){
      const rejected=makeFetch();
      assert.equal((await sendWhatsappTemplate(enabledEnv,r,m,rejected.fetchImpl)).delivered,false,scenario);
      assert.equal(rejected.graphCalls.length,0,scenario);
    }
  }
  console.log('24 v5 previews accepted by mock transport; 264 malformed variants rejected.');
});

await test('v5 cannot send with flag alone or stale/mismatched resolver evidence',async()=>{
  const params=['Alex','16 Jan 2030, 10:00–17:00','17 Jan 2030, 10:00–17:00','£1,960','£500','£1,460 (£730 per session)'];
  const {enabledEnv,payload,message,credentials}=readableFixture('booking_card_tattoo_cash_pair_v5',params);
  const cases=[
    {label:'approved',environment:enabledEnv,payload,allowed:true},
    {label:'default off',environment:{...enabledEnv,WHATSAPP_READABLE_BOOKING_V5_ENABLED:undefined},payload},
    {label:'boolean flag',environment:{...enabledEnv,WHATSAPP_READABLE_BOOKING_V5_ENABLED:true},payload},
    {label:'old SQL envelope',environment:enabledEnv,payload:{...payload,readable_approval:undefined,readable_opt_in:undefined}},
    {label:'obsolete',environment:enabledEnv,payload:{...payload,delivery_allowed:false}},
    {label:'bad arity',environment:enabledEnv,payload:{...payload,body_parameters:params.slice(1)}},
    {label:'disabled opt-in',environment:enabledEnv,payload:{...payload,readable_opt_in:{...payload.readable_opt_in,enabled:false}}},
    {label:'revoked',environment:enabledEnv,payload:{...payload,readable_approval:{...payload.readable_approval,status:'PAUSED'}}},
    {label:'stale',environment:enabledEnv,payload:{...payload,readable_approval:{...payload.readable_approval,verifiedAt:new Date(Date.now()-86400001).toISOString()}}},
    {label:'future',environment:enabledEnv,payload:{...payload,readable_approval:{...payload.readable_approval,verifiedAt:new Date(Date.now()+3600000).toISOString()}}},
    {label:'different provider ID',environment:enabledEnv,payload:{...payload,readable_opt_in:{...payload.readable_opt_in,providerTemplateId:'10004'}}},
    {label:'wrong artist',environment:enabledEnv,payload:{...payload,artist_id:kristinaJob.artist_id}},
    {label:'invalid identity',environment:enabledEnv,payload:{...payload,template_name:'booking_card_tattoo_cash_group_13_v5'}},
    {label:'send intent denied',environment:enabledEnv,payload,intentDenied:true},
    ...[{wabaId:'20001'},{phoneNumberId:'20002'},{credentialGeneration:'22222222-2222-4222-8222-222222222222'},
      {credentialGeneration:undefined}].map(c=>({label:JSON.stringify(c),environment:{...enabledEnv,
      [bindingNameFor('whatsapp',VLADIMIR_KEY)]:JSON.stringify({...credentials,...c})},payload})),
  ];
  for(const c of cases){
    const mock=makeFetch({bookingPayloadsByOutbox:{[VLADIMIR_OUTBOX]:[c.payload]},sendIntent:c.intentDenied?{proceed:false,reason:'send_result_unknown'}:readableIntent(c.payload)});
    const result=await drainWhatsappOutboxById(c.environment,{outboxId:VLADIMIR_OUTBOX,fetchImpl:mock.fetchImpl});
    assert.equal(result.outcome,c.allowed?'succeeded':'failed',c.label);
    assert.equal(mock.graphCalls.length,c.allowed?1:0,c.label);
    assert.equal(mock.rpcCalls.some(x=>x.name==='service_begin_communication_send'),!!(c.allowed||c.intentDenied),c.label);
  }
  // A booking template must not escape through the generic lifecycle path.
  const lifecycle={is_lifecycle:true,communication_message_id:claimedJob().whatsapp_message_id,
    artist_id:route().artist_id,purpose:'session_reminder_24h',template_name:message.templateName,
    template_language:'en_GB',body_parameters:params,delivery_allowed:true};
  const alternate=makeFetch({lifecyclePayloadsByOutbox:{[VLADIMIR_OUTBOX]:[lifecycle]}});
  assert.equal((await drainWhatsappOutboxById(enabledEnv,{outboxId:VLADIMIR_OUTBOX,fetchImpl:alternate.fetchImpl})).outcome,'failed');
  assert.equal(alternate.graphCalls.length,0);
  assert.equal(alternate.rpcCalls.some(x=>x.name==='service_begin_communication_send'),false);
  const direct=makeFetch();
  assert.equal((await sendWhatsappUtilityTemplate(enabledEnv,route(),{...message,purpose:'session_reminder_24h'},direct.fetchImpl)).delivered,false);
  assert.equal(direct.graphCalls.length,0);
  console.log(cases.length+' v5 drain cases plus two lifecycle bypass denials passed.');
});

await test('approval expires during intent: no Graph call, distinct definite local refusal',async()=>{
  const params=['Alex','16 Jan 2030, 10:00–17:00','£980','£250','£730'];
  for(const acknowledgementStatus of [200,500]){
    const {enabledEnv,payload}=readableFixture('booking_card_tattoo_cash_single_v5',params);
    const originalNow=Date.now;
    const t=originalNow();
    payload.readable_approval.verifiedAt=new Date(t-86400000+1).toISOString();
    let clock=t;
    const mock=makeFetch({bookingPayloadsByOutbox:{[VLADIMIR_OUTBOX]:[payload]},acknowledgementStatus,sendIntent:readableIntent(payload)});
    try{
      Date.now=()=>clock;
      const result=await drainWhatsappOutboxById(enabledEnv,{outboxId:VLADIMIR_OUTBOX,fetchImpl:async(url,init)=>{
        const response=await mock.fetchImpl(url,init);
        if(String(url).endsWith('/service_begin_communication_send'))clock=t+1;
        return response;
      }});
      assert.equal(result.outcome,acknowledgementStatus===200?'failed':'unrecorded');
      assert.equal(mock.graphCalls.length,0);
      assert.equal(mock.rpcCalls.filter(x=>x.name==='service_begin_communication_send').length,1);
      const record=mock.rpcCalls.find(x=>x.name==='record_whatsapp_outbox_result');
      assert.equal(record.args.p_error_code,'whatsapp_readable_preflight_refused');
      assert.equal(record.args.p_succeeded,false);
    }finally{Date.now=originalNow;}
  }
  // Lost acknowledgement: a subsequent unknown-intent denial must not resend.
  const {enabledEnv,payload}=readableFixture('booking_card_tattoo_cash_single_v5',params);
  const mock=makeFetch({bookingPayloadsByOutbox:{[VLADIMIR_OUTBOX]:[payload]},sendIntent:{proceed:false,reason:'send_result_unknown'}});
  await drainWhatsappOutboxById(enabledEnv,{outboxId:VLADIMIR_OUTBOX,fetchImpl:mock.fetchImpl});
  assert.equal(mock.graphCalls.length,0);
  assert.equal(mock.rpcCalls.find(x=>x.name==='record_whatsapp_outbox_result').args.p_error_code,'communication_send_result_unknown');
});

await test('v5 requires exact deadline-bound intent; legacy result cannot authorize',async()=>{
  const params=['Alex','16 Jan 2030, 10:00–17:00','£980','£250','£730'];
  const {enabledEnv,payload,message}=readableFixture('booking_card_tattoo_cash_single_v5',params);
  for(const [label,intent,expected] of [
    ['missing deadline',{...readableIntent(payload),readable_approval_deadline:undefined},'whatsapp_readable_preflight_refused'],
    ['missing authority',{...readableIntent(payload),readable_authority:undefined},'whatsapp_readable_preflight_refused'],
    ...['artistId','integrationKey','templateName','language','wabaId','phoneNumberId','credentialGeneration','providerTemplateId','authorityEpoch','evidenceRevision'].map(key=>[
      'same deadline different '+key,{...readableIntent(payload),readable_authority:{...payload.readable_approval,[key]:'other'}},
      'whatsapp_readable_preflight_refused']),
    ['same deadline missing revision',{...readableIntent(payload),readable_authority:{...payload.readable_approval,evidenceRevision:undefined}},'whatsapp_readable_preflight_refused'],
    ['invalid deadline',{...readableIntent(payload),readable_approval_deadline:'invalid'},'whatsapp_readable_preflight_refused'],
    ['mismatched deadline',{...readableIntent(payload),readable_approval_deadline:new Date(Date.parse(payload.readable_approval.verifiedAt)+86400001).toISOString()},'whatsapp_readable_preflight_refused'],
    ['definite ineligible',{proceed:false,reason:'readable_booking_ineligible'},'whatsapp_readable_preflight_refused'],
    ['unknown outcome',{proceed:false,reason:'send_result_unknown'},'communication_send_result_unknown'],
  ]){
    const mock=makeFetch({bookingPayloadsByOutbox:{[VLADIMIR_OUTBOX]:[payload]},sendIntent:intent});
    const result=await drainWhatsappOutboxById(enabledEnv,{outboxId:VLADIMIR_OUTBOX,fetchImpl:mock.fetchImpl});
    assert.equal(result.outcome,'failed',label);
    assert.equal(mock.graphCalls.length,0,label);
    assert.equal(mock.rpcCalls.find(x=>x.name==='record_whatsapp_outbox_result').args.p_error_code,expected,label);
  }
  const mock=makeFetch();
  const refused=await sendWhatsappTemplate(enabledEnv,route(),{...message,readableIntentDeadline:undefined},mock.fetchImpl);
  assert.equal(refused.errorCode,'whatsapp_readable_preflight_refused');
  assert.equal(mock.graphCalls.length,0);
});

if (failures > 0) {
  console.error(`WhatsApp drain tests failed: ${failures} of ${passes + failures}`);
  process.exit(1);
}

console.log(
  `WhatsApp drain tests passed: ${passes} cases covering bounded claims, two-artist route isolation, `
  + 'fail-closed bindings, provider error classification, idempotent acknowledgement and secret-safe results.'
);
