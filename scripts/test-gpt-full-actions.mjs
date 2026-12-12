import assert from 'node:assert/strict';
import { handleGptActionsRequest } from '../workers/lib/gpt-actions-combined.js';

const env = {
  GPT_ACTIONS_ENABLED: 'true',
  SUPABASE_URL: 'https://exampleproject.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_value_1234567890',
};
const auth = { authorization: 'Bearer header.payload.signature' };
const jsonHeaders = { ...auth, 'content-type': 'application/json' };
const V = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const E = '33333333-3333-4333-8333-333333333333';
const P = '44444444-4444-4444-8444-444444444444';
const A = '55555555-5555-4555-8555-555555555555';

async function parsed(response) {
  return { status: response.status, body: await response.json() };
}

async function capture(request, upstreamBody = {}) {
  let captured = null;
  const response = await handleGptActionsRequest(request, env, async (url, init) => {
    captured = { url, init, payload: JSON.parse(init.body) };
    return new Response(JSON.stringify(upstreamBody), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return { result: await parsed(response), captured };
}

// Existing appointment surface must continue through the unchanged core handler.
{
  const { result, captured } = await capture(new Request(
    'https://gpt.example/v1/appointments?from=2026-11-01T00%3A00%3A00Z&to=2026-12-01T00%3A00%3A00Z',
    { headers: auth },
  ), []);
  assert.equal(result.status, 200);
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_list_appointments');
}

// Single-client detail can carry PII but never artist routing input.
{
  const { result, captured } = await capture(
    new Request(`https://gpt.example/v1/clients/${C}`, { headers: auth }),
    [{ client_id: C, full_name: 'Client', email: 'client@example.test' }],
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.email, 'client@example.test');
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_get_client');
  assert.deepEqual(captured.payload, { p_client_id: C });
}

{
  let called = false;
  const response = await handleGptActionsRequest(new Request(`https://gpt.example/v1/clients/${C}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ instagram: '@updated', artist_id: V }),
  }), env, async () => { called = true; throw new Error('unexpected'); });
  assert.deepEqual(await parsed(response), {
    status: 400,
    body: { error: 'forbidden_field', field: 'artist_id' },
  });
  assert.equal(called, false);
}

// A privacy acknowledgement rides updateClient and can only be recorded, never withdrawn.
{
  const { result, captured } = await capture(new Request(`https://gpt.example/v1/clients/${C}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ privacy_acknowledged: true }),
  }));
  assert.equal(result.status, 200);
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_update_client');
  assert.deepEqual(captured.payload, { p_client_id: C, p_client: { privacy_acknowledged: true } });
}

{
  let called = false;
  const response = await handleGptActionsRequest(new Request(`https://gpt.example/v1/clients/${C}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ privacy_acknowledged: false }),
  }), env, async () => { called = true; throw new Error('unexpected'); });
  const failed = await parsed(response);
  assert.equal(failed.status, 400);
  assert.equal(failed.body.error, 'invalid_field');
  assert.equal(called, false);
}

// Manual enquiry creation derives artist in SQL. Edge forwards no artist_id.
{
  const { result, captured } = await capture(new Request('https://gpt.example/v1/enquiries/manual', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      request_id: V,
      client: { full_name: 'Manual Client', email: 'manual@example.test', preferred_contact: 'Email' },
      enquiry: { project_type: 'Portrait', idea: 'Test' },
      privacy_acknowledged: true,
    }),
  }), { enquiry_id: E });
  assert.equal(result.status, 200);
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_create_manual_enquiry');
  assert.equal('p_artist_id' in captured.payload, false);
  assert.equal(captured.payload.p_idempotency_key, V);
}

// Manual enquiry allows absent email when phone or instagram is supplied, without privacy prompt.
{
  const { result, captured } = await capture(new Request('https://gpt.example/v1/enquiries/manual', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      request_id: V,
      client: { full_name: 'Synthetic Phone Client', phone: '+447700900321', preferred_contact: 'WhatsApp' },
      enquiry: { project_type: 'Portrait', idea: 'Synthetic phone-only test' },
    }),
  }), { enquiry_id: E });
  assert.equal(result.status, 200);
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_create_manual_enquiry');
  assert.equal(captured.payload.p_privacy_acknowledged, false);
  assert.equal(captured.payload.p_client.email, undefined);
}

{
  let called = false;
  const response = await handleGptActionsRequest(new Request('https://gpt.example/v1/enquiries/manual', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      request_id: V,
      client: { full_name: 'No Contact Client', email: '   ' },
      enquiry: { project_type: 'Portrait' },
    }),
  }), env, async () => { called = true; throw new Error('unexpected'); });
  const result = await parsed(response);
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'required_field');
  assert.equal(called, false);
}

{
  let called = false;
  const response = await handleGptActionsRequest(new Request('https://gpt.example/v1/enquiries/manual', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      request_id: V,
      client: { full_name: 'Manual Client', email: 'manual@example.test' },
      enquiry: { artist_id: V, project_type: 'Portrait' },
      privacy_acknowledged: true,
    }),
  }), env, async () => { called = true; throw new Error('unexpected'); });
  const result = await parsed(response);
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'forbidden_field');
  assert.equal(result.body.field, 'artist_id');
  assert.equal(called, false);
}

// Enquiry mutations are named RPCs with strict field allow-lists.
{
  const { captured } = await capture(new Request(`https://gpt.example/v1/enquiries/${E}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ placement: 'Outer forearm', preferred_timing: 'November' }),
  }));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_update_enquiry');
  assert.deepEqual(captured.payload.p_enquiry, { placement: 'Outer forearm', preferred_timing: 'November' });
}

{
  const { captured } = await capture(new Request(`https://gpt.example/v1/enquiries/${E}/status`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ status: 'accepted' }),
  }));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_set_enquiry_status');
}

// Project management and finance are separate named RPCs.
{
  const { captured } = await capture(new Request(`https://gpt.example/v1/projects/${P}`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ title: 'Updated project' }),
  }));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_update_project_details');
}

{
  const { captured } = await capture(new Request(`https://gpt.example/v1/projects/${P}/deposit`, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ amount: 250, status: 'requested', currency: 'GBP' }),
  }));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_update_project_deposit');
  assert.equal(captured.payload.p_deposit_amount, 250);
}

// Availability writes never accept an artist id.
{
  const { captured } = await capture(new Request('https://gpt.example/v1/availability', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      block_kind: 'day_off',
      start_at: '2026-12-01T00:00:00Z',
      end_at: '2026-12-02T00:00:00Z',
      is_all_day: true,
    }),
  }));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_create_availability_block');
  assert.equal('p_artist_id' in captured.payload, false);
}

// Payment recording requires an idempotency UUID and bounded numeric amount.
{
  const { captured } = await capture(new Request(`https://gpt.example/v1/payments/requests/${P}/manual-payment`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ request_id: V, amount: 140 }),
  }));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_record_manual_payment');
  assert.equal(captured.payload.p_amount, 140);
}

// Communication sends are explicit named consequential routes with idempotency.
{
  const { captured } = await capture(new Request(`https://gpt.example/v1/whatsapp/conversations/${A}/messages`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ request_id: V, body: 'Hello from a bounded test' }),
  }));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_send_whatsapp_message');
  assert.deepEqual(captured.payload, { p_conversation_id: A, p_body: 'Hello from a bounded test', p_request_id: V });
}

// A closed WhatsApp window reaches the GPT as a specific, fixed explanation.
// Any other 23514 wording stays behind the generic text.
{
  const windowClosed = 'The client has not written on WhatsApp in the last 24 hours, so a free-form WhatsApp reply cannot be sent and nothing was queued. Use an approved WhatsApp template or email instead; free-form replies work again for 24 hours after the client writes on WhatsApp.';
  const refuse = (message) => async () => new Response(JSON.stringify({
    code: '23514', message, details: 'private detail', hint: 'private hint',
  }), { status: 400, headers: { 'content-type': 'application/json' } });
  for (const path of [`/v1/communications/conversations/${A}/reply`, `/v1/whatsapp/conversations/${A}/messages`]) {
    const response = await handleGptActionsRequest(new Request(`https://gpt.example${path}`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ request_id: V, body: 'See you on Saturday!' }),
    }), env, refuse('WhatsApp free-form window is closed for this client'));
    assert.deepEqual(await parsed(response), { status: 400, body: { error: '23514', message: windowClosed } });
  }
  for (const message of ['private constraint text', 'WhatsApp free-form window is closed for this client ', 'toString', '__proto__']) {
    const response = await handleGptActionsRequest(new Request(`https://gpt.example/v1/communications/conversations/${A}/reply`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ request_id: V, body: 'Hi' }),
    }), env, refuse(message));
    assert.deepEqual(await parsed(response), { status: 400, body: { error: '23514', message: 'The request violates CRM validation rules.' } });
  }
}

// Private-file Actions expose metadata RPCs only, never a Storage path parameter.
{
  const { captured } = await capture(
    new Request(`https://gpt.example/v1/enquiries/${E}/files`, { headers: auth }),
    [],
  );
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_list_enquiry_files');
  assert.deepEqual(captured.payload, { p_enquiry_id: E });
}

// Unknown RPC selection fields fail before any upstream request.
{
  let called = false;
  const response = await handleGptActionsRequest(new Request('https://gpt.example/v1/notes', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ body: 'note', rpc: 'dangerous_rpc' }),
  }), env, async () => { called = true; throw new Error('unexpected'); });
  const result = await parsed(response);
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'forbidden_field');
  assert.equal(result.body.field, 'rpc');
  assert.equal(called, false);
}

// ---------------------------------------------------------------------------
// Unified Communications inbox
//
// Every inbox route names a conversation and nothing else. The channel,
// provider account and destination are resolved server-side from the stored
// row, so there is no routing selector to reject in the first place.
// ---------------------------------------------------------------------------

{
  const { result, captured } = await capture(new Request(
    'https://gpt.example/v1/communications/conversations?channel=instagram&link_state=unmatched&state=open&limit=10',
    { headers: auth },
  ), []);
  assert.equal(result.status, 200);
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_list_communication_conversations');
  assert.deepEqual(captured.payload, {
    p_channel: 'instagram',
    p_link_state: 'unmatched',
    p_state: 'open',
    p_limit: 10,
    p_before: null,
  });
}

// An unsupported channel is refused by the mapper, before any upstream call.
{
  let called = false;
  const response = await handleGptActionsRequest(new Request(
    'https://gpt.example/v1/communications/conversations?channel=telegram',
    { headers: auth },
  ), env, async () => { called = true; throw new Error('unexpected'); });
  const result = await parsed(response);
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'invalid_field');
  assert.equal(result.body.field, 'channel');
  assert.equal(called, false);
}

{
  const { captured } = await capture(
    new Request(`https://gpt.example/v1/communications/conversations/${A}/messages?limit=5`, { headers: auth }),
    [],
  );
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_list_communication_messages');
  assert.deepEqual(captured.payload, { p_conversation_id: A, p_limit: 5 });
}

// Message pages are capped at 30 rows because 30 maximum-length bodies already
// approach the gateway's response ceiling. A larger page is refused here.
{
  let called = false;
  const response = await handleGptActionsRequest(
    new Request(`https://gpt.example/v1/communications/conversations/${A}/messages?limit=50`, { headers: auth }),
    env,
    async () => { called = true; throw new Error('unexpected'); },
  );
  const result = await parsed(response);
  assert.equal(result.status, 400);
  assert.equal(result.body.field, 'limit');
  assert.equal(called, false);
}

{
  const { captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/reply`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ request_id: V, body: 'Bounded reply' }) },
  ));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_send_communication_reply');
  assert.deepEqual(captured.payload, { p_conversation_id: A, p_body: 'Bounded reply', p_request_id: V });
}

// A reply may not smuggle its own destination or provider account.
for (const forbidden of [
  { integration_key: 'vladimir-inbox' },
  { artist_id: V },
]) {
  let called = false;
  const response = await handleGptActionsRequest(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/reply`,
    {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ request_id: V, body: 'Bounded reply', ...forbidden }),
    },
  ), env, async () => { called = true; throw new Error('unexpected'); });
  const result = await parsed(response);
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'forbidden_field');
  assert.equal(called, false);
}

{
  const { captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/state`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ state: 'archived' }) },
  ));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_set_communication_conversation_state');
  assert.deepEqual(captured.payload, { p_conversation_id: A, p_state: 'archived' });
}

{
  const { captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/read`,
    { method: 'POST', headers: jsonHeaders, body: '{}' },
  ));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_mark_communication_conversation_read');
  assert.deepEqual(captured.payload, { p_conversation_id: A });
}

{
  const { captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/link-client`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ client_id: C }) },
  ));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_link_communication_conversation_client');
  assert.deepEqual(captured.payload, { p_conversation_id: A, p_client_id: C });
}

{
  const { captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/client`,
    {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ full_name: 'Inbox Client', email: 'inbox@example.test' }),
    },
  ));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_create_client_from_communication');
  assert.deepEqual(captured.payload, {
    p_conversation_id: A,
    p_full_name: 'Inbox Client',
    p_email: 'inbox@example.test',
    p_phone: null,
    p_instagram: null,
  });
}

{
  const { captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/client`,
    {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        full_name: 'Inbox Client',
        email: 'inbox@example.test',
        phone: '+447700900123',
        privacy_acknowledged: true,
      }),
    },
  ));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_create_client_from_communication');
  assert.deepEqual(captured.payload, {
    p_conversation_id: A,
    p_full_name: 'Inbox Client',
    p_email: 'inbox@example.test',
    p_phone: '+447700900123',
    p_instagram: null,
    p_privacy_acknowledged: true,
  });
}

{
  const { captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/enquiry`,
    {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        request_id: V,
        privacy_acknowledged: true,
        client: { full_name: 'Inbox Client', email: 'inbox@example.test' },
        enquiry: { project_type: 'Black and grey', placement: 'Forearm' },
      }),
    },
  ));
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_create_enquiry_from_communication');
  assert.deepEqual(captured.payload, {
    p_conversation_id: A,
    p_idempotency_key: V,
    p_client: { full_name: 'Inbox Client', email: 'inbox@example.test' },
    p_enquiry: { project_type: 'Black and grey', placement: 'Forearm' },
    p_privacy_acknowledged: true,
  });
}

// Intake from a conversation allows absent email and omits separate privacy prompt.
{
  const { result, captured } = await capture(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/enquiry`,
    {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        request_id: V,
        client: { full_name: 'Synthetic Linked Client', email: '   ' },
        enquiry: { project_type: 'Black and grey' },
      }),
    },
  ));
  assert.equal(result.status, 200);
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_create_enquiry_from_communication');
  assert.deepEqual(captured.payload, {
    p_conversation_id: A,
    p_idempotency_key: V,
    p_client: { full_name: 'Synthetic Linked Client', email: null },
    p_enquiry: { project_type: 'Black and grey' },
    p_privacy_acknowledged: false,
  });
}

{
  let called = false;
  const response = await handleGptActionsRequest(new Request(
    `https://gpt.example/v1/communications/conversations/${A}/enquiry`,
    {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        request_id: V,
        privacy_acknowledged: 'yes',
        client: { full_name: 'Inbox Client' },
        enquiry: {},
      }),
    },
  ), env, async () => { called = true; throw new Error('unexpected'); });
  const result = await parsed(response);
  assert.equal(result.status, 400);
  assert.equal(result.body.field, 'privacy_acknowledged');
  assert.equal(called, false);
}

console.log('GPT full CRM Actions tests passed: named RPCs, fixed artist routing, bounded PII/finance/communications.');
