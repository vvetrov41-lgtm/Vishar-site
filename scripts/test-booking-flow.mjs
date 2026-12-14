#!/usr/bin/env node
//
// Worker route contract and failure tests.
//
// Covers the durable tattoo-enquiry intake end to end against stubbed Supabase,
// Storage and Telegram endpoints, and pins the behaviour of the AI, lead,
// sendIdea and book-waitlist routes so a CRM change cannot regress them.
//
// No network call leaves this process: global fetch is replaced for every case.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const worker = (await import(pathToFileURL(path.join(rootDir, 'workers/tattooai.js')).href)).default;
const bookingHtml = await readFile(path.join(rootDir, 'booking/index.html'), 'utf8');

const ORIGIN = 'https://vishartattoo.com';
const ENDPOINT = 'https://tattooai.vvetrov41.workers.dev/';

const env = {
  SUPABASE_URL:'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key',
  BOOKING_SOURCE_KEY:'vladimir-website',
  BOOKING_FORM_VERSION:'booking-v1',
  ARTIST_TELEGRAM_VLADIMIR_HTELEGRAM:JSON.stringify({
    botToken:'artist-test-token',chatId:'artist-test-chat',
  }),
  TELEGRAM_BOT_TOKEN:'legacy-test-token',
  TELEGRAM_CHAT_ID:'legacy-test-chat',
};

let failures = 0;
let passes = 0;

// The Worker emits structured logs on every request. They are captured rather
// than printed so the test output stays readable, and so the log-redaction test
// has something to assert against. A failing case dumps its own logs.
const captured = [];
const realConsole = { log: console.log, warn: console.warn, error: console.error };
console.log = (...args) => captured.push(args.map(String).join(' '));
console.warn = (...args) => captured.push(args.map(String).join(' '));
console.error = (...args) => captured.push(args.map(String).join(' '));

function capturedLines() {
  return captured.slice();
}

async function test(name, fn) {
  captured.length = 0;
  try {
    await fn();
    passes += 1;
  } catch (error) {
    failures += 1;
    realConsole.error(`FAIL ${name}`);
    realConsole.error(`     ${error.message}`);
    for (const line of captured) realConsole.error(`     | ${line}`);
  }
}

await test('the browser keeps the idempotency key for ambiguous server failures', async () => {
  assert.match(
    bookingHtml,
    /if\s*\(response\.status\s*>=\s*400\s*&&\s*response\.status\s*<\s*500\)\s*clearIdempotencyKey\(\)/
  );
  assert.doesNotMatch(
    bookingHtml,
    /if\s*\(response\.status\s*>=\s*500[^}]*clearIdempotencyKey\(\)/
  );
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x00, 0x00]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const NOT_AN_IMAGE = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0xff]);

function imageFile(bytes, type, name) {
  return new File([bytes], name, { type });
}

/**
 * A real over-limit file. Faking `size` would not work: the form is serialised
 * into the request body and re-parsed by the Worker, so the size the Worker
 * sees is the actual byte length.
 */
function oversizedJpeg() {
  const bytes = new Uint8Array(4 * 1024 * 1024 + 1024);
  bytes.set(JPEG, 0);
  return new File([bytes], 'big.jpg', { type: 'image/jpeg' });
}

function enquiryForm(overrides = {}) {
  const form = new FormData();
  const fields = {
    idempotencyKey: '11111111-2222-4333-8444-555555555555',
    name: 'Test Client',
    email: 'client@example.test',
    phone: '',
    instagram: '',
    preferredReply: 'Email',
    travellingFrom: 'London',
    projectType: 'Colour realism',
    placement: 'Outer forearm',
    size: '20 cm',
    coverUp: 'No',
    timing: 'Flexible',
    idea: 'A realistic raven with natural lighting.',
    website: '',
    source: '/booking/',
    landingPage: 'https://vishartattoo.com/booking/?utm_source=google',
    referrer: 'https://www.google.com/',
    utmSource: 'google',
    utmMedium: 'organic',
    privacyAcknowledged: 'true',
    privacyNoticeVersion: '2026-07-29',
    ...overrides.fields,
  };

  for (const [key, value] of Object.entries(fields)) form.append(key, value);

  const files = overrides.files ?? [imageFile(JPEG, 'image/jpeg', 'reference-1.jpg')];
  for (const file of files) form.append('references', file, file.name);

  return form;
}

function enquiryRequest(form, { origin = ORIGIN, headers = {} } = {}) {
  const requestHeaders = origin === null ? { ...headers } : { Origin: origin, ...headers };
  return new Request(ENDPOINT, { method: 'POST', headers: requestHeaders, body: form });
}

/**
 * Stubs the Supabase, Storage and Telegram endpoints. `overrides` lets one
 * endpoint fail while the rest behave.
 */
function stubBackend(overrides = {}) {
  const calls = { rpc: [], uploads: [], deletes: [], telegram: 0, telegramUrls: [] };

  const state = {
    enquiryId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    clientId: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    reference: 'ENQ-2026-0001',
    replayed: false,
    intakeState: 'files_pending',
    clientConflict: false,
    artistId: 'a1111111-1111-4111-8111-111111111111',
    bookingSourceId: 'b1111111-1111-4111-8111-111111111111',
    fileIds: ['f1111111-1111-4111-8111-111111111111', 'f2222222-2222-4222-8222-222222222222', 'f3333333-3333-4333-8333-333333333333'],
    ...overrides.state,
  };

  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);

    if (href.includes('/rest/v1/rpc/')) {
      const name = href.split('/rest/v1/rpc/')[1];
      const args = init.body ? JSON.parse(init.body) : {};
      calls.rpc.push({ name, args, headers: init.headers });

      if (overrides.rpc && overrides.rpc[name]) return overrides.rpc[name](args, calls);

      if (name === 'create_trusted_enquiry_intake') {
        const fileCount = Array.isArray(args.p_files) ? args.p_files.length : 0;
        return Response.json({
          enquiry_id: state.enquiryId,
          client_id: state.clientId,
          reference_number: state.reference,
          intake_state: state.intakeState,
          replayed: state.replayed,
          client_conflict: state.clientConflict,
          artist_id: state.artistId,
          booking_source_id: state.bookingSourceId,
          trusted_source_key: 'vladimir-website',
          files: args.p_files.map((file, index) => ({
            file_id: state.fileIds[index],
            ordinal: index,
            storage_path: `clients/${state.clientId}/enquiries/${state.enquiryId}/references/${state.fileIds[index]}.${file.safe_extension}`,
            upload_state: state.replayed && state.intakeState === 'complete' ? 'ready' : 'pending',
            mime_type: file.mime_type,
            safe_extension: file.safe_extension,
            byte_size: file.byte_size,
            checksum: file.checksum,
          })).slice(0, fileCount),
        });
      }

      if (name === 'resolve_outbox_route') {
        return Response.json({
          outbox_id:args.p_outbox_id,artist_id:state.artistId,
          kind:'telegram_notification',integration_type:'telegram',
          provider:'telegram',integration_key:'vladimir-telegram',
          external_account_label:'Synthetic Vladimir notifications',
          configuration:{locale:'en-GB'},
        });
      }
      if (name === 'finalize_enquiry_intake') {
        return Response.json({
          enquiry_id: state.enquiryId,
          intake_state: 'complete',
          reference_number: state.reference,
          outbox_id: '0b0b0b0b-0000-4000-8000-000000000001',
          changed: true,
        });
      }

      return Response.json({ ok: true });
    }

    if (href.includes('/storage/v1/object/')) {
      if ((init.method || 'GET').toUpperCase() === 'DELETE') {
        calls.deletes.push(href);
        return new Response('{}', { status: 200 });
      }
      calls.uploads.push(href);
      if (overrides.uploadFailsAt !== undefined && calls.uploads.length === overrides.uploadFailsAt) {
        return new Response('{}', { status: 500 });
      }
      return new Response('{}', { status: 200 });
    }

    if (href.includes('api.telegram.org')) {
      calls.telegram += 1;
      calls.telegramUrls.push(href);
      if (overrides.telegramStatus) return new Response('{}', { status: overrides.telegramStatus });
      if (overrides.telegramThrows) throw new Error('network down');
      return new Response('{}', { status: 200 });
    }

    throw new Error(`Unexpected fetch: ${href}`);
  };

  return calls;
}

async function send(form, options = {}) {
  const response = await worker.fetch(enquiryRequest(form, options), options.env ?? env);
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

async function sendJson(body, workerEnv = env) {
  const request = new Request(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify(body),
  });
  const response = await worker.fetch(request, workerEnv);
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

// ---------------------------------------------------------------------------
// Durable intake — happy paths
// ---------------------------------------------------------------------------

for (const count of [1, 2, 3]) {
  await test(`${count} reference image(s) are accepted and stored`, async () => {
    const calls = stubBackend();
    const files = Array.from({ length: count }, (_, i) => imageFile(JPEG, 'image/jpeg', `reference-${i + 1}.jpg`));
    const { response, payload } = await send(enquiryForm({ files }));

    assert.equal(response.status, 200);
    assert.equal(payload.ok, true);
    assert.equal(payload.reference, 'ENQ-2026-0001');
    assert.equal(calls.uploads.length, count, 'one upload per file');
    assert.equal(calls.rpc.filter((c) => c.name === 'mark_enquiry_file_uploaded').length, count);
    assert.equal(calls.rpc.filter((c) => c.name === 'finalize_enquiry_intake').length, 1);
    assert.equal(calls.telegram, 1, 'the notification is sent after persistence');
    const notificationAttempt = calls.rpc.find((c) => c.name === 'record_outbox_attempt');
    assert.equal(notificationAttempt?.args.p_succeeded, true);
  });
}

await test('production leaves enquiry Telegram delivery to the scheduled drain (audit M-1)', async () => {
  const calls = stubBackend();
  const files = [imageFile(JPEG, 'image/jpeg', 'reference-1.jpg')];
  const { response, payload } = await send(enquiryForm({ files }), {
    env: { ...env, VISHAR_ENVIRONMENT: 'production' },
  });

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(calls.rpc.filter((c) => c.name === 'finalize_enquiry_intake').length, 1);
  assert.equal(calls.telegram, 0, 'no inline Telegram send in production');
  assert.equal(calls.rpc.some((c) => c.name === 'record_outbox_attempt'), false,
    'the durable outbox job stays untouched for the drain');
  assert.equal(calls.rpc.some((c) => c.name === 'resolve_outbox_route'), false);
});

await test('PNG and WebP references are accepted', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({
    files: [imageFile(PNG, 'image/png', 'a.png'), imageFile(WEBP, 'image/webp', 'b.webp')],
  }));
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
});

await test('attribution and idempotency reach the database', async () => {
  const calls = stubBackend();
  await send(enquiryForm());
  const intake = calls.rpc.find((c) => c.name === 'create_trusted_enquiry_intake');
  assert.equal(intake.args.p_source_key,'vladimir-website');
  assert.equal(intake.args.p_origin,ORIGIN);
  assert.equal(intake.args.p_form_version,'booking-v1');
  assert.equal(intake.args.p_idempotency_key, '11111111-2222-4333-8444-555555555555');
  assert.equal(intake.args.p_enquiry.utm_source, 'google');
  assert.equal(intake.args.p_enquiry.utm_medium, 'organic');
  assert.equal(intake.args.p_enquiry.referrer, 'https://www.google.com/');
  assert.equal(intake.args.p_enquiry.landing_page, 'https://vishartattoo.com/booking/?utm_source=google');
  assert.equal(intake.args.p_enquiry.privacy_acknowledged, true);
  assert.equal(intake.args.p_enquiry.privacy_notice_version, '2026-07-29');
});

await test('browser routing fields cannot select an artist or provider', async () => {
  const calls=stubBackend();
  await send(enquiryForm({fields:{
    artist_id:'a2222222-2222-4222-8222-222222222222',
    sourceKey:'kristina-website',formVersion:'attacker-version',
    integration_key:'kristina-telegram',provider_account:'shared-account',
    payment_destination:'shared-account',
  }}));
  const intake=calls.rpc.find(c=>c.name==='create_trusted_enquiry_intake');
  assert.equal(intake.args.p_source_key,'vladimir-website');
  assert.equal(intake.args.p_form_version,'booking-v1');
  assert.ok(!('p_artist_id' in intake.args));
  for(const key of ['artist_id','integration_key','provider_account','payment_destination']){
    assert.ok(!(key in intake.args.p_enquiry));
  }
  assert.match(calls.telegramUrls[0],/artist-test-token/);
  assert.ok(!calls.telegramUrls[0].includes('legacy-test-token'));
});

await test('the storage path is server-derived, never client-supplied', async () => {
  const calls = stubBackend();
  await send(enquiryForm());
  const uploaded = calls.uploads[0];
  assert.match(uploaded, /\/storage\/v1\/object\/crm-files\/clients\/[0-9a-f-]+\/enquiries\/[0-9a-f-]+\/references\/[0-9a-f-]+\.jpg$/);
  assert.ok(!uploaded.includes('reference-1.jpg'), 'the original filename is not in the path');
});

await test('a checksum is computed for every file', async () => {
  const calls = stubBackend();
  await send(enquiryForm());
  const intake = calls.rpc.find((c) => c.name === 'create_trusted_enquiry_intake');
  assert.match(intake.args.p_files[0].checksum, /^[a-f0-9]{64}$/);
});

// ---------------------------------------------------------------------------
// Durable intake — replay
// ---------------------------------------------------------------------------

await test('a replay of a completed enquiry returns the original reference and re-uploads nothing', async () => {
  const calls = stubBackend({ state: { replayed: true, intakeState: 'complete' } });
  const { response, payload } = await send(enquiryForm());

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.reference, 'ENQ-2026-0001');
  assert.equal(payload.replayed, true);
  assert.equal(calls.uploads.length, 0, 'nothing is re-uploaded');
  assert.equal(calls.rpc.filter((c) => c.name === 'finalize_enquiry_intake').length, 0);
});

await test('a replay of an unfinished enquiry resumes the upload', async () => {
  const calls = stubBackend({ state: { replayed: true, intakeState: 'files_pending' } });
  const { response, payload } = await send(enquiryForm());

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(calls.uploads.length, 1, 'the pending file is uploaded');
  assert.equal(calls.rpc.filter((c) => c.name === 'finalize_enquiry_intake').length, 1);
});

await test('a manifest whose order or descriptor changed is never uploaded', async () => {
  const calls = stubBackend({
    rpc: {
      create_trusted_enquiry_intake: async (args) => Response.json({
        enquiry_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        client_id: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        reference_number: 'ENQ-2026-0001',
        intake_state: 'files_pending',
        replayed: true,
        files: [{
          file_id: 'f1111111-1111-4111-8111-111111111111',
          ordinal: 1,
          storage_path: 'clients/cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee/enquiries/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/references/f1111111-1111-4111-8111-111111111111.jpg',
          upload_state: 'pending',
          mime_type: args.p_files[0].mime_type,
          safe_extension: args.p_files[0].safe_extension,
          byte_size: args.p_files[0].byte_size,
          checksum: args.p_files[0].checksum,
        }],
      }),
    },
  });
  const { response, payload } = await send(enquiryForm());
  assert.equal(response.status, 503);
  assert.equal(payload.code, 'manifest_mismatch');
  assert.equal(calls.uploads.length, 0);
});

// ---------------------------------------------------------------------------
// Durable intake — rejections
// ---------------------------------------------------------------------------

await test('a missing Origin is rejected before anything is called', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm(), { origin: null });
  assert.equal(response.status, 403);
  assert.equal(payload.code, 'origin_not_allowed');
  assert.equal(calls.rpc.length, 0);
  assert.equal(calls.uploads.length, 0);
});

await test('a disallowed Origin is rejected, not merely un-readable', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm(), { origin: 'https://evil.example' });
  assert.equal(response.status, 403);
  assert.equal(payload.code, 'origin_not_allowed');
  assert.equal(calls.rpc.length, 0);
});

await test('a preview origin is rejected unless that environment names it exactly', async () => {
  const calls = stubBackend();
  const { response } = await send(enquiryForm(), {
    origin: 'https://abc123.vishar-site.pages.dev',
    env: { ...env, VISHAR_ENVIRONMENT: 'preview' },
  });
  assert.equal(response.status, 403);
  assert.equal(calls.rpc.length, 0);
});

await test('an exact preview allow-list accepts its own origin', async () => {
  stubBackend();
  const previewOrigin = 'https://abc123.vishar-site.pages.dev';
  const { response } = await send(enquiryForm(), {
    origin: previewOrigin,
    env: {
      ...env,
      VISHAR_ENVIRONMENT: 'preview',
      ALLOWED_ORIGINS: previewOrigin,
    },
  });
  assert.equal(response.status, 200);
});

await test('an over-large declared body is rejected before parsing', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm(), {
    headers: { 'Content-Length': String(20 * 1024 * 1024) },
  });
  assert.equal(response.status, 413);
  assert.equal(payload.code, 'request_too_large');
  assert.equal(calls.rpc.length, 0);
});

await test('a chunked body is bounded even without Content-Length', async () => {
  const calls = stubBackend();
  const request = new Request(ENDPOINT, {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'multipart/form-data; boundary=bounded',
    },
    body: new Uint8Array(13 * 1024 * 1024 + 1),
  });
  assert.equal(request.headers.get('Content-Length'), null);
  const response = await worker.fetch(request, env);
  const payload = await response.json();
  assert.equal(response.status, 413);
  assert.equal(payload.code, 'request_too_large');
  assert.equal(calls.rpc.length, 0);
});

await test('malformed multipart is rejected', async () => {
  stubBackend();
  const request = new Request(ENDPOINT, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'multipart/form-data; boundary=----nope' },
    body: 'this is not a valid multipart body',
  });
  const response = await worker.fetch(request, env);
  const payload = await response.json();
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'malformed_multipart');
});

await test('missing trusted source configuration fails before database writes', async () => {
  const calls=stubBackend();
  const {response,payload}=await send(enquiryForm(),{env:{...env,BOOKING_SOURCE_KEY:''}});
  assert.equal(response.status,500);
  assert.equal(payload.code,'trusted_booking_source_not_configured');
  assert.equal(calls.rpc.length,0);
  assert.equal(calls.uploads.length,0);
  assert.equal(calls.telegram,0);
});

await test('a missing idempotency key is rejected', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({ fields: { idempotencyKey: 'not-a-uuid' } }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'invalid_idempotency_key');
  assert.equal(calls.rpc.length, 0);
});

await test('a missing required field is rejected', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({ fields: { placement: '' } }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'missing_required_field');
  assert.equal(calls.rpc.length, 0);
});

await test('the current privacy notice must be acknowledged', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({
    fields: { privacyAcknowledged: 'false' },
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'privacy_notice_not_acknowledged');
  assert.equal(calls.rpc.length, 0);
});

await test('an invalid email is rejected', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({ fields: { email: 'not-an-email' } }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'invalid_email');
});

await test('WhatsApp selected without a number is rejected', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({ fields: { preferredReply: 'WhatsApp', phone: '' } }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'missing_whatsapp_number');
  assert.equal(calls.telegram, 0);
});

await test('Instagram selected without a username is rejected', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({ fields: { preferredReply: 'Instagram', instagram: '' } }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'missing_instagram_username');
  assert.equal(calls.telegram, 0);
});

await test('four reference images are rejected', async () => {
  const calls = stubBackend();
  const files = Array.from({ length: 4 }, (_, i) => imageFile(JPEG, 'image/jpeg', `r${i}.jpg`));
  const { response, payload } = await send(enquiryForm({ files }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'invalid_file_count');
  assert.equal(calls.rpc.length, 0);
});

await test('zero reference images are rejected', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({ files: [] }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'invalid_file_count');
});

await test('an oversized file is rejected', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({ files: [oversizedJpeg()] }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'file_too_large');
  assert.equal(calls.uploads.length, 0);
});

await test('a disallowed declared MIME type is rejected', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({
    files: [imageFile(JPEG, 'image/gif', 'sneaky.gif')],
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'invalid_file_type');
});

await test('a false MIME type that disagrees with the bytes is rejected', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({
    files: [imageFile(PNG, 'image/jpeg', 'actually-a-png.jpg')],
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'file_content_mismatch');
  assert.equal(calls.uploads.length, 0);
});

await test('content that is not an image at all is rejected', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({
    files: [imageFile(NOT_AN_IMAGE, 'image/jpeg', 'payload.jpg')],
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'unrecognised_file_content');
});

await test('a disallowed file extension is rejected', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({
    files: [imageFile(JPEG, 'image/jpeg', 'reference.exe')],
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'invalid_file_extension');
});

await test('a missing file extension is rejected', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({
    files: [imageFile(JPEG, 'image/jpeg', 'reference')],
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'invalid_file_extension');
});

await test('the filename extension must agree with the image type', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm({
    files: [imageFile(PNG, 'image/png', 'reference.jpg')],
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'file_extension_mismatch');
});

await test('the honeypot answers as success and stores nothing', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm({ fields: { website: 'https://spam.example' } }));
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(calls.rpc.length, 0);
  assert.equal(calls.uploads.length, 0);
  assert.equal(calls.telegram, 0);
});

// ---------------------------------------------------------------------------
// Durable intake — failure handling
// ---------------------------------------------------------------------------

await test('a Supabase RPC failure returns a retryable error and stores nothing', async () => {
  const calls = stubBackend({
    rpc: { create_trusted_enquiry_intake: async () => new Response('{}', { status: 500 }) },
  });
  const { response, payload } = await send(enquiryForm());
  assert.equal(response.status, 503);
  assert.equal(payload.code, 'database_unavailable');
  assert.equal(calls.uploads.length, 0);
  assert.equal(calls.telegram, 0, 'nothing is announced that was not saved');
});

await test('failed valid Kristina intake is emailed once with consent and no CRM success claim', async () => {
  const calls = stubBackend({
    rpc: { create_trusted_enquiry_intake: async () => new Response('{}', {status:400}) },
  });
  const accepted = [];
  const mailEnv = {
    ...env, BOOKING_SOURCE_KEY:'kristina-website',
    ALLOWED_ORIGINS:'https://vishartattoo.com,https://www.kristinavishar.com',
    BOOKING_FALLBACK_ENABLED:'true',
    BOOKING_FALLBACK_GMAIL_SERVICE: {
      async deliverFailedBooking(p) {accepted.push(p);return {accepted:true,deduplicated:false};},
    },
  };
  const form=enquiryForm({fields:{privacyNoticeVersion:'2026-11-03'}});
  const {response,payload}=await send(form,{
    origin:'https://www.kristinavishar.com',env:mailEnv,
  });
  assert.equal(response.status,202);
  assert.equal(payload.ok,true);
  assert.equal(payload.saved,false);
  assert.equal(payload.emailFallback,true);
  assert.equal(accepted.length,1);
  assert.equal(accepted[0].artist,'kristina');
  assert.equal(accepted[0].idempotencyKey,'11111111-2222-4333-8444-555555555555');
  assert.equal(accepted[0].privacyAcknowledged,true);
  assert.equal(accepted[0].privacyNoticeVersion,'2026-11-03');
  assert.equal(accepted[0].files.length,1);
  assert.equal(accepted[0].attachments.length,1);
  assert.equal(accepted[0].attachments[0].mimeType,'image/jpeg');
  assert.ok(accepted[0].attachments[0].bytes instanceof Uint8Array);
  assert.equal(calls.uploads.length,0);
  assert.equal(calls.telegram,0);
  assert.ok(!capturedLines().some(s=>s.includes('client@example.test')||s.includes('Test Client')));
});

await test('a failed valid Vladimir intake uses Vladimir route and never leaks visitor-chosen recipients', async()=>{
  stubBackend({rpc:{create_trusted_enquiry_intake:async()=>new Response('{}',{status:503})}});
  const calls=[];
  const {response,payload}=await send(enquiryForm(),{
    env:{...env,BOOKING_FALLBACK_ENABLED:'true',BOOKING_FALLBACK_GMAIL_SERVICE:{async deliverFailedBooking(p){calls.push(p);return {accepted:true};}}},
  });
  assert.equal(response.status,202);
  assert.equal(payload.saved,false);
  assert.equal(calls[0].artist,'vladimir');
  assert.equal(calls[0].origin,'https://vishartattoo.com');
  assert.equal(calls.length,1);
});

await test('fallback failure preserves original database error and does not misreport rescue',async()=>{
  stubBackend({rpc:{create_trusted_enquiry_intake:async()=>new Response('{}',{status:500})}});
  const {response,payload}=await send(enquiryForm(),{
    env:{...env,BOOKING_FALLBACK_GMAIL_SERVICE:{
      async deliverFailedBooking(){return {accepted:false,errorCode:'booking_fallback_disabled'};},
    }},
  });
  assert.equal(response.status,503);
  assert.equal(payload.code,'database_unavailable');
});

await test('no fallback email for invalid privacy consent even with Gmail service bound',async()=>{
  const calls=[];
  stubBackend();
  const {response}=await send(enquiryForm({fields:{privacyAcknowledged:'false'}}),{
    env:{...env,BOOKING_FALLBACK_GMAIL_SERVICE:{async deliverFailedBooking(p){calls.push(p);return {accepted:true};}}},
  });
  assert.equal(response.status,400);
  assert.deepEqual(calls,[]);
});

await test('a rejected enquiry (4xx from the database) is not reported as retryable', async () => {
  stubBackend({
    rpc: { create_trusted_enquiry_intake: async () => new Response('{}', { status: 400 }) },
  });
  const { response, payload } = await send(enquiryForm());
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'enquiry_rejected');
});

await test('a total Storage failure cleans up and records a safe failure code', async () => {
  const calls = stubBackend({ uploadFailsAt: 1 });
  const { response, payload } = await send(enquiryForm());

  assert.equal(response.status, 503);
  assert.equal(payload.code, 'storage_upload_failed');
  const failure = calls.rpc.find((c) => c.name === 'fail_enquiry_intake');
  assert.ok(failure, 'the intake is marked failed');
  assert.equal(failure.args.p_error_code, 'storage_upload_failed');
  assert.equal(calls.rpc.filter((c) => c.name === 'finalize_enquiry_intake').length, 0);
  assert.equal(calls.telegram, 0);
});

await test('a later Storage failure keeps earlier ready object-manifest pairs', async () => {
  const calls = stubBackend({ uploadFailsAt: 2 });
  const files = [
    imageFile(JPEG, 'image/jpeg', 'a.jpg'),
    imageFile(JPEG, 'image/jpeg', 'b.jpg'),
    imageFile(JPEG, 'image/jpeg', 'c.jpg'),
  ];
  const { response, payload } = await send(enquiryForm({ files }));

  assert.equal(response.status, 503);
  assert.equal(payload.code, 'storage_upload_failed');
  assert.equal(calls.deletes.length, 0, 'an upload already marked ready is retained for retry');
  assert.equal(calls.rpc.filter((c) => c.name === 'finalize_enquiry_intake').length, 0);
});

await test('an upload is compensated after a definitive 4xx manifest rejection', async () => {
  const calls = stubBackend({
    rpc: {
      mark_enquiry_file_uploaded: async (_args, allCalls) => {
        const attempts = allCalls.rpc.filter((call) => call.name === 'mark_enquiry_file_uploaded').length;
        return attempts === 2
          ? new Response('{}', { status: 400 })
          : Response.json({ ok: true });
      },
    },
  });
  const files = [
    imageFile(JPEG, 'image/jpeg', 'a.jpg'),
    imageFile(JPEG, 'image/jpeg', 'b.jpg'),
  ];
  const { response, payload } = await send(enquiryForm({ files }));

  assert.equal(response.status, 503);
  assert.equal(payload.code, 'intake_finalisation_failed');
  assert.equal(calls.deletes.length, 1, 'only the uncommitted second upload is removed');
  assert.ok(calls.deletes[0].includes('f2222222-2222-4222-8222-222222222222'));
});

await test('an ambiguous 5xx manifest response never deletes a possibly committed object', async () => {
  const calls = stubBackend({
    rpc: {
      mark_enquiry_file_uploaded: async (_args, allCalls) => {
        const attempts = allCalls.rpc.filter((call) => call.name === 'mark_enquiry_file_uploaded').length;
        return attempts === 2
          ? new Response('{}', { status: 500 })
          : Response.json({ ok: true });
      },
    },
  });
  const files = [
    imageFile(JPEG, 'image/jpeg', 'a.jpg'),
    imageFile(JPEG, 'image/jpeg', 'b.jpg'),
  ];
  const { response, payload } = await send(enquiryForm({ files }));

  assert.equal(response.status, 503);
  assert.equal(payload.code, 'intake_finalisation_failed');
  assert.equal(calls.deletes.length, 0, 'a 5xx may follow a committed mark, so the object is retained');
});

await test('a lost manifest acknowledgement never deletes a possibly committed object', async () => {
  const calls = stubBackend({
    rpc: {
      mark_enquiry_file_uploaded: async () => {
        throw new TypeError('connection reset after commit');
      },
    },
  });
  const { response, payload } = await send(enquiryForm());

  assert.equal(response.status, 503);
  assert.equal(payload.code, 'intake_finalisation_failed');
  assert.equal(calls.deletes.length, 0, 'an unknown commit outcome must preserve the uploaded bytes');
});

await test('the enquiry survives a Storage failure so the same key can resume it', async () => {
  const calls = stubBackend({ uploadFailsAt: 1 });
  await send(enquiryForm());
  const intake = calls.rpc.find((c) => c.name === 'create_trusted_enquiry_intake');
  assert.ok(intake, 'the enquiry was still created');
  assert.equal(intake.args.p_idempotency_key, '11111111-2222-4333-8444-555555555555');
});

await test('a Telegram failure after a durable save still reports success', async () => {
  const calls = stubBackend({ telegramStatus: 502 });
  const { response, payload } = await send(enquiryForm());
  assert.equal(response.status, 200, 'the enquiry is saved, so the submission succeeded');
  assert.equal(payload.ok, true);
  assert.equal(payload.reference, 'ENQ-2026-0001');
  assert.equal(calls.rpc.filter((c) => c.name === 'finalize_enquiry_intake').length, 1);
  const attempt = calls.rpc.find((c) => c.name === 'record_outbox_attempt');
  assert.equal(attempt?.args.p_succeeded, false);
  assert.equal(attempt?.args.p_error_code, 'telegram_rejected');
});

await test('a missing artist route still reports a saved enquiry as success', async () => {
  const calls=stubBackend({rpc:{resolve_outbox_route:async()=>new Response('{}',{status:400})}});
  const {response,payload}=await send(enquiryForm());
  assert.equal(response.status,200);
  assert.equal(payload.ok,true);
  assert.equal(calls.telegram,0);
  const attempt=calls.rpc.find(c=>c.name==='record_outbox_attempt');
  assert.equal(attempt?.args.p_succeeded,false);
  assert.equal(attempt?.args.p_error_code,'provider_route_unavailable');
});

await test('an unreachable Telegram still reports success', async () => {
  stubBackend({ telegramThrows: true });
  const { response, payload } = await send(enquiryForm());
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
});

await test('an unconfigured Telegram does not block a booking', async () => {
  stubBackend();
  const { response, payload } = await send(enquiryForm(), {
    env: {
      SUPABASE_URL:env.SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY:env.SUPABASE_SERVICE_ROLE_KEY,
      BOOKING_SOURCE_KEY:env.BOOKING_SOURCE_KEY,
      BOOKING_FORM_VERSION:env.BOOKING_FORM_VERSION,
    },
  });
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
});

await test('a client identifier conflict is still a successful booking', async () => {
  const calls = stubBackend({ state: { clientConflict: true } });
  const { response, payload } = await send(enquiryForm());
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(calls.telegram, 1, 'the notification flags the conflict for review');
});

await test('a missing Supabase configuration refuses the route instead of degrading', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(enquiryForm(), {
    env: {
      BOOKING_SOURCE_KEY:env.BOOKING_SOURCE_KEY,
      BOOKING_FORM_VERSION:env.BOOKING_FORM_VERSION,
      TELEGRAM_BOT_TOKEN:'x',TELEGRAM_CHAT_ID:'y',
    },
  });
  assert.equal(response.status, 500);
  assert.equal(payload.code, 'supabase_not_configured');
  assert.equal(calls.telegram, 0, 'it must not silently fall back to Telegram-only');
});

// ---------------------------------------------------------------------------
// No secret leakage
// ---------------------------------------------------------------------------

await test('no response body contains a secret', async () => {
  const cases = [
    async () => send(enquiryForm()),
    async () => send(enquiryForm({ fields: { email: 'bad' } })),
    async () => send(enquiryForm(), { origin: 'https://evil.example' }),
  ];

  for (const run of cases) {
    stubBackend({ uploadFailsAt: 1 });
    const { payload } = await run();
    const text = JSON.stringify(payload);
    for (const secret of ['test-service-role-key', 'artist-test-token', 'artist-test-chat', 'legacy-test-token', 'legacy-test-chat']) {
      assert.ok(!text.includes(secret), `response leaked ${secret}`);
    }
  }
});

await test('no log line contains a secret or personal data', async () => {
  stubBackend({ uploadFailsAt: 1 });
  await send(enquiryForm({ fields: { email: 'private.person@example.test' } }));
  stubBackend();
  await send(enquiryForm());

  const lines = capturedLines();
  assert.ok(lines.length > 0, 'the intake produced structured logs');
  const forbidden = [
    'test-service-role-key', 'artist-test-token', 'artist-test-chat', 'legacy-test-token', 'legacy-test-chat',
    'private.person@example.test', 'Test Client', 'realistic raven',
    'reference-1.jpg', 'www.google.com',
  ];
  for (const line of lines) {
    for (const value of forbidden) {
      assert.ok(!line.includes(value), `log line leaked "${value}": ${line}`);
    }
  }
});

await test('the service-role key is only ever sent to Supabase', async () => {
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const headers = init.headers || {};
    const serialised = JSON.stringify(headers) + String(init.body ?? '');
    seen.push({ url: String(url), leaks: serialised.includes('test-service-role-key') });
    if (String(url).includes('/rest/v1/rpc/create_trusted_enquiry_intake')) {
      const args = JSON.parse(init.body);
      const file = args.p_files[0];
      return Response.json({
        enquiry_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        client_id: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        reference_number: 'ENQ-2026-0001',
        intake_state: 'files_pending',
        replayed: false,
        files: [{
          file_id: 'f1111111-1111-4111-8111-111111111111',
          ordinal: 0,
          storage_path: 'clients/cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee/enquiries/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/references/f1111111-1111-4111-8111-111111111111.jpg',
          upload_state: 'pending',
          mime_type: file.mime_type,
          safe_extension: file.safe_extension,
          byte_size: file.byte_size,
          checksum: file.checksum,
        }],
      });
    }
    if (String(url).includes('/rest/v1/rpc/finalize_enquiry_intake')) {
      return Response.json({
        enquiry_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        intake_state: 'complete',
        reference_number: 'ENQ-2026-0001',
        outbox_id: '0b0b0b0b-0000-4000-8000-000000000001',
        changed: true,
      });
    }
    if (String(url).includes('/rest/v1/rpc/resolve_outbox_route')) {
      return Response.json({
        outbox_id: '0b0b0b0b-0000-4000-8000-000000000001',
        artist_id: 'a1111111-1111-4111-8111-111111111111',
        kind: 'telegram_notification',
        integration_type: 'telegram',
        provider: 'telegram',
        integration_key: 'vladimir-telegram',
        external_account_label: 'Synthetic Vladimir notifications',
        configuration: { locale: 'en-GB' },
      });
    }
    return new Response('{}', { status: 200 });
  };

  await send(enquiryForm());
  for (const call of seen) {
    if (call.leaks) {
      assert.ok(call.url.startsWith('https://project.supabase.co'), `service key sent to ${call.url}`);
    }
  }
  assert.ok(seen.some((c) => c.url.includes('api.telegram.org')), 'Telegram was called');
  assert.ok(seen.filter((c) => c.url.includes('api.telegram.org')).every((c) => !c.leaks));
});

// ---------------------------------------------------------------------------
// Preserved routes
// ---------------------------------------------------------------------------

await test('the legacy JSON tattoo-enquiry shape gets an explicit 415', async () => {
  stubBackend();
  const { response, payload } = await sendJson({ type: 'tattoo-enquiry', name: 'X', images: [] });
  assert.equal(response.status, 415);
  assert.equal(payload.code, 'multipart_required');
  assert.match(payload.error, /refresh/i);
});

await test('lead keeps its contract', async () => {
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = { url: String(url), body: JSON.parse(init.body) };
    return new Response('{}', { status: 200 });
  };
  const { response, payload } = await sendJson({
    type: 'lead', name: 'Lead Person', contact: 'lead@example.test',
    preferredReply: 'Email', page: '/', originalIdea: 'A wolf', aiSummary: 'Wildlife realism',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(payload, { ok: true });
  assert.ok(sent.url.endsWith('/sendMessage'));
  assert.match(sent.body.text, /New tattoo idea from website/);
  assert.match(sent.body.text, /Contact: lead@example\.test/);
});

await test('lead without contact is still rejected the same way', async () => {
  globalThis.fetch = async () => { throw new Error('Telegram must not be called'); };
  const { response, payload } = await sendJson({ type: 'lead' });
  assert.equal(response.status, 400);
  assert.equal(payload.error, 'Contact is required.');
});

await test('sendIdea keeps its contract', async () => {
  globalThis.fetch = async () => new Response('{}', { status: 200 });
  const { response, payload } = await sendJson({ type: 'sendIdea', contact: 'idea@example.test' });
  assert.equal(response.status, 200);
  assert.deepEqual(payload, { ok: true });
});

await test('a Telegram failure on lead still surfaces the same 502 contract', async () => {
  globalThis.fetch = async () => Response.json({ ok: false, error_code: 400, description: 'chat not found' }, { status: 400 });
  const { response, payload } = await sendJson({ type: 'lead', contact: 'x@example.test' });
  assert.equal(response.status, 502);
  assert.equal(payload.ok, false);
  assert.equal(payload.telegramStatus, 400);
  assert.equal(payload.telegramError, 'chat not found');
});

await test('book-waitlist keeps its contract', async () => {
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response('{}', { status: 200 });
  };
  const { response, payload } = await sendJson({
    type: 'book-waitlist', name: 'Reader', email: 'reader@example.test',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(payload, { ok: true });
  assert.match(sent.text, /Book waitlist/);
  assert.match(sent.text, /Email: reader@example\.test/);
});

await test('book-waitlist still rejects an invalid email', async () => {
  globalThis.fetch = async () => { throw new Error('Telegram must not be called'); };
  const { response, payload } = await sendJson({ type: 'book-waitlist', email: 'nope' });
  assert.equal(response.status, 400);
  assert.equal(payload.error, 'A valid email is required.');
});

// Both public assistants pin Gemma 4 with thinking disabled. CRM still uses
// Llama Fast; this test checks the real root JSON route without sending a lead.
await test('the AI route keeps its contract on an active model', async () => {
  const seen = [];
  const aiEnv = {
    ...env,
    AI: {
      run: async (model, options) => {
        seen.push({ model, options });
        return { response: 'Concept: a raven.' };
      },
    },
  };
  globalThis.fetch = async () => { throw new Error('the AI route must not call fetch'); };

  const { response, payload } = await sendJson({ type: 'idea', message: 'A wolf' }, aiEnv);
  assert.equal(response.status, 200);
  assert.deepEqual(payload, { response: 'Concept: a raven.' });
  assert.equal(seen[0].model, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(seen[0].options.chat_template_kwargs?.enable_thinking, false);
  assert.equal(seen[0].options.messages[0].role, 'system');
  assert.match(seen[0].options.messages[0].content, /AI Concept Consultant for Vladimir Vishar/);
  assert.match(seen[0].options.messages[0].content, /Design feasibility and ageing/);
  assert.match(seen[0].options.messages[0].content, /suggest simplifying secondary elements or using a larger area/);
  assert.equal(seen[0].options.messages[1].content, 'A wolf');
});

await test('the aftercare assistant keeps studio guidance and selects Gemma 4', async () => {
  let systemPrompt = '', selected = '', options;
  const aiEnv = { ...env, AI: { run: async (model, input) => {
    selected = model;
    options = input;
    systemPrompt = input.messages[0].content;
    return { response: 'ok' };
  } } };
  await sendJson({ type: 'aftercare', message: 'Can I use normal soap?' }, aiEnv);
  assert.equal(selected, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(options.chat_template_kwargs?.enable_thinking, false);
  assert.match(systemPrompt, /aftercare assistant/);
  assert.match(systemPrompt, /mild fragrance-free soap/);
  assert.match(systemPrompt, /plain text, not Markdown/);
});

await test('OPTIONS and non-POST behaviour is unchanged', async () => {
  const preflight = await worker.fetch(
    new Request(ENDPOINT, { method: 'OPTIONS', headers: { Origin: ORIGIN } }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);

  const get = await worker.fetch(new Request(ENDPOINT, { method: 'GET' }), env);
  assert.equal(get.status, 405);
});

await test('malformed JSON is still rejected', async () => {
  const request = new Request(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: '{not json',
  });
  const response = await worker.fetch(request, env);
  const payload = await response.json();
  assert.equal(response.status, 400);
  assert.equal(payload.error, 'A valid JSON request is required.');
});

// ---------------------------------------------------------------------------
// Booking form v2: structured details, image roles, WhatsApp-first contact
// ---------------------------------------------------------------------------

const V2_FILE_IDS = [1, 2, 3, 4, 5, 6].map((n) => `f${String(n).repeat(7)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`);

function v2Details(overrides = {}) {
  return {
    areas: [{ region: 'arm', placements: ['forearm'], work: ['new'] }],
    styles: ['black_grey'],
    sizeNotes: 'Outer forearm, about 18 cm',
    ...overrides,
  };
}

function v2Form({ details = v2Details(), fields = {}, design = 1, existing = 0, extraFiles = [] } = {}) {
  const form = new FormData();
  const values = {
    idempotencyKey: '22222222-3333-4444-8555-666666666666',
    formSchema: 'enquiry-v2',
    projectDetails: JSON.stringify(details),
    name: 'Vera Client',
    email: 'vera@example.test',
    phone: '',
    preferredReply: 'Email',
    timing: 'Spring',
    idea: 'A realistic owl in soft light.',
    discoverySource: 'instagram',
    website: '',
    source: '/booking/',
    privacyAcknowledged: 'true',
    privacyNoticeVersion: '2026-09-09',
    ...fields,
  };
  for (const [key, value] of Object.entries(values)) form.append(key, value);
  for (let i = 0; i < design; i += 1) form.append('designReferences', imageFile(JPEG, 'image/jpeg', `design-${i}.jpg`), `design-${i}.jpg`);
  for (let i = 0; i < existing; i += 1) form.append('existingTattooPhotos', imageFile(PNG, 'image/png', `existing-${i}.png`), `existing-${i}.png`);
  for (const [name, file] of extraFiles) form.append(name, file, file.name);
  return form;
}

function intakeArgs(calls) {
  return calls.rpc.find((call) => call.name === 'create_trusted_enquiry_intake')?.args;
}

await test('v2: a new tattoo with one design reference is stored with structured details', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const { response, payload } = await send(v2Form());
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.equal(payload.ok, true);
  const args = intakeArgs(calls);
  assert.deepEqual(args.p_enquiry.project_details.areas, [
    { region: 'Arm', placements: ['Forearm'], work: ['New tattoo'] },
  ]);
  assert.deepEqual(args.p_enquiry.project_details.styles, ['Black & Grey realism']);
  assert.equal(args.p_enquiry.project_details.schema, 'enquiry-v2');
  assert.equal(args.p_enquiry.project_type, 'Black and grey realism');
  assert.equal(args.p_enquiry.placement, 'Arm: Forearm');
  assert.equal(args.p_enquiry.approximate_size, 'Outer forearm, about 18 cm');
  assert.equal(args.p_enquiry.cover_up, 'No');
  assert.equal(args.p_enquiry.idea, 'A realistic owl in soft light.');
  assert.deepEqual(args.p_files.map((file) => file.intake_role), ['design_reference']);
  assert.equal(calls.uploads.length, 1);
});

await test('v2: Kristina colour styles keep their own labels and her privacy notice version', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const details = v2Details({ styles: ['floral', 'watercolour'], sizeNotes: '10-15 cm' });
  const { response, payload } = await send(v2Form({ details, fields: { privacyNoticeVersion: '2026-10-12' } }));
  assert.equal(response.status, 200, JSON.stringify(payload));
  const args = intakeArgs(calls);
  assert.deepEqual(args.p_enquiry.project_details.styles, ['Floral / botanical', 'Watercolour']);
  assert.equal(args.p_enquiry.project_type, 'Floral / botanical + Watercolour');
  assert.equal(args.p_enquiry.approximate_size, '10-15 cm');
  assert.equal(args.p_enquiry.privacy_notice_version, '2026-10-12');
});

await test('v2: Kristina current November privacy notice is accepted from her Worker', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const details = v2Details({ styles: ['floral', 'watercolour'], sizeNotes: '10-15 cm' });
  const { response, payload } = await send(v2Form({
    details, fields: { privacyNoticeVersion: '2026-11-03' },
  }));
  assert.equal(response.status, 200, JSON.stringify(payload));
  const args = intakeArgs(calls);
  assert.equal(args.p_enquiry.privacy_acknowledged, true);
  assert.equal(args.p_enquiry.privacy_notice_version, '2026-11-03');
});

await test('v2: even the current notice requires explicit acknowledgement', async () => {
  stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const { response, payload } = await send(v2Form({
    fields: { privacyNoticeVersion: '2026-11-03', privacyAcknowledged: 'false' },
  }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'privacy_notice_not_acknowledged');
});

await test('v2: an unknown privacy notice version is still refused', async () => {
  stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const { response, payload } = await send(v2Form({ fields: { privacyNoticeVersion: '2026-10-11' } }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'privacy_notice_not_acknowledged');
});

await test('v2: Vladimir cover-up, rework and extension require both image categories', async () => {
  for (const work of ['cover_up', 'rework', 'extension']) {
    const details = v2Details({ areas: [{ region: 'arm', placements: ['forearm'], work: [work] }] });
    const refused = stubBackend();
    let result = await send(v2Form({ details, design: 0, existing: 1 }));
    assert.equal(result.response.status, 400);
    assert.equal(result.payload.code, 'missing_design_reference');
    result = await send(v2Form({ details, design: 1, existing: 0 }));
    assert.equal(result.payload.code, 'missing_existing_tattoo_photo');
    assert.equal(refused.rpc.length, 0);
    assert.equal(refused.uploads.length, 0);
    const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
    result = await send(v2Form({ details, design: 1, existing: 1 }));
    assert.equal(result.response.status, 200, JSON.stringify(result.payload));
    const args = intakeArgs(calls);
    assert.deepEqual(args.p_enquiry.project_details.imageRequirements, { designReference: true, existingTattooPhoto: true });
    assert.deepEqual(args.p_files.map(file => file.intake_role), ['design_reference', 'existing_tattoo']);
  }
});

await test('v2: the other artist can still submit a plain cover-up with the existing photo', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const details = v2Details({ areas: [{ region: 'arm', placements: ['forearm'], work: ['cover_up'] }] });
  const result = await send(v2Form({ details, design: 0, existing: 1 }), {
    origin: 'https://www.kristinavishar.com',
    env: { ...env, BOOKING_SOURCE_KEY: 'kristina-website', ALLOWED_ORIGINS: 'https://www.kristinavishar.com' },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.payload));
  assert.deepEqual(intakeArgs(calls).p_enquiry.project_details.imageRequirements, { designReference: false, existingTattooPhoto: true });
});

await test('v2: optional placement uses existing catalogue fallback without losing work type', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const details = v2Details({ areas: [{ region: 'other', placements: [], otherPlacement: 'Placement not decided yet', work: ['cover_up'] }], sizeNotes: '' });
  const result = await send(v2Form({ details, design: 1, existing: 1 }));
  assert.equal(result.response.status, 200, JSON.stringify(result.payload));
  assert.equal(intakeArgs(calls).p_enquiry.cover_up, 'Yes');
  assert.equal(intakeArgs(calls).p_enquiry.approximate_size, 'Not specified');
  assert.deepEqual(intakeArgs(calls).p_enquiry.project_details.imageRequirements, { designReference: true, existingTattooPhoto: true });
});

await test('v2: full sleeve with a cover-up requires both image categories', async () => {
  stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const details = v2Details({ areas: [{ region: 'arm', placements: ['full_sleeve', 'forearm'], work: ['cover_up'] }] });
  let result = await send(v2Form({ details, design: 0, existing: 1 }));
  assert.equal(result.response.status, 400);
  assert.equal(result.payload.code, 'missing_design_reference');
  result = await send(v2Form({ details, design: 1, existing: 0 }));
  assert.equal(result.payload.code, 'missing_existing_tattoo_photo');
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  result = await send(v2Form({ details, design: 1, existing: 2 }));
  assert.equal(result.response.status, 200, JSON.stringify(result.payload));
  const args = intakeArgs(calls);
  assert.equal(args.p_enquiry.placement, 'Arm: Full sleeve, Forearm');
  assert.deepEqual(args.p_files.map((file) => file.intake_role), ['design_reference', 'existing_tattoo', 'existing_tattoo']);
});

await test('v2: full sleeve with rework and extension keeps every work type', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const details = v2Details({ areas: [{ region: 'arm', placements: ['full_sleeve'], work: ['rework', 'extension'] }] });
  const { response, payload } = await send(v2Form({ details, design: 2, existing: 2 }));
  assert.equal(response.status, 200, JSON.stringify(payload));
  const args = intakeArgs(calls);
  assert.deepEqual(args.p_enquiry.project_details.areas[0].work, ['Rework', 'Extension']);
  assert.equal(args.p_enquiry.cover_up, 'Existing tattoo');
  assert.equal(args.p_enquiry.project_type, 'Large-scale project / sleeve');
});

await test('v2: arm and leg keep separate work types in one enquiry', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const details = v2Details({
    areas: [
      { region: 'arm', placements: ['upper_arm'], work: ['new'] },
      { region: 'leg', placements: ['calf'], work: ['cover_up'] },
    ],
    styles: ['black_grey', 'colour'],
  });
  const { response, payload } = await send(v2Form({ details, design: 1, existing: 1 }));
  assert.equal(response.status, 200, JSON.stringify(payload));
  const args = intakeArgs(calls);
  assert.equal(calls.rpc.filter((call) => call.name === 'create_trusted_enquiry_intake').length, 1);
  assert.deepEqual(args.p_enquiry.project_details.areas.map((area) => area.work), [['New tattoo'], ['Cover-up']]);
  assert.deepEqual(args.p_enquiry.project_details.styles, ['Black & Grey realism', 'Colour realism']);
  assert.equal(args.p_enquiry.placement, 'Arm: Upper arm; Leg: Calf');
});

await test('v2: a new tattoo without a design reference is rejected before any write', async () => {
  const calls = stubBackend();
  const { response, payload } = await send(v2Form({ design: 0, existing: 1 }));
  assert.equal(response.status, 400);
  assert.equal(payload.code, 'missing_design_reference');
  assert.equal(calls.rpc.length, 0);
  assert.equal(calls.uploads.length, 0);
});

await test('v2: exclusive and unknown choices are refused', async () => {
  stubBackend();
  for (const details of [
    v2Details({ areas: [{ region: 'arm', placements: ['forearm'], work: ['new', 'cover_up'] }] }),
    v2Details({ styles: ['not_sure', 'colour'] }),
    v2Details({ areas: [{ region: 'arm', placements: ['half_sleeve', 'full_sleeve'], work: ['new'] }] }),
    v2Details({ areas: [{ region: 'arm', placements: ['calf'], work: ['new'] }] }),
    v2Details({ areas: [{ region: 'arm', placements: ['forearm'], work: ['new'] }, { region: 'arm', placements: ['wrist'], work: ['new'] }] }),
    v2Details({ areas: [] }),
    v2Details({ areas: [{ region: 'other', placements: [], work: ['new'] }] }),
  ]) {
    const { response, payload } = await send(v2Form({ details }));
    assert.equal(response.status, 400, JSON.stringify(details));
    assert.ok(payload.code, JSON.stringify(payload));
  }
  const { response } = await send(v2Form({ fields: { projectDetails: '{not json' } }));
  assert.equal(response.status, 400);
});

await test('v2: WhatsApp-first enquiry still requires a valid email on public self-service', async () => {
  let calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  let result = await send(v2Form({ fields: { preferredReply: 'WhatsApp', email: '', phone: '07700 900123' } }));
  assert.equal(result.response.status, 400);
  assert.equal(result.payload.code, 'invalid_email');
  assert.equal(calls.rpc.length, 0, 'default phase refuses receipt writes against the old DB');

  // Historical pre-rollout v2 WhatsApp receipt with matching idempotency key reconciles cleanly.
  calls = stubBackend({
    state: {
      replayed: true,
      intakeState: 'complete',
      enquiryId: '11111111-1111-4111-8111-111111111119',
      referenceNumber: 'ENQ-2026-0998',
      fileIds: V2_FILE_IDS,
    },
  });
  result = await send(v2Form({ fields: { preferredReply: 'WhatsApp', email: '', phone: '07700 900123' } }), {env:{...env,BOOKING_GUARDED_LEGACY_EMAIL_REPLAY:'true'}});
  assert.equal(result.response.status, 200, JSON.stringify(result.payload));
  assert.equal(result.payload.replayed, true);
  assert.equal(result.payload.reference, 'ENQ-2026-0001');

  calls = stubBackend();
  result = await send(v2Form({ fields: { preferredReply: 'WhatsApp', email: '   ', phone: '+34612345678' } }));
  assert.equal(result.response.status, 400);
  assert.equal(result.payload.code, 'invalid_email');

  calls = stubBackend();
  result = await send(v2Form({ fields: { preferredReply: 'WhatsApp', email: 'broken', phone: '+34612345678' } }));
  assert.equal(result.payload.code, 'invalid_email');
  assert.equal(calls.rpc.length, 0);

  calls = stubBackend();
  result = await send(v2Form({ fields: { preferredReply: 'Email', email: '', phone: '+34612345678' } }));
  assert.equal(result.payload.code, 'invalid_email');
  assert.equal(calls.rpc.length, 0);

  calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  result = await send(v2Form({ fields: { preferredReply: 'WhatsApp', email: 'vera@example.test', phone: '07700 900123' } }));
  assert.equal(result.response.status, 200, JSON.stringify(result.payload));
  const args = intakeArgs(calls);
  assert.equal(args.p_client.email, 'vera@example.test');
  assert.equal(args.p_client.phone, '+447700900123');
  assert.equal(args.p_client.preferred_contact, 'WhatsApp');
});

await test('v2: pre-migration Worker rejects blank email without a persistence call or emergency email', async () => {
  const calls = stubBackend({ state: { replayed: false, fileIds: V2_FILE_IDS } });
  let fallbackCalls = 0;
  const {response,payload} = await send(
    v2Form({fields:{preferredReply:'WhatsApp',email:'',phone:'07700 900123'}}),
    {env:{...env,BOOKING_FALLBACK_ENABLED:'true',BOOKING_FALLBACK_GMAIL_SERVICE:{
      async deliverFailedBooking(){fallbackCalls += 1;return {accepted:true};},
    }}},
  );
  assert.equal(response.status,400,JSON.stringify(payload));
  assert.equal(payload.code,'invalid_email');
  assert.deepEqual(calls.rpc,[]);
  assert.equal(fallbackCalls,0);
});

await test('v2: blank-email WhatsApp outage does not enter Gmail fallback while valid-email outage still falls back', async () => {
  let fallbackCalls = 0;
  const fallbackEnv = {
    ...env,
    BOOKING_FALLBACK_ENABLED: 'true',
    BOOKING_GUARDED_LEGACY_EMAIL_REPLAY: 'true',
    BOOKING_FALLBACK_GMAIL_SERVICE: {
      async deliverFailedBooking() {
        fallbackCalls += 1;
        return { accepted: true, deduplicated: false };
      },
    },
  };

  stubBackend({
    rpc: {
      create_trusted_enquiry_intake: () => new Response('upstream unavailable', { status: 503 }),
    },
  });
  let result = await send(
    v2Form({ fields: { preferredReply: 'WhatsApp', email: '', phone: '07700 900123' } }),
    { env: fallbackEnv },
  );
  assert.equal(result.response.status, 503);
  assert.equal(fallbackCalls, 0);

  result = await send(
    v2Form({ fields: { preferredReply: 'WhatsApp', email: 'vera@example.test', phone: '07700 900123' } }),
    { env: fallbackEnv },
  );
  assert.equal(result.response.status, 202);
  assert.equal(result.payload.emailFallback, true);
  assert.equal(fallbackCalls, 1);

  fallbackCalls = 0;
  stubBackend({
    state: {
      replayed: true,
      intakeState: 'complete',
      enquiryId: '11111111-1111-4111-8111-111111111119',
      fileIds: V2_FILE_IDS,
    },
  });
  result = await send(
    v2Form({ fields: { preferredReply: 'WhatsApp', email: '', phone: '07700 900123' } }),
    { env: fallbackEnv },
  );
  assert.equal(result.response.status, 200);
  assert.equal(result.payload.replayed, true);
  assert.equal(fallbackCalls, 0);
});

await test('v2: guarded missing-email refusal is exact and cannot mask an outage', async () => {
  const rejection = 'a valid client email is required';
  const replayEnv = { ...env, BOOKING_GUARDED_LEGACY_EMAIL_REPLAY: 'true' };
  for (const [status, message, expectedStatus, expectedCode] of [
    [400, rejection, 400, 'invalid_email'],
    [400, 'idempotency key was reused with a different manual intake payload', 400, 'enquiry_rejected'],
    [503, rejection, 503, 'database_unavailable'],
    [429, rejection, 503, 'database_unavailable'],
  ]) {
    stubBackend({
      rpc: {
        create_trusted_enquiry_intake: () => Response.json(
          { code: '22023', message, details: 'synthetic-must-not-escape', hint: null },
          { status },
        ),
      },
    });
    const result = await send(
      v2Form({ fields: { preferredReply: 'WhatsApp', email: '', phone: '07700 900123' } }),
      { env: replayEnv },
    );
    assert.equal(result.response.status, expectedStatus, JSON.stringify(result.payload));
    assert.equal(result.payload.code, expectedCode);
    assert.equal(JSON.stringify(result.payload).includes('synthetic-must-not-escape'), false);
  }
});

await test('v2: email first with a backup WhatsApp keeps both contacts', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  const { response } = await send(v2Form({ fields: { preferredReply: 'Email', phone: '+34 612 345 678' } }));
  assert.equal(response.status, 200);
  const args = intakeArgs(calls);
  assert.equal(args.p_client.email, 'vera@example.test');
  assert.equal(args.p_client.phone, '+34612345678');
});

await test('v2: image counts are capped per section and in total', async () => {
  stubBackend();
  let result = await send(v2Form({ design: 5 }));
  assert.equal(result.payload.code, 'invalid_file_count');
  const details = v2Details({ areas: [{ region: 'arm', placements: ['full_sleeve'], work: ['cover_up'] }] });
  result = await send(v2Form({ details, design: 4, existing: 3 }));
  assert.equal(result.payload.code, 'invalid_file_count');
  result = await send(v2Form({ extraFiles: [['references', imageFile(JPEG, 'image/jpeg', 'legacy.jpg')]] }));
  assert.equal(result.payload.code, 'invalid_file_count');
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  result = await send(v2Form({ details, design: 3, existing: 3 }));
  assert.equal(result.response.status, 200, JSON.stringify(result.payload));
  assert.equal(calls.uploads.length, 6);
});

await test('v2: a legacy payload sends no project_details or intake_role keys', async () => {
  const calls = stubBackend();
  const { response } = await send(enquiryForm());
  assert.equal(response.status, 200);
  const args = intakeArgs(calls);
  assert.equal('project_details' in args.p_enquiry, false);
  assert.equal(args.p_files.some((file) => 'intake_role' in file), false);
  assert.equal(args.p_client.email, 'client@example.test');
});

await test('v2: client-supplied legacy fields are ignored in favour of derived values', async () => {
  const calls = stubBackend({ state: { fileIds: V2_FILE_IDS } });
  await send(v2Form({ fields: { projectType: 'Portrait', placement: 'Moon', size: '1 km', coverUp: 'No' } }));
  const args = intakeArgs(calls);
  assert.equal(args.p_enquiry.project_type, 'Black and grey realism');
  assert.equal(args.p_enquiry.placement, 'Arm: Forearm');
});

await test('v2: the preflight path accepts a structured payload without files', async () => {
  const calls = stubBackend();
  const form = v2Form({ design: 0, fields: { preflight: '1', referenceCount: '1' } });
  const request = new Request(`${ENDPOINT}?preflight=1`, { method: 'POST', headers: { Origin: ORIGIN }, body: form });
  const response = await worker.fetch(request, env);
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.equal(payload.ok, true);
  assert.ok(payload.preflight);
  assert.equal(calls.rpc.some((call) => call.name === 'create_trusted_enquiry_intake'), false);
});

// Diagnostic submissions can never silently become normal bookings.
const { validateDiagnosticBooking, DIAGNOSTIC_EMAIL, DIAGNOSTIC_FIELD } =
  await import(pathToFileURL(path.join(rootDir, 'workers/lib/diagnostic-booking-validation.js')).href);
const diagnosticGrant = {
  diagnosticOnly: true, sourceKey: 'vladimir-website', origin: ORIGIN,
  eventId: '22222222-3333-4444-8555-666666666666',
};
const diagnosticFields = { email: DIAGNOSTIC_EMAIL, name: 'Diagnostic fixture', metaAdsMeasurementConsent: 'granted', metaAdsSourceUrl: ORIGIN+'/booking/' };

await test('diagnostic marker is rejected by normal intake even when blank or malformed', async () => {
  for (const value of ['', 'invalid-token']) {
    const calls = stubBackend();
    let fallback = 0;
    const form = v2Form({ fields: { ...diagnosticFields, [DIAGNOSTIC_FIELD]: value } });
    const { response, payload } = await send(form, {
      env: { ...env, BOOKING_FALLBACK_ENABLED: 'true',
        BOOKING_FALLBACK_GMAIL_SERVICE: { async deliverFailedBooking() { fallback += 1; } } },
    });
    assert.equal(response.status, 400, JSON.stringify(payload));
    assert.equal(payload.code, 'diagnostic_route_required');
    assert.equal(calls.rpc.length, 0);
    assert.equal(calls.uploads.length, 0);
    assert.equal(calls.telegram, 0);
    assert.equal(fallback, 0);
  }
});

await test('diagnostic validation shares v2 checks and emits redacted evidence without writes', async () => {
  const calls = stubBackend();
  const form = v2Form({ fields: { ...diagnosticFields, idea: 'Private idea should not survive', metaAdsFbp: 'private-cookie' } });
  const result = await validateDiagnosticBooking(form, diagnosticGrant);
  assert.equal(result.eventId, diagnosticGrant.eventId);
  assert.equal(result.formSchema, 'enquiry-v2');
  assert.equal(result.consentGranted, true);
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].mimeType, 'image/jpeg');
  assert.match(result.files[0].checksum, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(result.files[0]).sort(), ['byteSize', 'checksum', 'mimeType', 'role']);
  assert.doesNotMatch(JSON.stringify(result), /Private idea|private-cookie|Diagnostic fixture|example.invalid|design-0/);
  assert.equal(calls.rpc.length, 0);
  assert.equal(calls.uploads.length, 0);
  assert.equal(calls.telegram, 0);
});

await test('diagnostics refuse wrong artist/source, event id, real contact, or missing reference', async () => {
  const calls = stubBackend();
  for (const grant of [null, {...diagnosticGrant, diagnosticOnly:false}, {...diagnosticGrant, sourceKey:'kristina-website'}, {...diagnosticGrant, eventId:'11111111-2222-4333-8444-555555555555'}]) {
    await assert.rejects(() => validateDiagnosticBooking(v2Form({ fields: diagnosticFields }), grant));
  }
  await assert.rejects(() => validateDiagnosticBooking(v2Form({ fields: {...diagnosticFields, email:'real@example.com'} }), diagnosticGrant));
  await assert.rejects(() => validateDiagnosticBooking(v2Form({ fields: {...diagnosticFields, phone:'+447700900123'} }), diagnosticGrant));
  await assert.rejects(() => validateDiagnosticBooking(v2Form({ fields: diagnosticFields, design: 0 }), diagnosticGrant));
  const denied = await validateDiagnosticBooking(v2Form({ fields: {...diagnosticFields, metaAdsMeasurementConsent:'denied'} }), diagnosticGrant);
  assert.equal(denied.consentGranted, false);
  for (const source of ['', 'https://example.invalid/booking/', ORIGIN+'/other/']) {
    const invalid = await validateDiagnosticBooking(v2Form({fields:{...diagnosticFields,metaAdsSourceUrl:source}}),diagnosticGrant);
    assert.equal(invalid.consentGranted,false);
  }
  const duplicated=v2Form({fields:diagnosticFields});
  duplicated.append('metaAdsMeasurementConsent','denied');
  assert.equal((await validateDiagnosticBooking(duplicated,diagnosticGrant)).consentGranted,false);
  assert.equal(calls.rpc.length, 0);
  assert.equal(calls.uploads.length, 0);
  assert.equal(calls.telegram, 0);
});

const { handleDiagnosticIntake } = await import(pathToFileURL(path.join(rootDir, 'workers/routes/meta-booking-diagnostics.js')).href);
const diagToken = 'a'.repeat(64);
const diagRun = {
  ...diagnosticGrant,
  artistId: '11111111-1111-4111-8111-111111111111',
  bookingSourceId: '22222222-2222-4222-8222-222222222222',
  datasetId: '2246231750105085', graphApiVersion: 'v26.0', testEventCode: 'TEST12345',
};
const diagEnv = { META_BOOKING_DIAGNOSTICS_ENABLED: 'true', META_DIAGNOSTIC_ISOLATED_DATASET_ID: '2246231750105085' };
function diagnosticRequest(fields = {}, options = {}) {
  return new Request(ENDPOINT + 'diagnostic-booking', {
    method: 'POST', headers: { Origin: ORIGIN },
    body: v2Form({ fields: { ...diagnosticFields, [DIAGNOSTIC_FIELD]: diagToken, ...fields }, ...options }),
  });
}
function diagnosticAdapters() {
  const calls = { claims: [], writes: [] };
  return {
    calls,
    async claimRun(value) { calls.claims.push(value); return diagRun; },
    async persistEvidence(value) {
      calls.writes.push(value);
      return { eventId: value.eventId, consentGranted: value.consentGranted, intakeState: 'complete' };
    },
  };
}

await test('diagnostic route refuses disabled, malformed and unauthorized requests before persistence', async () => {
  const adapters = diagnosticAdapters();
  assert.equal((await handleDiagnosticIntake(diagnosticRequest(), {}, adapters)).status, 404);
  assert.equal((await handleDiagnosticIntake(diagnosticRequest({[DIAGNOSTIC_FIELD]:''}), diagEnv, adapters)).status, 403);
  assert.equal(adapters.calls.claims.length, 0);
  assert.equal((await handleDiagnosticIntake(diagnosticRequest(), diagEnv, { ...adapters, claimRun: async () => null })).status, 403);
  assert.equal((await handleDiagnosticIntake(diagnosticRequest(), diagEnv, {...adapters,claimRun:async()=>({...diagRun,datasetId:'2163876287819749'})})).status,403);
  assert.equal((await handleDiagnosticIntake(diagnosticRequest(), {...diagEnv,META_DIAGNOSTIC_ISOLATED_DATASET_ID:undefined}, adapters)).status,403);
  assert.equal(adapters.calls.writes.length, 0);
});

await test('diagnostic intake returns success only after redacted evidence is persisted', async () => {
  const backend = stubBackend();
  const adapters = diagnosticAdapters();
  const response = await handleDiagnosticIntake(diagnosticRequest({ idea: 'private text' }), diagEnv, adapters);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, diagnosticOnly: true, eventId: diagRun.eventId,
    intakeState: 'complete', consentGranted: true, browserLeadAllowed: false });
  assert.equal(adapters.calls.claims.length, 1);
  assert.equal(adapters.calls.writes.length, 1);
  assert.deepEqual(Object.keys(adapters.calls.writes[0]).sort(), ['consentGranted','eventId','formSchema','referenceCount']);
  assert.equal(adapters.calls.writes[0].referenceCount, 1);
  assert.doesNotMatch(JSON.stringify(adapters.calls.writes), /private text|example.invalid|TEST12345|aaaaaaaaaaaaaaaa/);
  assert.equal(backend.rpc.length, 0);
  assert.equal(backend.uploads.length, 0);
  assert.equal(backend.telegram, 0);
});

await test('diagnostic intake never reports success on invalid form, ambiguous persistence or a replayed claim', async () => {
  const adapters = diagnosticAdapters();
  assert.equal((await handleDiagnosticIntake(diagnosticRequest({}, {design:0}), diagEnv, adapters)).status, 400);
  assert.equal(adapters.calls.writes.length, 0);
  const failed = await handleDiagnosticIntake(diagnosticRequest(), diagEnv, {...adapters,persistEvidence:async()=>null});
  assert.equal(failed.status, 503);
  const replay = await handleDiagnosticIntake(diagnosticRequest(), diagEnv, {...adapters,claimRun:async()=>{throw Error('replay')}});
  assert.equal(replay.status, 403);
  assert.equal(adapters.calls.writes.length, 0);
  const denied = await handleDiagnosticIntake(diagnosticRequest({metaAdsMeasurementConsent:'denied'}), diagEnv, adapters);
  assert.equal(denied.status, 200);
  assert.equal((await denied.json()).browserLeadAllowed, false);
  assert.equal(adapters.calls.writes[0].consentGranted, false);
});

const { META_DIAGNOSTIC_PATH, handleMetaDiagnosticRequest } = await import(pathToFileURL(path.join(rootDir, 'workers/routes/meta-booking-diagnostics.js')).href);
const diagnosticEntry = (await import(pathToFileURL(path.join(rootDir,'workers/tattooai-entry.js')).href)).default;
function diagRouteRequest({origin=ORIGIN,method='POST',query='',fields={}}={}) {
  return new Request('https://api.vishartattoo.com'+META_DIAGNOSTIC_PATH+query,{
    method,headers:{Origin:origin,'CF-Connecting-IP':'192.0.2.1',...(method==='OPTIONS'?{'Access-Control-Request-Method':'POST'}:{})},
    ...(method==='POST'?{body:v2Form({fields:{...diagnosticFields,[DIAGNOSTIC_FIELD]:diagToken,...fields}})}:{})
  });
}
await test('diagnostic entry is dormant by default, exact-origin only, and fail-closed without its limiter', async () => {
  assert.equal((await diagnosticEntry.fetch(diagRouteRequest(),{},{})).status,404);
  assert.equal((await handleMetaDiagnosticRequest(diagRouteRequest({origin:'https://example.invalid'}),diagEnv)).status,403);
  assert.equal((await handleMetaDiagnosticRequest(diagRouteRequest({query:'?test=1'}),diagEnv)).status,404);
  assert.equal((await handleMetaDiagnosticRequest(diagRouteRequest(),diagEnv)).status,503);
  const preflight=await handleMetaDiagnosticRequest(diagRouteRequest({method:'OPTIONS'}),diagEnv);
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),ORIGIN);
  const limited=await handleMetaDiagnosticRequest(diagRouteRequest(),{...diagEnv,META_DIAGNOSTIC_RATE_LIMIT:{limit:async()=>({success:false})}});
  assert.equal(limited.status,429);
});

await test('diagnostic HTTP endpoint persists through fixed backend RPCs without emitting browser or server Lead', async () => {
  const calls=[];
  const response=await handleMetaDiagnosticRequest(diagRouteRequest(),{
    ...diagEnv,SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-backend-key',
    META_DIAGNOSTIC_RATE_LIMIT:{limit:async()=>({success:true})},
  },{fetchImpl:async(url,init)=>{
    const name=new URL(url).pathname.split('/').pop();
    calls.push(name);
    if(name==='service_claim_meta_booking_diagnostic')return Response.json(diagRun);
    if(name==='service_persist_meta_booking_diagnostic')return Response.json({eventId:diagRun.eventId,intakeState:'complete',consentGranted:true});
    throw Error('Unexpected network call');
  }});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),ORIGIN);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const result=await response.json();
  assert.equal(result.browserLeadAllowed,false);
  assert.deepEqual(calls,['service_claim_meta_booking_diagnostic','service_persist_meta_booking_diagnostic']);
  assert.doesNotMatch(JSON.stringify(result),/TEST12345|aaaaaaaaaaaaaaaa/);
});

const { startChatGptMetaDiagnostic }=await import(pathToFileURL(path.join(rootDir,'workers/lib/meta-diagnostic-orchestrator.js')).href);
await test('ChatGPT diagnostic orchestrator never returns credentials or claims browser verification',async()=>{
  const adapters=diagnosticAdapters();
  const result=await startChatGptMetaDiagnostic({...diagEnv,META_BOOKING_DIAGNOSTICS_CHATGPT_ENABLED:'true'},{
    authorizeTestContext:async()=>({ownerAuthorized:true,testSessionAuthorized:true,artistId:diagRun.artistId,
      testEventCode:'TEST12345',consentGranted:true}),
    issueRun:async()=>({eventId:diagRun.eventId,token:diagToken}),
    backend:adapters,
  });
  assert.deepEqual(result,{outcome:'intake_recorded',eventId:diagRun.eventId,consentGranted:true,
    syntheticFixture:true,realBrowserFormVerified:false,providerReceiptVerified:false,
    browserLeadVerified:false,deduplicationVerified:false});
  assert.equal(adapters.calls.writes.length,1);
  assert.doesNotMatch(JSON.stringify(result),/TEST12345|aaaaaaaaaaaaaaaa|example.invalid/);
});
await test('ChatGPT diagnostic start fails closed without explicit authorized test context',async()=>{
  let issues=0;
  const options={authorizeTestContext:async()=>({ownerAuthorized:true,testSessionAuthorized:false,
    artistId:diagRun.artistId,testEventCode:'TEST12345',consentGranted:true}),
    issueRun:async()=>{issues+=1;return {eventId:diagRun.eventId,token:diagToken};},backend:diagnosticAdapters()};
  assert.deepEqual(await startChatGptMetaDiagnostic(diagEnv,options),{outcome:'unavailable'});
  assert.deepEqual(await startChatGptMetaDiagnostic({...diagEnv,META_BOOKING_DIAGNOSTICS_CHATGPT_ENABLED:'true'},options),{outcome:'unavailable'});
  assert.equal(issues,0);
});

const { handleMetaDiagnosticMcpRequest }=await import(pathToFileURL(path.join(rootDir,'workers/lib/meta-diagnostic-mcp-gateway.js')).href);
await test('native diagnostic gateway uses signed actor context, exact RPCs and backend-only intake',async()=>{
  const actorClient='test-plugin-client';
  const base64url=value=>btoa(JSON.stringify(value)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
  const token=[base64url({alg:'RS256'}),base64url({client_id:actorClient}),'test-signature'].join('.');
  const context={active_artist_id:diagRun.artistId,requires_selection:false,artists:[{id:diagRun.artistId,slug:'vladimir'}]};
  const clock=Date.parse('2026-11-30T22:00:00Z');
  const gatewayEnv={...diagEnv,META_BOOKING_DIAGNOSTICS_CHATGPT_ENABLED:'true',
    SUPABASE_URL:'https://project.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test_value_1234567890',
    SUPABASE_SERVICE_ROLE_KEY:'test-backend-key',MCP_PLUGIN_OAUTH_CLIENT_ID:actorClient,
    META_DIAGNOSTIC_ISOLATED_DATASET_ID:'2246231750105085',
    META_DIAGNOSTIC_VERIFIED_TEST_DATASET_ID:'2246231750105085',
    META_DIAGNOSTIC_VERIFIED_TEST_CODE:'TEST12345',
    META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT:new Date(clock+600000).toISOString()};
  function request(host='tattooai.internal',args={scenario:'consent_granted'},suffix='start'){
    return new Request('https://'+host+'/internal/meta-booking-diagnostic/'+suffix,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(args)});
  }
  const calls=[];
  const dependencies={now:()=>clock,fetchImpl:async(url,init)=>{
    const name=new URL(url).pathname.split('/').pop();
    calls.push(name);
    const actorCall=!name.startsWith('service_');
    const headers=new Headers(init.headers);
    assert.equal(headers.get('authorization'),actorCall?'Bearer '+token:'Bearer test-backend-key');
    switch(name){
      case 'gpt_artist_context':return Response.json(context);
      case 'is_owner':return Response.json(true);
      case 'issue_meta_booking_diagnostic':return Response.json({eventId:diagRun.eventId,token:diagToken,datasetId:'2246231750105085'});
      case 'service_claim_meta_booking_diagnostic':return Response.json(diagRun);
      case 'service_persist_meta_booking_diagnostic':return Response.json({eventId:diagRun.eventId,intakeState:'complete',consentGranted:true});
      default:throw Error('Unexpected RPC');
    }
  }};
  assert.equal((await diagnosticEntry.fetch(request('api.vishartattoo.com'),gatewayEnv,{})).status,404);
  assert.equal((await handleMetaDiagnosticMcpRequest(request(),{...gatewayEnv,META_BOOKING_DIAGNOSTICS_CHATGPT_ENABLED:'false'},dependencies)).status,404);
  assert.equal((await handleMetaDiagnosticMcpRequest(request('tattooai.internal',{scenario:'consent_granted',artist_id:diagRun.artistId}),gatewayEnv,dependencies)).status,400);
  assert.equal(calls.length,0);
  const response=await handleMetaDiagnosticMcpRequest(request(),gatewayEnv,dependencies);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.outcome,'intake_recorded');
  assert.equal(result.browserLeadVerified,false);
  assert.doesNotMatch(JSON.stringify(result),/TEST12345|aaaaaaaaaaaaaaaa|test-signature/);
  assert.deepEqual(calls,['gpt_artist_context','is_owner','issue_meta_booking_diagnostic','service_claim_meta_booking_diagnostic','service_persist_meta_booking_diagnostic']);
  const denied=await handleMetaDiagnosticMcpRequest(request(),gatewayEnv,{now:()=>clock,fetchImpl:async(url)=>Response.json(new URL(url).pathname.endsWith('is_owner')?false:context)});
  assert.equal(denied.status,403);
  const expired=await handleMetaDiagnosticMcpRequest(request(),{...gatewayEnv,META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT:new Date(clock-1).toISOString()},dependencies);
  assert.equal(expired.status,503);
  const mismatch=await handleMetaDiagnosticMcpRequest(request(),{...gatewayEnv,META_DIAGNOSTIC_VERIFIED_TEST_DATASET_ID:'2163876287819749'},dependencies);
  assert.equal(mismatch.status,503);
  // No provider call or consumed delivery lease before the dedicated key is provisioned.
  calls.length=0;
  const unprovisioned=await handleMetaDiagnosticMcpRequest(request(),{...gatewayEnv,META_DIAGNOSTIC_PROVIDER_SEND_ENABLED:'true'},dependencies);
  assert.equal((await unprovisioned.json()).outcome,'intake_recorded');
  assert(!calls.includes('service_claim_meta_booking_diagnostic_delivery'));

  const datasetId='2246231750105085';
  const seconds=Math.floor(clock/1000);
  const leaseId='66666666-6666-4666-8666-666666666666';
  const deliveryCalls=[];
  const delivered=await handleMetaDiagnosticMcpRequest(request(),{
    ...gatewayEnv,META_DIAGNOSTIC_PROVIDER_SEND_ENABLED:'true',
    META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN:'test-isolated-token',
  },{now:()=>clock,fetchImpl:async(url,init)=>{
    const parsed=new URL(url);
    const name=parsed.pathname.split('/').pop();
    if(parsed.hostname==='graph.facebook.com'){
      assert.equal(parsed.pathname,'/v26.0/'+datasetId+'/events');
      assert.equal(new Headers(init.headers).get('authorization'),'Bearer test-isolated-token');
      const body=JSON.parse(init.body);
      assert.equal(body.test_event_code,'TEST12345');
      assert.equal(body.data[0].event_id,diagRun.eventId);
      deliveryCalls.push('provider');
      return Response.json({events_received:1});
    }
    if(name==='service_claim_meta_booking_diagnostic_delivery'){
      deliveryCalls.push('claim');
      return Response.json({leaseId,attempt:1,leaseUntil:seconds+30,
        run:{...diagRun,datasetId,eventName:'Lead',intakeState:'complete',consentGranted:true,
          sourceUrl:'https://vishartattoo.com/booking/',
          issuedAt:seconds-10,eventTime:seconds,expiresAt:seconds+600,testEventCode:'TEST12345'},
        route:{artistId:diagRun.artistId,bookingSourceId:diagRun.bookingSourceId,datasetId,
          graphApiVersion:'v26.0',sourceUrl:'https://vishartattoo.com/booking/',integrationKey:'meta_ads_vladimir'}});
    }
    if(name==='service_ack_meta_booking_diagnostic_delivery'){
      const body=JSON.parse(init.body);
      assert.equal(body.p_event_id,diagRun.eventId);
      assert.equal(body.p_lease_id,leaseId);
      assert.equal(body.p_succeeded,true);
      deliveryCalls.push('ack');
      return Response.json(true);
    }
    return dependencies.fetchImpl(url,init);
  }});
  assert.equal((await delivered.json()).outcome,'intake_recorded');
  assert.deepEqual(deliveryCalls,['claim','provider','ack']);
  // A retry may only advance a previously issued run, without reissuing,
  // re-recording intake, or consuming a lease during status reads.
  let current=clock;
  let snapshot={eventId:diagRun.eventId,datasetId,intakeState:'complete',
    consentGranted:true,referenceCount:1,deliveryState:'pending',attempts:1,
    cancelled:false,expired:false,nextAttemptAt:new Date(clock+10000).toISOString(),
    errorCode:'meta_provider_unavailable',providerAcknowledgedAt:null};
  const retryCalls=[];
  const retryEnv={...gatewayEnv,META_DIAGNOSTIC_PROVIDER_SEND_ENABLED:'true',
    META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN:'test-isolated-token'};
  const retryDeps={now:()=>current,fetchImpl:async(url,init)=>{
    const parsed=new URL(url);
    const name=parsed.pathname.split('/').pop();
    if(parsed.hostname==='graph.facebook.com'){
      assert.equal(parsed.pathname,'/v26.0/'+datasetId+'/events');
      const body=JSON.parse(init.body);
      assert.equal(body.data[0].event_id,diagRun.eventId);
      assert.equal(body.data[0].event_time,seconds);
      assert.equal(body.test_event_code,'TEST12345');
      retryCalls.push('provider');
      return Response.json({events_received:1});
    }
    if(name==='get_meta_booking_diagnostic')return Response.json(snapshot);
    if(name==='service_claim_meta_booking_diagnostic_delivery'){
      retryCalls.push('claim');
      return Response.json({leaseId,attempt:2,leaseUntil:Math.floor(current/1000)+30,
        run:{...diagRun,datasetId,eventName:'Lead',intakeState:'complete',consentGranted:true,
          sourceUrl:'https://vishartattoo.com/booking/',issuedAt:seconds-10,
          eventTime:seconds,expiresAt:seconds+600,testEventCode:'TEST12345'},
        route:{artistId:diagRun.artistId,bookingSourceId:diagRun.bookingSourceId,datasetId,
          graphApiVersion:'v26.0',sourceUrl:'https://vishartattoo.com/booking/',integrationKey:'meta_ads_vladimir'}});
    }
    if(name==='service_ack_meta_booking_diagnostic_delivery'){
      const body=JSON.parse(init.body);
      assert.equal(body.p_event_id,diagRun.eventId);
      assert.equal(body.p_succeeded,true);
      snapshot={...snapshot,deliveryState:'succeeded',attempts:2,errorCode:null,
        providerAcknowledgedAt:new Date(current).toISOString()};
      retryCalls.push('ack');return Response.json(true);
    }
    if(!['gpt_artist_context','is_owner'].includes(name))throw Error('Unexpected diagnostic retry RPC');
    return dependencies.fetchImpl(url,init);
  }};
  const readOrRetry=async(name,config=retryEnv)=> {
    const response=await handleMetaDiagnosticMcpRequest(request('tattooai.internal',{event_id:diagRun.eventId},name),config,retryDeps);
    assert.equal(response.status,200);return response.json();
  };
  assert.equal((await readOrRetry('status')).retryBlocker,'not_due');
  assert.equal((await readOrRetry('retry')).retryEligible,false);
  assert.deepEqual(retryCalls,[]);
  current+=11000;
  const ready=await readOrRetry('status');
  assert.equal(ready.retryEligible,true);
  assert.equal(ready.referenceCount,1);
  assert.equal(ready.errorCode,'meta_provider_unavailable');
  assert.equal((await readOrRetry('retry',{...retryEnv,META_DIAGNOSTIC_PROVIDER_SEND_ENABLED:'false'})).retryBlocker,'provider_not_ready');
  assert.deepEqual(retryCalls,[]);
  const finished=await readOrRetry('retry');
  assert.equal(finished.deliveryState,'succeeded');
  assert.equal(finished.attempts,2);
  assert.equal(finished.retryEligible,false);
  assert.equal(finished.providerAcknowledgedAt,new Date(current).toISOString());
  assert.deepEqual(retryCalls,['claim','provider','ack']);
  await readOrRetry('retry');
  assert.deepEqual(retryCalls,['claim','provider','ack']);
  snapshot={...snapshot,deliveryState:'pending',attempts:3};
  assert.equal((await readOrRetry('retry')).retryBlocker,'not_pending');
  snapshot={...snapshot,attempts:1,cancelled:true};
  assert.equal((await readOrRetry('retry')).retryEligible,false);
  assert.deepEqual(retryCalls,['claim','provider','ack']);
});

// ---------------------------------------------------------------------------

if (failures > 0) {
  realConsole.error(`\n${failures} booking flow test(s) failed, ${passes} passed.`);
  process.exit(1);
}

realConsole.log(`Booking flow tests passed: ${passes} cases covering durable intake, failure handling, secret containment and the unchanged AI, lead, sendIdea and book-waitlist routes.`);
