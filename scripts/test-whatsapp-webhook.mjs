#!/usr/bin/env node

import { accountHash, legacyRpcName } from './legacy-rpc-name.mjs';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  MAX_WEBHOOK_BYTES,
  WhatsappWebhookError,
  constantTimeEqual,
  handleWhatsappWebhook,
  integrationKeyFromWhatsappBinding,
  readWebhookRoutes,
} from '../workers/lib/whatsapp-webhook.js';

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

const V_ID = 'a1111111-1111-4111-8111-111111111111';
const K_ID = 'a2222222-2222-4222-8222-222222222222';
const F_ID = 'a3333333-3333-4333-8333-333333333333';
const V_PHONE = '100000000001';
const K_PHONE = '100000000002';
const V_WABA = '200000000001';
const K_WABA = '200000000002';
const V_SECRET = 'synthetic-vladimir-app-secret';
const K_SECRET = 'synthetic-kristina-app-secret';
const F_SECRET = 'synthetic-future-artist-app-secret';
const VERIFY = 'synthetic-webhook-verify-token';
const TS = '1786777200';

function env(overrides = {}) {
  return {
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: VERIFY,
    WHATSAPP_VLADIMIR_ARTIST_ID: V_ID,
    WHATSAPP_KRISTINA_ARTIST_ID: K_ID,
    ARTIST_WHATSAPP_VLADIMIR_HPRODUCTION: JSON.stringify({
      phoneNumberId: V_PHONE,
      wabaId: V_WABA,
      appSecret: V_SECRET,
      accessToken: 'synthetic-vladimir-access-token',
    }),
    ARTIST_WHATSAPP_KRISTINA_HPRODUCTION: JSON.stringify({
      phoneNumberId: K_PHONE,
      wabaId: K_WABA,
      appSecret: K_SECRET,
      accessToken: 'synthetic-kristina-access-token',
    }),
    ...overrides,
  };
}

function payloadFor({
  wabaId = V_WABA,
  phoneNumberId = V_PHONE,
  messages = [],
  statuses = [],
  messageEchoes = null,
  field = 'messages',
} = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: wabaId,
      changes: [{
        field,
        value: {
          messaging_product: 'whatsapp',
          metadata: { phone_number_id: phoneNumberId, display_phone_number: '+440000000000' },
          messages,
          statuses,
          ...(messageEchoes ? { message_echoes: messageEchoes } : {}),
        },
      }],
    }],
  };
}

function inboundText({ from = '447700900001', id = 'wamid.SYNTHETICINBOUND0001', body = 'Hello' } = {}) {
  return { from, id, timestamp: TS, type: 'text', text: { body } };
}

function inboundBookingButton({
  from = '447700900001',
  id = 'wamid.SYNTHETICBOOKINGBUTTON0001',
  payload = `booking_action:${'a'.repeat(64)}`,
} = {}) {
  return {
    from,
    id,
    timestamp: TS,
    type: 'button',
    button: { payload, text: "I'll be there" },
  };
}

function statusEvent({ id = 'wamid.SYNTHETICOUTBOUND0001', status = 'delivered' } = {}) {
  return { id, status, timestamp: TS, recipient_id: '447700900001' };
}

function signature(secret, body) {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function postRequest(payload, secret = V_SECRET, headers = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Request('https://whatsapp.example.test/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': signature(secret, body),
      ...headers,
    },
    body,
  });
}

function inboundReceipt(changed = true) {
  return { message_id: 'a4444444-4444-4444-8444-444444444444',
    conversation_id: 'a5555555-5555-4555-8555-555555555555', changed };
}

function fakeSupabase() {
  const calls = [];
  return {
    calls,
    async rpc(name, args) { name = legacyRpcName(name, args, 'whatsapp');
      calls.push({ name, args });
      if (name === 'service_apply_whatsapp_booking_card_action') return { applied: true, replayed: false, action: 'confirm_attendance', outcome: 'attendance_confirmed' };
      if (['service_queue_communication_media'].includes(name)) return { queued: true };
      if (name === 'service_record_whatsapp_media_caption') return { recorded: true, changed: true };
      if (name === 'service_update_communication_participant') return { changed: true };
      return inboundReceipt();
    },
  };
}

await test('verification challenge returns the exact challenge for the configured token', async () => {
  const request = new Request(
    `https://whatsapp.example.test/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VERIFY)}&hub.challenge=123456`,
    { method: 'GET' }
  );
  const response = await handleWhatsappWebhook(request, env());
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '123456');
});

await test('verification refuses the wrong token', async () => {
  const request = new Request(
    'https://whatsapp.example.test/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123456',
    { method: 'GET' }
  );
  const response = await handleWhatsappWebhook(request, env());
  assert.equal(response.status, 403);
});

await test('verification token comparison is exact', () => {
  assert.equal(constantTimeEqual('abc', 'abc'), true);
  assert.equal(constantTimeEqual('abc', 'abd'), false);
  assert.equal(constantTimeEqual('abc', 'abcx'), false);
});

await test('encrypted binding names round-trip to integration keys without an artist allowlist', () => {
  assert.equal(
    integrationKeyFromWhatsappBinding('ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION'),
    'future-artist-production'
  );
  assert.equal(integrationKeyFromWhatsappBinding('ARTIST_WHATSAPP_bad'), null);
  assert.equal(integrationKeyFromWhatsappBinding('ARTIST_WHATSAPP_BAD_XESCAPE'), null);
});

await test('unknown paths are closed', async () => {
  const response = await handleWhatsappWebhook(
    new Request('https://whatsapp.example.test/anything', { method: 'GET' }),
    env()
  );
  assert.equal(response.status, 404);
});

await test('unsupported methods are closed', async () => {
  const response = await handleWhatsappWebhook(
    new Request('https://whatsapp.example.test/webhook', { method: 'PUT' }),
    env()
  );
  assert.equal(response.status, 405);
});

await test('POST requires application/json', async () => {
  const response = await handleWhatsappWebhook(
    new Request('https://whatsapp.example.test/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) },
      body: '{}',
    }),
    env(),
    fakeSupabase()
  );
  assert.equal(response.status, 415);
});

await test('POST requires a valid Meta signature', async () => {
  const body = JSON.stringify(payloadFor({ messages: [inboundText()] }));
  const response = await handleWhatsappWebhook(
    new Request('https://whatsapp.example.test/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
      },
      body,
    }),
    env(),
    fakeSupabase()
  );
  assert.equal(response.status, 401);
});

await test('signature covers the exact raw request bytes', async () => {
  const original = JSON.stringify(payloadFor({ messages: [inboundText()] }));
  const altered = original.replace('Hello', 'Hella');
  const request = new Request('https://whatsapp.example.test/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': signature(V_SECRET, original),
    },
    body: altered,
  });
  const response = await handleWhatsappWebhook(request, env(), fakeSupabase());
  assert.equal(response.status, 401);
});

await test('declared oversized payloads are rejected before ingestion', async () => {
  const body = '{}';
  const request = new Request('https://whatsapp.example.test/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(MAX_WEBHOOK_BYTES + 1),
      'X-Hub-Signature-256': signature(V_SECRET, body),
    },
    body,
  });
  const response = await handleWhatsappWebhook(request, env(), fakeSupabase());
  assert.equal(response.status, 413);
});

await test('malformed signed JSON is rejected without an RPC call', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(postRequest('{not-json', V_SECRET), env(), db);
  assert.equal(response.status, 400);
  assert.equal(db.calls.length, 0);
});

await test('a signed Vladimir inbound message is routed only to Vladimir', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [inboundText()] }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].name, 'record_whatsapp_inbound_message');
  assert.equal(db.calls[0].args.p_artist_id, V_ID);
  assert.equal(db.calls[0].args.p_integration_key, 'vladimir-production');
  assert.equal(db.calls[0].args.p_contact_wa_id, '447700900001');
  assert.equal(db.calls[0].args.p_body, 'Hello');
  assert.equal(db.calls[0].args.p_message_type, 'text');
  assert.equal(db.calls[0].args.accountFingerprint, accountHash('whatsapp', V_PHONE));
});

await test('signed inbound saves the matching WhatsApp profile label without linking', async () => {
  const db = fakeSupabase();
  const event = payloadFor({ messages: [inboundText()] });
  event.entry[0].changes[0].value.contacts = [
    { wa_id: '447700900002', profile: { name: 'Wrong sender' } },
    { wa_id: '447700900001', profile: { name: '  Synthetic Sender  ' } },
  ];
  const response = await handleWhatsappWebhook(postRequest(event), env(), db);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[1], {
    name: 'service_update_communication_participant',
    args: { p_artist_id: V_ID, p_channel: 'whatsapp',
      p_external_contact_id: '447700900001', p_username: null,
      p_display_label: 'Synthetic Sender' },
  });
});

await test('mismatching or ambiguous contact profiles cannot label a conversation', async () => {
  for (const contacts of [
    [{ wa_id: '447700900002', profile: { name: 'Wrong sender' } }],
    [{ wa_id: '447700900001', profile: { name: 'One' } },
      { wa_id: '447700900001', profile: { name: 'Two' } }],
  ]) {
    const db = fakeSupabase();
    const event = payloadFor({ messages: [inboundText()] });
    event.entry[0].changes[0].value.contacts = contacts;
    assert.equal((await handleWhatsappWebhook(postRequest(event), env(), db)).status, 200);
    assert.equal(db.calls.length, 1);
  }
});

await test('optional name enrichment failure does not drop inbound media', async () => {
  const db = fakeSupabase();
  const underlyingRpc = db.rpc;
  db.rpc = async (name, args) => {
    if (name === 'service_update_communication_participant') {
      db.calls.push({ name, args });
      throw new Error('synthetic enrichment failure');
    }
    return underlyingRpc(name, args);
  };
  const message = { ...inboundText(), type: 'image', image: { id: '123456789' } };
  const event = payloadFor({ messages: [message] });
  event.entry[0].changes[0].value.contacts = [{ wa_id: message.from, profile: { name: 'Sender' } }];
  assert.equal((await handleWhatsappWebhook(postRequest(event), env(), db)).status, 200);
  assert.ok(db.calls.some(c => c.name === 'service_queue_communication_media'));
  assert.ok(db.calls.some(c => c.name === 'service_update_communication_participant'));
});

await test('a signed booking-card quick reply is applied through the atomic action RPC', async () => {
  const db = fakeSupabase();
  const payload = `booking_action:${'c'.repeat(64)}`;
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [inboundBookingButton({ payload })] }), V_SECRET),
    env(),
    db
  );

  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].name, 'service_apply_whatsapp_booking_card_action');
  assert.deepEqual(db.calls[0].args, {
    p_artist_id: V_ID,
    p_integration_key: 'vladimir-production',
    p_contact_wa_id: '447700900001',
    p_provider_message_id: 'wamid.SYNTHETICBOOKINGBUTTON0001',
    p_provider_timestamp: new Date(Number(TS) * 1000).toISOString(),
    p_payload: payload,
  });
});

await test('a tap on a no-longer-actionable booking card is still recorded as the client message', async () => {
  const calls = [];
  const db = {
    calls,
    async rpc(name, args) { name = legacyRpcName(name, args, 'whatsapp');
      calls.push({ name, args });
      if (name === 'service_apply_whatsapp_booking_card_action') {
        return { applied: false, reason: 'action_unavailable' };
      }
      return inboundReceipt();
    },
  };
  const payload = `booking_action:${'d'.repeat(64)}`;
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [inboundBookingButton({ payload })] }), V_SECRET),
    env(),
    db
  );

  assert.equal(response.status, 200);
  assert.deepEqual(calls.map((call) => call.name), [
    'service_apply_whatsapp_booking_card_action',
    'record_whatsapp_inbound_message',
  ]);
  assert.deepEqual(calls[1].args, {
    p_artist_id: V_ID,
    p_integration_key: 'vladimir-production',
    p_contact_wa_id: '447700900001',
    p_provider_message_id: 'wamid.SYNTHETICBOOKINGBUTTON0001',
    p_provider_timestamp: new Date(Number(TS) * 1000).toISOString(),
    p_message_type: 'button',
    p_body: null,
  });
  // The opaque capability never reaches the generic inbound record.
  assert.equal(JSON.stringify(calls[1].args).includes(payload), false);
});

await test('an applied or replayed booking tap is not recorded a second time', async () => {
  for (const result of [
    { applied: true, replayed: false, action: 'confirm_attendance', outcome: 'attendance_confirmed' },
    { applied: false, replayed: true, reason: 'provider_event_replayed' },
  ]) {
    const calls = [];
    const db = { async rpc(name, args) { name = legacyRpcName(name, args, 'whatsapp'); calls.push({ name, args }); return result; } };
    const response = await handleWhatsappWebhook(
      postRequest(payloadFor({ messages: [inboundBookingButton()] }), V_SECRET),
      env(),
      db
    );
    assert.equal(response.status, 200);
    assert.deepEqual(calls.map((call) => call.name), ['service_apply_whatsapp_booking_card_action']);
  }
});

await test('a stale tap whose fallback record fails is retried by Meta, and the failure is logged by code only', async () => {
  const calls = [];
  const db = {
    async rpc(name, args) { name = legacyRpcName(name, args, 'whatsapp');
      calls.push({ name, args });
      if (name === 'service_apply_whatsapp_booking_card_action') {
        return { applied: false, reason: 'action_unavailable' };
      }
      const error = new Error('database rejected the row for +447700900001');
      error.code = 'database_rejected';
      throw error;
    },
  };
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  let response;
  try {
    response = await handleWhatsappWebhook(
      postRequest(payloadFor({ messages: [inboundBookingButton()] }), V_SECRET),
      env(),
      db
    );
  } finally {
    console.error = originalError;
  }
  assert.equal(response.status, 503);
  assert.equal(calls.length, 2);
  assert.equal(logged.length, 1);
  assert.equal(logged[0], 'whatsapp webhook ingest failed {"code":"database_rejected"}');
  assert.equal(logged[0].includes('447700900001'), false);
});

await test('an unrelated button is recorded generically and cannot invoke a booking action', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({
      messages: [inboundBookingButton({ payload: 'other_button_payload' })],
    }), V_SECRET),
    env(),
    db
  );

  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].name, 'record_whatsapp_inbound_message');
  assert.equal(db.calls[0].args.p_message_type, 'button');
  assert.equal(db.calls[0].args.p_body, null);
  assert.equal(JSON.stringify(db.calls[0].args).includes('other_button_payload'), false);
});

await test('a signed Kristina inbound message is routed only to Kristina', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({
      wabaId: K_WABA,
      phoneNumberId: K_PHONE,
      messages: [inboundText({ from: '447700900002', id: 'wamid.SYNTHETICINBOUND0002' })],
    }), K_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].args.p_artist_id, K_ID);
  assert.equal(db.calls[0].args.p_integration_key, 'kristina-production');
});

await test('a new self-describing artist binding routes inbound messages without source changes', async () => {
  const futureEnv = env({
    ARTIST_WHATSAPP_VLADIMIR_HPRODUCTION: undefined,
    ARTIST_WHATSAPP_KRISTINA_HPRODUCTION: undefined,
    ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION: JSON.stringify({
      artistId: F_ID,
      integrationKey: 'future-artist-production',
      phoneNumberId: '100000000003',
      wabaId: '200000000003',
      appSecret: F_SECRET,
      accessToken: 'synthetic-future-access-token',
    }),
  });
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({
      wabaId: '200000000003',
      phoneNumberId: '100000000003',
      messages: [inboundText({ id: 'wamid.SYNTHETICFUTURE0001' })],
    }), F_SECRET),
    futureEnv,
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].args.p_artist_id, F_ID);
  assert.equal(db.calls[0].args.p_integration_key, 'future-artist-production');
});

await test('a Vladimir signature cannot authorize Kristina routing', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({
      wabaId: K_WABA,
      phoneNumberId: K_PHONE,
      messages: [inboundText({ id: 'wamid.SYNTHETICINBOUND0003' })],
    }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('an unknown signed phone-number identity is ignored without persistence', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ phoneNumberId: '999999999999', messages: [inboundText()] }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('an unknown signed WABA identity is ignored without persistence', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ wabaId: '999999999998', messages: [inboundText()] }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('delivery status is routed to the status RPC', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ statuses: [statusEvent()] }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].name, 'record_whatsapp_message_status');
  assert.equal(db.calls[0].args.p_status, 'delivered');
  assert.equal(db.calls[0].args.p_artist_id, V_ID);
});

await test('failed status is normalized without storing Meta error payloads', async () => {
  const db = fakeSupabase();
  const payload = payloadFor({ statuses: [{
    ...statusEvent({ status: 'failed' }),
    errors: [{ code: 12345, title: 'Synthetic sensitive provider body' }],
  }] });
  const response = await handleWhatsappWebhook(postRequest(payload, V_SECRET), env(), db);
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].args.p_status, 'failed');
  assert.ok(!JSON.stringify(db.calls[0].args).includes('Synthetic sensitive provider body'));
});

await test('undocumented or unsupported statuses are ignored', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ statuses: [statusEvent({ status: 'deleted' })] }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('non-text messages store only their type, not provider payload content', async () => {
  const db = fakeSupabase();
  const image = {
    from: '447700900001',
    id: 'wamid.SYNTHETICIMAGE0001',
    timestamp: TS,
    type: 'image',
    image: { id: 'synthetic-media-id', caption: 'Do not copy this caption yet' },
  };
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [image] }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].args.p_message_type, 'image');
  assert.equal(db.calls[0].args.p_body, null);
  assert.ok(!JSON.stringify(db.calls[0].args).includes('Do not copy this caption yet'));
});


await test('video and document captions are retained without a binary download', async () => {
  for (const kind of ['video', 'document']) {
    const db = fakeSupabase();
    const message = { from: '447700900001', id: 'wamid.SYNTHCAP' + kind.toUpperCase(),
      timestamp: TS, type: kind, [kind]: { id: '123456789012', caption: 'Placement notes 🎬' } };
    const response = await handleWhatsappWebhook(postRequest(payloadFor({ messages: [message] })), env(), db);
    assert.equal(response.status, 200);
    assert.deepEqual(db.calls.map(x => x.name),
      ['record_whatsapp_inbound_message', 'service_record_whatsapp_media_caption']);
    assert.equal(db.calls[0].args.p_message_type, kind);
    assert.equal(db.calls[0].args.p_body, null);
    assert.deepEqual(db.calls[1].args, {
      p_artist_id: V_ID, p_integration_key: 'vladimir-production',
      p_provider_message_id: message.id, p_external_contact_id: '447700900001', p_message_type: kind,
      p_direction: 'inbound', p_caption: 'Placement notes 🎬',
    });
  }
});

await test('uncaptioned videos remain bodiless and do not call caption persistence', async () => {
  const db = fakeSupabase();
  const message = { from: '447700900001', id: 'wamid.SYNTHVIDNOCAPTION',
    timestamp: TS, type: 'video', video: { id: '123456789012' } };
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({ messages: [message] })), env(), db)).status, 200);
  assert.deepEqual(db.calls.map(x => x.name), ['record_whatsapp_inbound_message']);
});

await test('ambiguous caption receipt rejects Meta acknowledgement', async () => {
  const message = { from: '447700900001', id: 'wamid.SYNTHVIDACKFAIL',
    timestamp: TS, type: 'video', video: { caption: 'Reference description' } };
  for (const result of [null, {}, { recorded: false }, { recorded: 'true' }]) {
    const db = fakeSupabase();
    db.rpc = async (name, args) => { name = legacyRpcName(name, args, 'whatsapp');
      db.calls.push({ name, args });
      return name === 'service_record_whatsapp_media_caption' ? result : inboundReceipt();
    };
    assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({ messages: [message] })), env(), db)).status, 503);
    assert.deepEqual(db.calls.map(x => x.name),
      ['record_whatsapp_inbound_message', 'service_record_whatsapp_media_caption']);
  }
});

await test('caption retry reuses the same WhatsApp provider message', async () => {
  const message = { from: '447700900001', id: 'wamid.SYNTHVIDCAPRETRY',
    timestamp: TS, type: 'video', video: { caption: 'Keep on retry' } };
  const stored = new Set();
  let loseAck = true, caption = null;
  const db = { async rpc(name, args) { name = legacyRpcName(name, args, 'whatsapp');
    if (name === 'record_whatsapp_inbound_message') {
      const changed = !stored.has(args.p_provider_message_id);
      stored.add(args.p_provider_message_id);
      return inboundReceipt(changed);
    }
    assert.equal(name, 'service_record_whatsapp_media_caption');
    assert.ok(stored.has(args.p_provider_message_id));
    if (loseAck) return null;
    const changed = caption === null;
    caption ??= args.p_caption;
    return { recorded: true, changed };
  } };
  const request = () => postRequest(payloadFor({ messages: [message] }));
  assert.equal((await handleWhatsappWebhook(request(), env(), db)).status, 503);
  loseAck = false;
  assert.equal((await handleWhatsappWebhook(request(), env(), db)).status, 200);
  assert.equal(stored.size, 1);
  assert.equal(caption, 'Keep on retry');
});

await test('oversized signed captions are not silently truncated or acknowledged', async () => {
  const db = fakeSupabase();
  const message = { from: '447700900001', id: 'wamid.SYNTHVIDCAPOVERSIZE',
    timestamp: TS, type: 'video', video: { caption: 'x'.repeat(4097) } };
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({ messages: [message] })), env(), db)).status, 503);
  assert.equal(db.calls.length, 0);
});

function appEcho({
  to = '447700900001',
  id = 'wamid.SYNTHETICAPPECHO0001',
  body = 'Reply typed in the Business app',
} = {}) {
  return { from: '440000000000', to, id, timestamp: TS, type: 'text', text: { body } };
}

await test('a Business app reply (smb_message_echoes) is recorded as a provider-app outbound echo', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ field: 'smb_message_echoes', messageEchoes: [appEcho()] }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls, [{
    name: 'record_communication_outbound_echo',
    args: {
      p_artist_id: V_ID,
      p_channel: 'whatsapp',
      p_integration_key: 'vladimir-production',
      p_external_contact_id: '447700900001',
      p_provider_message_id: 'wamid.SYNTHETICAPPECHO0001',
      p_provider_timestamp: new Date(Number(TS) * 1000).toISOString(),
      p_message_type: 'text',
      p_body: 'Reply typed in the Business app',
      p_attachments: [],
    },
  }]);
});

await test('a reaction keeps its target and removal, and is never recorded unbound', async () => {
  const reaction = (id, extra) => ({ from: '447700900001', id, timestamp: TS, type: 'reaction',
    reaction: { message_id: 'wamid.SYNTHETICTARGET0001', ...extra } });
  const db = fakeSupabase();
  await handleWhatsappWebhook(postRequest(payloadFor({
    messages: [reaction('wamid.SYNTHETICREACTION01', { emoji: '\u{1F44D}' })] }), V_SECRET), env(), db);
  const echo = { ...reaction('wamid.SYNTHETICREACTION02', {}), to: '447700900001' };
  await handleWhatsappWebhook(postRequest(payloadFor({ field: 'smb_message_echoes', messageEchoes: [echo] }), V_SECRET), env(), db);
  assert.deepEqual(db.calls.map((c) => [c.name, c.args.p_direction, c.args.p_target_provider_message_id, c.args.p_emoji]), [
    ['service_record_whatsapp_reaction', 'inbound', 'wamid.SYNTHETICTARGET0001', '\u{1F44D}'],
    ['service_record_whatsapp_reaction', 'outbound', 'wamid.SYNTHETICTARGET0001', null],
  ]);

  const names = [];
  const older = { async rpc(name) { name = legacyRpcName(name, undefined, 'whatsapp');
    names.push(name);
    throw Object.assign(new Error('missing'), { status: 404, supabaseCode: 'PGRST202' });
  } };
  const response = await handleWhatsappWebhook(postRequest(payloadFor({
    messages: [reaction('wamid.SYNTHETICREACTION03', {})] }), V_SECRET), env(), older);
  assert.ok(response.status >= 500);
  assert.deepEqual(names, ['service_record_whatsapp_reaction']);

  // A missing or malformed receipt fails closed, in both directions.
  for (const receipt of [null, undefined, {}, { changed: true }]) {
    for (const body of [{ messages: [reaction('wamid.SYNTHETICREACTION04', {})] },
      { field: 'smb_message_echoes', messageEchoes: [echo] }]) {
      names.length = 0;
      const broken = { async rpc(name) { name = legacyRpcName(name, undefined, 'whatsapp'); names.push(name); return receipt; } };
      const refused = await handleWhatsappWebhook(postRequest(payloadFor(body), V_SECRET), env(), broken);
      assert.ok(refused.status >= 500);
      assert.deepEqual(names, ['service_record_whatsapp_reaction']);
    }
  }
});

await test('a media echo carries no body or caption', async () => {
  const db = fakeSupabase();
  const image = {
    ...appEcho({ id: 'wamid.SYNTHETICAPPECHO0002' }),
    type: 'image',
    image: { id: 'media-1', caption: 'Do not copy this echo caption' },
  };
  delete image.text;
  await handleWhatsappWebhook(
    postRequest(payloadFor({ field: 'smb_message_echoes', messageEchoes: [image] }), V_SECRET),
    env(),
    db
  );
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].args.p_message_type, 'image');
  assert.equal(db.calls[0].args.p_body, null);
  assert.ok(!JSON.stringify(db.calls[0].args).includes('Do not copy this echo caption'));
});


await test('Business-app video and document captions are stored on recorded echoes', async () => {
  for (const kind of ['video', 'document']) {
    const db = fakeSupabase();
    const echo = { ...appEcho({ id: 'wamid.SYNTHECHOCAP' + kind.toUpperCase() }),
      type: kind, [kind]: { id: '123456789012', caption: 'From the artist' } };
    delete echo.text;
    const response = await handleWhatsappWebhook(
      postRequest(payloadFor({ field: 'smb_message_echoes', messageEchoes: [echo] })), env(), db
    );
    assert.equal(response.status, 200);
    assert.deepEqual(db.calls.map(x => x.name),
      ['record_communication_outbound_echo', 'service_record_whatsapp_media_caption']);
    assert.equal(db.calls[0].args.p_body, null);
    assert.equal(db.calls[1].args.p_external_contact_id, echo.to);
    assert.equal(db.calls[1].args.p_direction, 'outbound');
    assert.equal(db.calls[1].args.p_caption, 'From the artist');
  }
});

await test('ignored unknown-contact Business-app echoes stay ignored', async () => {
  const echo = { ...appEcho(), type: 'video', video: { caption: 'Personal message' } };
  delete echo.text;
  const calls = [];
  const db = { async rpc(name) { name = legacyRpcName(name, undefined, 'whatsapp');
    calls.push(name);
    return name === 'record_communication_outbound_echo'
      ? { changed: false, message_id: null } : { recorded: false, changed: false, reason: 'unknown_contact' };
  } };
  assert.equal((await handleWhatsappWebhook(
    postRequest(payloadFor({ field: 'smb_message_echoes', messageEchoes: [echo] })), env(), db
  )).status, 200);
  assert.deepEqual(calls, ['record_communication_outbound_echo', 'service_record_whatsapp_media_caption']);
});

await test('duplicate stored Business-app echo with missing caption must keep retrying', async () => {
  const echo = { ...appEcho({ id: 'wamid.SYNTHDUPLICATEECHO1' }), type: 'video',
    video: { caption: 'Persist this caption' } };
  delete echo.text;
  let attempts = 0;
  const db = { async rpc(name) { name = legacyRpcName(name, undefined, 'whatsapp');
    if (name === 'record_communication_outbound_echo') {
      attempts++;
      return { changed: false, message_id: null };
    }
    if (name === 'service_record_whatsapp_media_caption') {
      return { recorded: false, changed: false, reason: 'message_not_found' };
    }
    throw new Error('Unexpected RPC');
  } };
  const payload = payloadFor({ field: 'smb_message_echoes', messageEchoes: [echo] });
  // The old echo receipt cannot distinguish an ignored contact from a
  // duplicate. This needs an explicit ignored-contact signal from SQL.
  // Until the RPC contract is upgraded, fail closed instead of ACKing loss.
  for (let i = 0; i < 2; i++) {
    const response = await handleWhatsappWebhook(postRequest(payload), env(), db);
    assert.equal(response.status, 503);
  }
  assert.equal(attempts, 2);
});

await test('newly recorded Business-app echo must receive caption acknowledgement', async () => {
  const echo = { ...appEcho(), type: 'video', video: { caption: 'Needs receipt' } };
  delete echo.text;
  const db = { async rpc(name) { name = legacyRpcName(name, undefined, 'whatsapp');
    return name === 'record_communication_outbound_echo'
      ? { changed: true, message_id: 'a4444444-4444-4444-8444-444444444444' }
      : { recorded: false, changed: false };
  } };
  assert.equal((await handleWhatsappWebhook(
    postRequest(payloadFor({ field: 'smb_message_echoes', messageEchoes: [echo] })), env(), db
  )).status, 503);
});

await test('malformed echoes are ignored', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({
      field: 'smb_message_echoes',
      messageEchoes: [
        appEcho({ to: 'not-a-number' }),
        appEcho({ id: 'x' }),
        appEcho({ body: '   ' }),
        { ...appEcho(), timestamp: 'never' },
      ],
    }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('an echo change never interprets messages or statuses in it', async () => {
  const db = fakeSupabase();
  await handleWhatsappWebhook(
    postRequest(payloadFor({
      field: 'smb_message_echoes',
      messages: [inboundText()],
      statuses: [statusEvent()],
    }), V_SECRET),
    env(),
    db
  );
  assert.equal(db.calls.length, 0);
});

await test('an echo for another artist phone is not recorded under the signing artist', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({
      field: 'smb_message_echoes',
      wabaId: K_WABA,
      phoneNumberId: K_PHONE,
      messageEchoes: [appEcho()],
    }), V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('an unsigned echo is rejected', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ field: 'smb_message_echoes', messageEchoes: [appEcho()] }), 'wrong-secret'),
    env(),
    db
  );
  assert.notEqual(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('history and app state sync changes are not interpreted', async () => {
  for (const field of ['history', 'smb_app_state_sync']) {
    const db = fakeSupabase();
    const response = await handleWhatsappWebhook(
      postRequest(payloadFor({ field, messages: [inboundText()], messageEchoes: [appEcho()] }), V_SECRET),
      env(),
      db
    );
    assert.equal(response.status, 200);
    assert.equal(db.calls.length, 0);
  }
});

await test('one missing artist binding does not create a cross-artist fallback', async () => {
  const onlyVladimir = env({ ARTIST_WHATSAPP_KRISTINA_HPRODUCTION: undefined });
  const routes = readWebhookRoutes(onlyVladimir);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].artistId, V_ID);

  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({
      wabaId: K_WABA,
      phoneNumberId: K_PHONE,
      messages: [inboundText()],
    }), V_SECRET),
    onlyVladimir,
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('no artist binding fails closed', async () => {
  const noRoutes = env({
    ARTIST_WHATSAPP_VLADIMIR_HPRODUCTION: undefined,
    ARTIST_WHATSAPP_KRISTINA_HPRODUCTION: undefined,
  });
  assert.throws(
    () => readWebhookRoutes(noRoutes),
    (error) => error instanceof WhatsappWebhookError && error.code === 'whatsapp_webhook_not_configured'
  );
});

await test('duplicate provider phone identity in two bindings fails configuration closed', async () => {
  const collision = env({
    ARTIST_WHATSAPP_KRISTINA_HPRODUCTION: JSON.stringify({
      phoneNumberId: V_PHONE,
      wabaId: K_WABA,
      appSecret: K_SECRET,
    }),
  });
  assert.throws(
    () => readWebhookRoutes(collision),
    (error) => error instanceof WhatsappWebhookError && error.code === 'whatsapp_webhook_route_collision'
  );
});

await test('duplicate artist identity in two self-describing bindings fails configuration closed', () => {
  const collision = env({
    ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION: JSON.stringify({
      artistId: V_ID,
      integrationKey: 'future-artist-production',
      phoneNumberId: '100000000003',
      wabaId: '200000000003',
      appSecret: F_SECRET,
    }),
  });
  assert.throws(
    () => readWebhookRoutes(collision),
    (error) => error instanceof WhatsappWebhookError && error.code === 'whatsapp_webhook_route_collision'
  );
});

await test('a binding whose embedded route key disagrees with its secret name fails closed', () => {
  const mismatch = env({
    ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION: JSON.stringify({
      artistId: F_ID,
      integrationKey: 'other-artist-production',
      phoneNumberId: '100000000003',
      wabaId: '200000000003',
      appSecret: F_SECRET,
    }),
  });
  assert.throws(
    () => readWebhookRoutes(mismatch),
    (error) => error instanceof WhatsappWebhookError && error.code === 'whatsapp_webhook_route_invalid'
  );
});

await test('a partially self-describing envelope cannot fall back to legacy identity', () => {
  const partial = env({
    ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION: JSON.stringify({
      artistId: F_ID,
      phoneNumberId: '100000000003',
      wabaId: '200000000003',
      appSecret: F_SECRET,
    }),
  });
  assert.throws(
    () => readWebhookRoutes(partial),
    (error) => error instanceof WhatsappWebhookError && error.code === 'whatsapp_webhook_route_invalid'
  );
});

await test('malformed Phone Number ID or WABA credentials fail the whole route set closed', () => {
  const invalid = env({
    ARTIST_WHATSAPP_FUTURE_HARTIST_HPRODUCTION: JSON.stringify({
      artistId: F_ID,
      integrationKey: 'future-artist-production',
      phoneNumberId: 'not-a-provider-id',
      wabaId: '200000000003',
      appSecret: F_SECRET,
    }),
  });
  assert.throws(
    () => readWebhookRoutes(invalid),
    (error) => error instanceof WhatsappWebhookError && error.code === 'whatsapp_webhook_binding_invalid'
  );
});

await test('signed non-WhatsApp objects are acknowledged without persistence', async () => {
  const db = fakeSupabase();
  const response = await handleWhatsappWebhook(
    postRequest({ object: 'page', entry: [] }, V_SECRET),
    env(),
    db
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 0);
});

await test('signed voice note queues its Meta media id privately after inbound persistence', async () => {
  const db = fakeSupabase();
  const audio = {
    from: '447700900001', id: 'wamid.SYNTHETICAUDIO0001', timestamp: TS,
    type: 'audio', audio: { id: '123456789012', mime_type: 'audio/ogg', voice: true },
  };
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [audio] }), V_SECRET), env(), db,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls.map(c => c.name), [
    'record_whatsapp_inbound_message',
    'service_queue_communication_media',
  ]);
  assert.equal(db.calls[0].args.p_message_type, 'audio');
  assert.equal(db.calls[0].args.p_body, null);
  assert.deepEqual(db.calls[1].args, {
    p_artist_id: V_ID, p_channel:'whatsapp', p_integration_key: 'vladimir-production',
    p_provider_message_id: audio.id, p_kind:'audio', p_media_id: audio.audio.id,
    p_media_url:null, p_caption:null,
  });
});

await test('failed media queue persistence makes the webhook retryable', async () => {
  const audio = {
    from: '447700900001', id: 'wamid.SYNTHETICAUDIO0002', timestamp: TS,
    type: 'audio', audio: { id: '123456789012' },
  };
  const db = fakeSupabase();
  db.rpc = async (name,args) => { name = legacyRpcName(name, args, 'whatsapp');
    db.calls.push({name,args});
    if (name === 'service_queue_communication_media') throw new Error('queue down');
    return inboundReceipt();
  };
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [audio] }), V_SECRET), env(), db,
  );
  assert.equal(response.status, 503);
  assert.equal(db.calls.length,2);
});

await test('an inbound text at 4096 Unicode code points reaches the database unchanged', async () => {
  const db = fakeSupabase();
  const body = '😀'.repeat(4096);
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [inboundText({ body })] }), V_SECRET), env(), db,
  );
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].args.p_body, body);
});

await test('ordinary inbound acknowledgement requires a committed message and conversation receipt', async () => {
  for (const receipt of [null, undefined, [], {}, { changed: true },
    { ...inboundReceipt(), message_id: 'not-a-uuid' },
    { ...inboundReceipt(), conversation_id: null },
    { ...inboundReceipt(), changed: 'true' }]) {
    const db = { async rpc() { return receipt; } };
    const response = await handleWhatsappWebhook(
      postRequest(payloadFor({ messages: [inboundText()] }), V_SECRET), env(), db,
    );
    assert.equal(response.status, 503);
  }
});

await test('an idempotent duplicate receipt is a successful inbound acknowledgement', async () => {
  const db = { async rpc() { return inboundReceipt(false); } };
  const response = await handleWhatsappWebhook(
    postRequest(payloadFor({ messages: [inboundText()] }), V_SECRET), env(), db,
  );
  assert.equal(response.status, 200);
});

await test('ambiguous booking action results cannot acknowledge a missing button event', async () => {
  for (const result of [null, undefined, {}, { applied: true }, { applied: false, reason: 'unexpected' }, { applied: false, replayed: false, reason: 'provider_event_replayed' }]) {
    const calls = [];
    const db = { async rpc(name) { name = legacyRpcName(name, undefined, 'whatsapp'); calls.push(name); return result; } };
    const response = await handleWhatsappWebhook(postRequest(payloadFor({ messages: [inboundBookingButton()] })), env(), db);
    assert.equal(response.status, 503);
    assert.deepEqual(calls, ['service_apply_whatsapp_booking_card_action']);
  }
});

await test('mixed batch retry recovers audio queue after ambiguous second receipt without duplicating canonical messages', async () => {
  const audio = { from: '447700900001', id: 'wamid.SYNTHETICBATCHAUDIO', timestamp: TS, type: 'audio', audio: { id: '123456789012' } };
  const text = inboundText({ id: 'wamid.SYNTHETICBATCHTEXT' });
  const records = new Map(), jobs = new Set(), calls = [];
  let first = true;
  const db = { async rpc(name, args) { name = legacyRpcName(name, args, 'whatsapp');
    calls.push(name);
    const id = args.p_provider_message_id;
    if (name === 'record_whatsapp_inbound_message') {
      const changed = !records.has(id);
      records.set(id, true);
      if (first && id === text.id) return null; // commit occurred but ACK lost
      return inboundReceipt(changed);
    }
    assert.equal(name, 'service_queue_communication_media');
    assert.ok(records.has(id)); jobs.add(id);
    return { queued: true };
  } };
  const request = () => postRequest(payloadFor({ messages: [audio, text] }));
  assert.equal((await handleWhatsappWebhook(request(), env(), db)).status, 503);
  first = false;
  assert.equal((await handleWhatsappWebhook(request(), env(), db)).status, 200);
  assert.equal(records.size, 2);
  assert.equal(jobs.size, 1);
  assert.equal(calls.filter(n => n === 'service_queue_communication_media').length, 2);
});

await test('invalid ordinary audio receipt stops before queueing the media', async () => {
  const calls = [];
  const audio = { from: '447700900001', id: 'wamid.SYNTHETICUNACKAUDIO', timestamp: TS, type: 'audio', audio: { id: '123456789012' } };
  const db = { async rpc(name) { name = legacyRpcName(name, undefined, 'whatsapp'); calls.push(name); return null; } };
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({ messages: [audio] })), env(), db)).status, 503);
  assert.deepEqual(calls, ['record_whatsapp_inbound_message']);
});

await test('long inbound text is passed unchanged to the canonical RPC and acknowledged only after persistence', async () => {
  const section = '### Synthetic sleeve design\n**Contrast:** deep shadows and highlights.\nhttps://example.invalid/reference/portrait\n';
  for (const length of [4095,4096,4097,8192,16384,32768,65536]) {
    const body=section.repeat(Math.ceil(length/section.length)).slice(0,length);
    const db=fakeSupabase();
    assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages:[inboundText({body})]})),env(),db)).status,200);
    assert.equal(db.calls.length,1);
    assert.equal(db.calls[0].args.p_body,body);
  }
  const db=fakeSupabase(),body='😀'.repeat(4097);
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages:[inboundText({body})]})),env(),db)).status,200);
  assert.equal(db.calls[0].args.p_body,body);
});

await test('long text rejected by the existing database remains unacknowledged while siblings progress', async () => {
  const long=inboundText({id:'wamid.SYNTHETICLONGREJECT1',body:'x'.repeat(8192)});
  const next=inboundText({id:'wamid.SYNTHETICLONGSIBLING1'});
  const calls=[];
  const db={async rpc(name,args){ name = legacyRpcName(name, args, 'whatsapp');
    calls.push(args);
    if(args.p_provider_message_id===long.id)throw new Error('synthetic database limit');
    return inboundReceipt();
  }};
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages:[long,next]})),env(),db)).status,503);
  assert.equal(calls.length,2);
  assert.equal(calls[0].p_body,long.text.body);
  assert.equal(calls[1].p_provider_message_id,next.id);
});

await test('signed receipt sink captures a long Markdown body in full before ACK', async () => {
  const body=('### Synthetic brief\n**Detail:** 😀 https://example.invalid/image\n').repeat(700);
  const payload=payloadFor({messages:[inboundText({body})]});
  const db=fakeSupabase();
  const sink={async capture(scope,items){
    assert.equal(items[0].change.value.messages[0].text.body,body);
    return {receipt_ids:[1]};
  }};
  assert.equal((await handleWhatsappWebhook(postRequest(payload),env(),db,sink)).status,200);
  assert.equal(db.calls.length,0);
});

await test('dormant receipt mode captures complete signed changes before acknowledgement without direct CRM writes', async () => {
  const db = fakeSupabase(), batches = [];
  const malformed = { id: 'wamid.SYNTHETICBSUID001', from: 'non-phone-identity', timestamp: 123, type: 'text', text: { body: 'synthetic' } };
  const payload = payloadFor({ messages: [inboundText(), malformed], statuses: [statusEvent()] });
  payload.entry[0].changes[0].value.contacts = [{ user_id: 'synthetic-user-id' }];
  for (const field of ['history', 'smb_app_state_sync', 'smb_message_echoes', 'future_unknown']) {
    payload.entry[0].changes.push({ field, value: { metadata: { phone_number_id: V_PHONE }, synthetic: [1, 2] } });
  }
  const sink = { async capture(scope, items) {
    batches.push({ scope, items }); return { receipt_ids: items.map((_, i) => String(i + 1)) };
  } };
  assert.equal((await handleWhatsappWebhook(postRequest(payload), env(), db, sink)).status, 200);
  assert.equal(db.calls.length, 0);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].scope.artistId, V_ID);
  assert.equal(batches[0].scope.integrationKey, 'vladimir-production');
  assert.equal(Object.hasOwn(batches[0].scope, 'appSecret'), false);
  assert.equal(Object.hasOwn(batches[0].scope, 'bindingName'), false);
  assert.deepEqual(batches[0].items.map(i => i.change), payload.entry[0].changes);
  assert.ok(batches[0].items.every(i => i.kind === 'signed_change_v1'));
});

await test('receipt mode rejects incomplete or ambiguous durable acknowledgements', async () => {
  for (const result of [null, undefined, {}, { receipt_ids: [] }, { receipt_ids: ['0'] }, { receipt_ids: [1.5] }, { receipt_ids: [1, 2] }, { receipt_ids: ['bad'] }]) {
    const db = fakeSupabase();
    const response = await handleWhatsappWebhook(postRequest(payloadFor({ messages: [inboundText()] })), env(), db, { async capture() { return result; } });
    assert.equal(response.status, 503);
    assert.equal(db.calls.length, 0);
  }
});

await test('receipt mode never assigns an unverified route or malformed change to an artist', async () => {
  for (const payload of [
    payloadFor({ phoneNumberId: '999999999999', messages: [inboundText()] }),
    { object: 'whatsapp_business_account', entry: [{ id: V_WABA, changes: [{ field: 'messages', value: { messages: [inboundText()] } }] }] },
    { object: 'whatsapp_business_account', entry: [{ id: V_WABA, changes: [null] }] },
  ]) {
    const db = fakeSupabase(); let captured = 0;
    const response = await handleWhatsappWebhook(postRequest(payload), env(), db, { async capture() { captured++; return { receipt_ids: [1] }; } });
    assert.equal(response.status, 503);
    assert.equal(captured, 0);
    assert.equal(db.calls.length, 0);
  }
});

await test('receipt mode does not capture invalid signatures', async () => {
  let captured = 0;
  const response = await handleWhatsappWebhook(postRequest(payloadFor({ messages: [inboundText()] }), 'wrong-secret'), env(), fakeSupabase(), { async capture() { captured++; } });
  assert.equal(response.status, 401);
  assert.equal(captured, 0);
});

await test('receipt mode batches independently verified shared-secret routes and retries partial capture', async () => {
  const sharedEnv = env({ ARTIST_WHATSAPP_KRISTINA_HPRODUCTION: JSON.stringify({ phoneNumberId: K_PHONE, wabaId: K_WABA, appSecret: V_SECRET }) });
  const payload = payloadFor({ messages: [inboundText()] });
  payload.entry.push(payloadFor({ wabaId: K_WABA, phoneNumberId: K_PHONE, messages: [inboundText({ id: 'wamid.SYNTHETICOTHERROUTE' })] }).entry[0]);
  let failed = true;
  const records = new Map(), calls = [];
  const sink = { async capture(scope, items) {
    calls.push(scope.artistId);
    if (scope.artistId === K_ID && failed) throw new Error('synthetic database outage');
    const ids = items.map(item => {
      const key = JSON.stringify([scope.artistId, item]);
      if (!records.has(key)) records.set(key, records.size + 1);
      return records.get(key);
    });
    return { receipt_ids: ids };
  } };
  const db = fakeSupabase();
  assert.equal((await handleWhatsappWebhook(postRequest(payload), sharedEnv, db, sink)).status, 503);
  failed = false;
  assert.equal((await handleWhatsappWebhook(postRequest(payload), sharedEnv, db, sink)).status, 200);
  assert.equal(records.size, 2);
  assert.deepEqual(calls, [V_ID, K_ID, V_ID, K_ID]);
  assert.equal(db.calls.length, 0);
});

await test('valid inbound image and voice queue acknowledgements must explicitly confirm persistence', async () => {
  for (const kind of ['image','audio']) {
    const message = { from: '447700900001', id: 'wamid.SYNTHETICMEDIAACK001', timestamp: TS,
      type: kind, [kind]: { id: '123456789012' } };
    for (const result of [null, undefined, {}, { queued: false }, { queued: 'true' }]) {
      const db = fakeSupabase();
      db.rpc = async (name,args) => { name = legacyRpcName(name, args, 'whatsapp');
        db.calls.push({name,args});
        return name === 'record_whatsapp_inbound_message' ? inboundReceipt() : result;
      };
      assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages:[message]})),env(),db)).status,503);
      assert.equal(db.calls.length,2);
    }
    const db = fakeSupabase();
    assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages:[message]})),env(),db)).status,200);
    assert.equal(db.calls.length,2);
  }
});

await test('transient inbound image queue failure does not acknowledge delivery', async () => {
  const message = { from: '447700900001', id: 'wamid.SYNTHETICPHOTOACK001', timestamp: TS,
    type: 'image', image: { id: '123456789012', caption: 'synthetic caption' } };
  const db = fakeSupabase();
  db.rpc = async (name,args) => { name = legacyRpcName(name, args, 'whatsapp');
    db.calls.push({name,args});
    if (name === 'service_queue_communication_media') throw new Error('synthetic queue unavailable');
    return inboundReceipt();
  };
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages:[message]})),env(),db)).status,503);
  assert.equal(db.calls.length,2);
});

await test('image delivery retries after ambiguous queue acknowledgement without duplicating records', async () => {
  const image={from:'447700900001',id:'wamid.SYNTHETICPHOTORETRY001',timestamp:TS,type:'image',image:{id:'123456789012',caption:'synthetic caption'}};
  const next=inboundText({id:'wamid.SYNTHETICAFTERPHOTO01'});
  const records=new Set(),jobs=new Set();
  let loseAck=true;
  const db={async rpc(name,args){ name = legacyRpcName(name, args, 'whatsapp');
    if(name==='record_whatsapp_inbound_message'){
      const id=args.p_provider_message_id,changed=!records.has(id);
      records.add(id);
      return inboundReceipt(changed);
    }
    assert.equal(name,'service_queue_communication_media');
    assert.ok(records.has(args.p_provider_message_id));
    assert.equal(args.p_caption,'synthetic caption');
    jobs.add(args.p_provider_message_id);
    return loseAck ? null : {queued:true};
  }};
  const request=()=>postRequest(payloadFor({messages:[image,next]}));
  assert.equal((await handleWhatsappWebhook(request(),env(),db)).status,503);
  assert.equal(records.size,2);
  assert.equal(jobs.size,1);
  loseAck=false;
  assert.equal((await handleWhatsappWebhook(request(),env(),db)).status,200);
  assert.equal(records.size,2);
  assert.equal(jobs.size,1);
});

await test('one rejected media item does not hide subsequent messages or status events', async () => {
  const image={from:'447700900001',id:'wamid.SYNTHETICREJECTEDPHOTO',timestamp:TS,type:'image',image:{id:'123456789012'}};
  const next=inboundText({id:'wamid.SYNTHETICLATERMESSAGE'});
  const db=fakeSupabase();
  const original=db.rpc.bind(db);
  db.rpc=async(name,args)=>{
    if(name==='service_queue_communication_media'){
      db.calls.push({name,args});
      throw new Error('synthetic media conflict');
    }
    return original(name,args);
  };
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages:[image,next],statuses:[statusEvent()]})),env(),db)).status,503);
  assert.deepEqual(db.calls.map(c=>c.name),['record_whatsapp_inbound_message','service_queue_communication_media','record_whatsapp_inbound_message','record_whatsapp_message_status']);
  assert.equal(db.calls[2].args.p_provider_message_id,next.id);
});

await test('unavailable database stops after a bounded number of independent failures', async () => {
  const calls=[];
  const db={async rpc(name,args){ name = legacyRpcName(name, args, 'whatsapp');calls.push(args.p_provider_message_id);throw new Error('synthetic database outage');}};
  const messages=Array.from({length:12},(_,i)=>inboundText({id:'wamid.SYNTHETICOUTAGE'+i}));
  assert.equal((await handleWhatsappWebhook(postRequest(payloadFor({messages})),env(),db)).status,503);
  assert.equal(calls.length,5);
});

// ---------------------------------------------------------------------------
// Inbound accounting: received against stored, counts only.
// ---------------------------------------------------------------------------

async function deliver(payload, supabase = fakeSupabase()) {
  const logged = [];
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args) => logged.push(args.join(' '));
  console.error = () => {};
  try {
    const response = await handleWhatsappWebhook(postRequest(payload), env(), supabase);
    const line = logged.find((entry) => entry.startsWith('whatsapp inbound accounting '));
    return { status: response.status, line, counts: line ? JSON.parse(line.slice(line.indexOf('{'))) : null };
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }
}

await test('a fully stored delivery is quiet, and so is its retry', async () => {
  const payload = payloadFor({ messages: [inboundText()] });
  assert.equal((await deliver(payload)).line, undefined);
  const retry = { rpc: async () => inboundReceipt(false) };
  assert.equal((await deliver(payload, retry)).line, undefined);
});

await test('acknowledged messages that store nothing are counted by reason, without content', async () => {
  const result = await deliver(payloadFor({ messages: [
    inboundText({ id: 'wamid.SYNTHETICACCOUNT0001', body: 'private words' }),
    inboundText({ from: 'GB.synthetic-scoped-id', id: 'wamid.SYNTHETICACCOUNT0002' }),
    inboundText({ id: 'x' }),
    inboundText({ id: 'wamid.SYNTHETICACCOUNT0003', body: '   ' }),
    { ...inboundText({ id: 'wamid.SYNTHETICACCOUNT0004' }), timestamp: 'now' },
  ] }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.counts, { received: 5, stored: 1, already_stored: 0, unconfirmed: 0, booking_actions: 0,
    not_stored: { sender_unreadable: 1, message_id_unreadable: 1, text_empty: 1, timestamp_unreadable: 1 },
    unfinished: 0, followup_failed: 0, changes_not_read: 0 });
  assert.doesNotMatch(result.line, /private|4477|wamid|synthetic/i);
});

await test('unread change types and unrouted numbers are counted', async () => {
  const history = await deliver(payloadFor({ field: 'history' }));
  assert.equal(history.counts.changes_not_read, 1);
  const unrouted = await deliver(payloadFor({ phoneNumberId: '999999999999', messages: [inboundText()] }));
  assert.deepEqual(unrouted.counts.not_stored, { unrouted: 1 });
});

await test('a failed or abandoned message is unfinished, not stored', async () => {
  const messages = Array.from({ length: 7 }, (_, n) => inboundText({ id: `wamid.SYNTHETICFAILED000${n}` }));
  const result = await deliver(payloadFor({ messages }), { rpc: async () => { throw new Error('down'); } });
  assert.equal(result.status, 503);
  assert.equal(result.counts.received, 7);
  assert.equal(result.counts.unfinished, 7);
  assert.equal(result.counts.stored, 0);
});

const echoEvent = { to: '447700900001', from: '440000000000', id: 'wamid.SYNTHETICECHO0001', timestamp: TS, type: 'text', text: { body: 'x' } };
const echoPayload = payloadFor({ field: 'smb_message_echoes', messageEchoes: [echoEvent] });

await test('an echo alone, acknowledged without a receipt, is reported as unconfirmed', async () => {
  const result = await deliver(echoPayload, { rpc: async () => ({ changed: false, message_id: null }) });
  assert.equal(result.status, 200);
  assert.equal(result.counts.unconfirmed, 1);
  assert.equal(result.counts.stored, 0);
  assert.deepEqual(result.counts.not_stored, {});
});

await test('an echo is stored only with a changed receipt that names the message', async () => {
  assert.equal((await deliver(echoPayload, { rpc: async () => inboundReceipt(true) })).line, undefined);
  const nameless = await deliver(echoPayload, { rpc: async () => ({ changed: true, message_id: null }) });
  assert.equal(nameless.counts.unconfirmed, 1);
  assert.equal(nameless.counts.stored, 0);
});

await test('an unreadable echo is counted by reason', async () => {
  const result = await deliver(payloadFor({ field: 'smb_message_echoes', messageEchoes: [{ ...echoEvent, id: 'x' }] }));
  assert.deepEqual(result.counts.not_stored, { echo_unreadable: 1 });
});

await test('a failed caption step keeps the message stored and says the follow-up failed', async () => {
  const video = { from: '447700900001', id: 'wamid.SYNTHETICFOLLOWUP01', timestamp: TS, type: 'video', video: { id: '300000000001', caption: 'x' } };
  const result = await deliver(payloadFor({ messages: [video] }), { rpc: async (name) => { name = legacyRpcName(name, undefined, 'whatsapp');
    if (name === 'record_whatsapp_inbound_message') return inboundReceipt(true);
    throw new Error('down');
  } });
  assert.equal(result.status, 503);
  assert.equal(result.counts.stored, 1);
  assert.equal(result.counts.followup_failed, 1);
  assert.equal(result.counts.unfinished, 0);
});

await test('a booking button the action took, or replayed, stays quiet', async () => {
  for (const answer of [
    { applied: true, replayed: false, action: 'confirm_attendance', outcome: 'attendance_confirmed' },
    { applied: false, replayed: true, reason: 'provider_event_replayed' },
  ]) {
    const result = await deliver(payloadFor({ messages: [inboundBookingButton()] }), { rpc: async () => answer });
    assert.equal(result.status, 200);
    assert.equal(result.line, undefined);
  }
});

if (failures > 0) {
  console.error(`WhatsApp webhook tests failed: ${failures} of ${passes + failures}`);
  process.exit(1);
}

console.log(`WhatsApp webhook tests passed: ${passes} cases covering verification, raw-body signatures, artist routing, status ingestion and fail-closed boundaries.`);

// Audit M-4: a signed change for an unknown phone number is counted, not silently lost.
{
  const { __testing: webhookTesting } = await import('../workers/lib/whatsapp-webhook.js');
  const summary = await webhookTesting.processPayload(
    { object: 'whatsapp_business_account', entry: [{ id: '1234567890', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '9876543210' }, messages: [] } }] }] },
    [],
    new Set(),
    { rpc: async () => { throw new Error('must not persist an unrouted change'); } },
  );
  assert.equal(summary.unrouted, 1);
  console.log('WhatsApp unrouted change visibility passed.');
}
