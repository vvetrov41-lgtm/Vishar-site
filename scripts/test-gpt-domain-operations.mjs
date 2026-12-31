import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DOMAIN_OPERATIONS, routeForDomainOperation } from '../workers/lib/gpt-domain-operations.js';
import { routeForFullGptAction } from '../workers/lib/gpt-full-actions.js';
import { handleGptActionsRequest } from '../workers/lib/gpt-actions-combined.js';

const env = {
  GPT_ACTIONS_ENABLED: 'true',
  SUPABASE_URL: 'https://exampleproject.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_value_1234567890',
};
const auth = { authorization: 'Bearer header.payload.signature' };
const ID = '11111111-1111-4111-8111-111111111111';

function sample(param) {
  switch (param.type) {
    case 'uuid': return ID;
    case 'string': return param.example ?? 'Synthetic value'.slice(0, param.max);
    case 'clock': return '10:00';
    case 'date': return '2026-11-02';
    case 'date-time': return '2026-11-02T10:00:00Z';
    case 'integer': return Math.max(param.min ?? 0, Math.min(1, param.max ?? 1));
    case 'number': return Math.max(param.min ?? 0, Math.min(10, param.max ?? 10));
    case 'boolean': return true;
    case 'enum': return param.values[0];
    case 'deposit-allocations': return [
      { session_id: ID, amount: 4 },
      { session_id: '22222222-2222-4222-8222-222222222222', amount: 6 },
    ];
    case 'clock-array': return ['10:00'];
    case 'uuid-array': return Array.from({ length: Math.max(1, param.minItems ?? 1) }, (_, i) => `1111111${i}-1111-4111-8111-111111111111`);
    default: throw new Error(`no sample for ${param.type}`);
  }
}

function requestFor(entry, { bodyOverride, extraQuery } = {}) {
  let path = entry.path;
  const url = new URL('https://gpt.example');
  for (const param of entry.params) if (param.in === 'path') path = path.replace(`{${param.name}}`, ID);
  url.pathname = path;
  for (const param of entry.params) if (param.in === 'query' && param.required) url.searchParams.set(param.name, String(sample(param)));
  if (extraQuery) for (const [key, value] of Object.entries(extraQuery)) url.searchParams.set(key, value);
  const body = {};
  for (const param of entry.params) if (param.in === 'body') body[param.name] = sample(param);
  const init = { method: entry.method, headers: { ...auth, 'content-type': 'application/json' } };
  if (entry.method !== 'GET') init.body = JSON.stringify(bodyOverride ?? body);
  return { request: new Request(url, init), url, body: bodyOverride ?? body };
}

// ----------------------------------------------------------- registry shape
const ids = DOMAIN_OPERATIONS.map((entry) => entry.id);
assert.equal(new Set(ids).size, ids.length, 'operation ids are unique');
const routes = DOMAIN_OPERATIONS.map((entry) => `${entry.method} ${entry.path}`);
assert.equal(new Set(routes).size, routes.length, 'method + path pairs are unique');
const rpcs = DOMAIN_OPERATIONS.filter((entry) => !entry.provider).map((entry) => entry.rpc);
assert.equal(new Set(rpcs).size, rpcs.length, 'each database operation maps to exactly one RPC');
for (const entry of DOMAIN_OPERATIONS.filter((candidate) => candidate.provider)) {
  assert.match(entry.rpc, /^gpt_authorize_/, `${entry.id} is gated by an authorization RPC`);
  assert.ok(['gmail', 'instagram'].includes(entry.provider.service));
}
for (const entry of DOMAIN_OPERATIONS) {
  assert.match(entry.rpc, /^gpt_[a-z0-9_]+$/);
  assert.equal(entry.consequential, entry.method !== 'GET', `${entry.id} consequence follows its method`);
  for (const param of entry.params) {
    assert.ok(!['artist_id', 'workspace_id', 'oauth_client_id', 'integration_key'].includes(param.name),
      `${entry.id} must not accept ${param.name}`);
    assert.match(param.arg, param.forward ? /^[a-z][a-z0-9_]+$/ : /^p_[a-z0-9_]+$/);
  }
}

// ------------------------------------------- legacy routes are unchanged
const legacyRoutes = [];
for (const name of ['core', 'operations', 'communications', 'cloudflare']) {
  const text = readFileSync(new URL(`../docs/gpt-actions/openapi.production.${name}.yaml`, import.meta.url), 'utf8');
  let path = null;
  for (const line of text.split('\n')) {
    const pathMatch = /^  (\/\S+):\s*$/.exec(line);
    if (pathMatch) path = pathMatch[1];
    const methodMatch = /^    (get|post|put|patch|delete):\s*$/.exec(line);
    if (methodMatch) legacyRoutes.push(`${methodMatch[1].toUpperCase()} ${path}`);
  }
}
for (const route of routes) assert.ok(!legacyRoutes.includes(route), `${route} collides with an imported legacy route`);

for (const route of legacyRoutes) {
  const [method, path] = route.split(' ');
  const url = new URL(`https://gpt.example${path.replace(/\{[a-z_]+\}/g, ID)}`);
  assert.equal(routeForDomainOperation(new Request(url, { method }), url, {}), null,
    `${route} must stay with its existing handler`);
}

// ---------------------------------------------- every operation routes
for (const entry of DOMAIN_OPERATIONS) {
  const { request, url, body } = requestFor(entry);
  assert.equal(routeForFullGptAction(request, url, body), null, `${entry.id} is not shadowed by the full-actions router`);
  const route = routeForDomainOperation(request, url, body);
  assert.ok(route, `${entry.id} routes`);
  assert.equal(route.rpc, entry.rpc);
  assert.equal(route.responseKind, entry.provider ? 'provider' : entry.responseKind ?? 'json');
  for (const [key, value] of Object.entries(entry.fixedArgs)) assert.equal(route.payload[key], value);
  for (const param of entry.params) {
    if (param.forward) {
      assert.ok(!Object.prototype.hasOwnProperty.call(route.payload, param.arg), `${entry.id} keeps ${param.name} out of the authorization RPC`);
      continue;
    }
    if (param.in === 'path' || param.required || param.in === 'body') {
      assert.ok(Object.prototype.hasOwnProperty.call(route.payload, param.arg), `${entry.id} forwards ${param.name}`);
    }
  }
  assert.deepEqual(Object.keys(route.payload).sort(), [...new Set(Object.keys(route.payload))].sort());

  // Artist and routing selectors are refused wherever they are smuggled in.
  if (entry.method === 'GET') {
    assert.throws(() => routeForDomainOperation(requestFor(entry, { extraQuery: { artist_id: ID } }).request,
      requestFor(entry, { extraQuery: { artist_id: ID } }).url, {}), /forbidden_field:artist_id/);
    assert.throws(() => {
      const r = requestFor(entry, { extraQuery: { surprise: '1' } });
      routeForDomainOperation(r.request, r.url, {});
    }, /unexpected_field:surprise/);
  } else {
    for (const forbidden of ['artist_id', 'workspace_id', 'rpc', 'sql', 'integration_key']) {
      const smuggled = { ...body, [forbidden]: ID };
      const r = requestFor(entry, { bodyOverride: smuggled });
      assert.throws(() => routeForDomainOperation(r.request, r.url, smuggled), new RegExp(`forbidden_field:${forbidden}`));
    }
    const extra = { ...body, surprise: 1 };
    const r = requestFor(entry, { bodyOverride: extra });
    assert.throws(() => routeForDomainOperation(r.request, r.url, extra), /unexpected_field:surprise/);
    for (const param of entry.params.filter((candidate) => candidate.in === 'body' && candidate.required)) {
      const missing = { ...body };
      delete missing[param.name];
      const m = requestFor(entry, { bodyOverride: missing });
      assert.throws(() => routeForDomainOperation(m.request, m.url, missing), new RegExp(`required_field:${param.name}`));
    }
  }

  // Path ids must be UUIDs; anything else is not this route.
  if (entry.params.some((param) => param.in === 'path')) {
    const bad = new URL(`https://gpt.example${entry.path.replace(/\{[a-z_]+\}/g, 'not-a-uuid')}`);
    assert.equal(routeForDomainOperation(new Request(bad, { method: entry.method }), bad, body), null);
  }
}

// ------------------------------------------------ typed validation samples
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'setSchedulingPreferences');
  const { body } = requestFor(entry);
  for (const [field, value] of [
    ['tattoo_earliest_start', '25:00'],
    ['tattoo_preferred_starts', ['10:00', 'noon']],
    ['max_concurrent_consultations', 1.5],
    ['consultation_during_tattoo', 'yes'],
  ]) {
    const invalid = { ...body, [field]: value };
    const r = requestFor(entry, { bodyOverride: invalid });
    assert.throws(() => routeForDomainOperation(r.request, r.url, invalid), new RegExp(`invalid_field:${field}`));
  }
}
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'scheduleAppointmentWithPrice');
  const { body } = requestFor(entry);
  for (const [field, value] of [['status', 'completed'], ['price', -1], ['start_at', '2026-11-02'], ['request_id', 'abc']]) {
    const invalid = { ...body, [field]: value };
    const r = requestFor(entry, { bodyOverride: invalid });
    assert.throws(() => routeForDomainOperation(r.request, r.url, invalid), new RegExp(`invalid_field:${field}`));
  }
}

// Nullable fields forward an explicit null and still require the key.
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'setSessionPricing');
  const { body } = requestFor(entry);
  const cleared = { ...body, hourly_rate: null };
  const r = requestFor(entry, { bodyOverride: cleared });
  const route = routeForDomainOperation(r.request, r.url, cleared);
  assert.equal(route.payload.p_hourly_rate, null, 'an explicit null clears the rate');
  const missing = { ...body };
  delete missing.hourly_rate;
  const m = requestFor(entry, { bodyOverride: missing });
  assert.throws(() => routeForDomainOperation(m.request, m.url, missing), /required_field:hourly_rate/);
}
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'setInvoiceDetails');
  assert.equal(entry.method, 'PUT', 'invoice details are a full replacement so omitted fields are never cleared silently');
  assert.ok(entry.params.filter((param) => param.in === 'body').every((param) => param.required && param.nullable));
}
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'requestGroupedSessionDeposit');
  const { body } = requestFor(entry);
  for (const ids of [[ID], Array.from({ length: 13 }, (_, i) => `2222222${String(i).padStart(1, '0').slice(-1)}-2222-4222-8222-${String(i).padStart(12, '0')}`), [ID, ID]]) {
    const invalid = { ...body, session_ids: ids };
    const r = requestFor(entry, { bodyOverride: invalid });
    assert.throws(() => routeForDomainOperation(r.request, r.url, invalid), /invalid_field:session_ids/);
  }
}

{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'recordSessionReceipt');
  const body = { request_id: ID, purpose: 'deposit', amount: 150 };
  const route = (bodyOverride) => {
    const r = requestFor(entry, { bodyOverride });
    return routeForDomainOperation(r.request, r.url, r.body);
  };
  const expected = { p_session_id: ID, p_request_id: ID, p_purpose: 'deposit', p_amount: 150 };
  assert.deepEqual(route(body).payload, { ...expected, p_method: 'other' },
    'omitted receipt method must be supplied to the required RPC argument');
  assert.deepEqual(route({ ...body, method: 'bank_transfer' }).payload, { ...expected, p_method: 'bank_transfer' });
  assert.throws(() => route({ ...body, method: 'unverified' }), /invalid_field:method/);
}

{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'recordGroupedSessionDepositReceipt');
  const { body } = requestFor(entry);
  const good = requestFor(entry);
  assert.deepEqual(routeForDomainOperation(good.request, good.url, body).payload.p_allocations, body.allocations);
  for (const allocations of [[], [body.allocations[0]], [body.allocations[0], body.allocations[0]],
    [{ ...body.allocations[0], artist_id: ID }, body.allocations[1]],
    [{ ...body.allocations[0], amount: 0.001 }, body.allocations[1]],
    [{ ...body.allocations[0], amount: '4' }, body.allocations[1]]]) {
    const invalid = { ...body, allocations };
    const r = requestFor(entry, { bodyOverride: invalid });
    assert.throws(() => routeForDomainOperation(r.request, r.url, invalid), /invalid_field:allocations/);
  }
}

// --------------------------------- end to end through the combined handler
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'listScheduleOverrides');
  const { request } = requestFor(entry);
  let captured = null;
  const response = await handleGptActionsRequest(request, env, async (url, init) => {
    captured = { url, payload: JSON.parse(init.body), headers: init.headers };
    return new Response(JSON.stringify([{ on_date: '2026-11-02' }]), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ on_date: '2026-11-02' }], 'jsonb arrays pass through unchanged');
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_list_schedule_overrides');
  assert.deepEqual(captured.payload, { p_from: '2026-11-02', p_to: '2026-11-02' });
  assert.equal(captured.headers.authorization, 'Bearer header.payload.signature', 'the user token is forwarded, never a service key');
}
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'archiveClient');
  const { request } = requestFor(entry, { bodyOverride: { artist_id: ID } });
  const response = await handleGptActionsRequest(request, env, async () => { throw new Error('must not call upstream'); });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'forbidden_field', field: 'artist_id' });
}
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'getTodayPulse');
  const response = await handleGptActionsRequest(requestFor(entry).request, env, async () => new Response(
    JSON.stringify({ code: '42501', message: 'internal policy detail' }), { status: 403, headers: { 'content-type': 'application/json' } }));
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.error, '42501');
  assert.doesNotMatch(body.message, /internal policy detail/, 'database policy detail is not echoed to the model');
}

// File removal keeps the CRM order: prepare, delete Storage object, manifest.
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'removeEnquiryFile');
  const calls = [];
  const response = await handleGptActionsRequest(requestFor(entry).request, env, async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/rpc/gpt_prepare_enquiry_file_removal')) {
      return new Response(JSON.stringify({ file_id: ID, bucket: 'crm-files', storage_path: 'enquiries/a/b/ref.jpg' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/storage/v1/object/')) return new Response('[]', { status: 200 });
    return new Response(JSON.stringify({ removed: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.map((call) => call.url.replace('https://exampleproject.supabase.co', '')), [
    '/rest/v1/rpc/gpt_prepare_enquiry_file_removal',
    '/storage/v1/object/crm-files',
    '/rest/v1/rpc/gpt_remove_enquiry_file',
  ]);
  assert.equal(calls[1].method, 'DELETE');
  assert.deepEqual(calls[1].body, { prefixes: ['enquiries/a/b/ref.jpg'] });
}
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'removeEnquiryFile');
  const calls = [];
  const response = await handleGptActionsRequest(requestFor(entry).request, env, async (url) => {
    calls.push(url);
    if (url.endsWith('/rpc/gpt_prepare_enquiry_file_removal')) {
      return new Response(JSON.stringify({ bucket: 'crm-files', storage_path: 'x' }), { status: 200 });
    }
    return new Response('{}', { status: 403 });
  });
  assert.equal(response.status, 403, 'a Storage refusal stops before the manifest is touched');
  assert.equal(calls.length, 2);
}
{
  const entry = DOMAIN_OPERATIONS.find((candidate) => candidate.id === 'removeEnquiryFile');
  for (const path of ['../other/secret', '/etc/passwd']) {
    const response = await handleGptActionsRequest(requestFor(entry).request, env, async () => new Response(
      JSON.stringify({ bucket: 'crm-files', storage_path: path }), { status: 200 }));
    assert.equal(response.status, 502, `unsafe storage path ${path} is refused`);
  }
}

// Filtered history uses a named read, explicit scope, and an unchanged cursor.
{
  const path = 'https://gpt.example/v1/activity/filtered';
  const timestamp = '2026-10-25T01:30:00.000850+01:00';
  const query = new URLSearchParams({ from: timestamp, to: '2026-10-25T01:30:00.000950+00:00', limit: '2', client_id: ID, enquiry_id: ID, project_id: ID, session_id: ID, event_type: 'enquiry.created', before_at: timestamp, before_id: ID });
  const request = () => new Request(path + '?' + query, { headers: auth });
  const row = { activity_id: ID, occurred_at: timestamp, event_type: 'enquiry.created', actor_kind: 'profile', actor_name: null, client_id: ID, enquiry_id: ID, project_id: null, session_id: null };
  let captured;
  const result = await handleGptActionsRequest(request(), env, async (url, init) => {
    captured = { url, payload: JSON.parse(init.body), token: init.headers.authorization };
    return new Response(JSON.stringify([row]), { status: 200 });
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), [row]);
  assert.equal(captured.url, 'https://exampleproject.supabase.co/rest/v1/rpc/gpt_list_activity_filtered');
  assert.equal(captured.token, auth.authorization);
  assert.deepEqual(captured.payload, { p_from: timestamp, p_to: '2026-10-25T01:30:00.000950+00:00', p_limit: 2, p_client_id: ID, p_enquiry_id: ID, p_project_id: ID, p_session_id: ID, p_event_type: 'enquiry.created', p_before_at: timestamp, p_before_id: ID });
  const invalid = [
    ['before_at=' + encodeURIComponent(timestamp), 'before_id'],
    ['before_id=' + ID, 'before_at'],
    ['before_at=infinity&before_id=' + ID, 'before_at'],
    ['from=2026-10-25T01:30:00', 'from'],
    ['event_type=Test.activity', 'event_type'],
    ['event_type=test.activity%0A', 'event_type'],
    ['event_type=test.activity.more', 'event_type'],
    ['event_type=', 'event_type'],
    ['client_id=bad', 'client_id'],
    ['limit=51', 'limit'],
    ['limit=1&limit=2', 'limit'],
    ['artist_id=' + ID, 'artist_id'],
    ['workspace_id=' + ID, 'workspace_id'],
    ['rpc=anything', 'rpc'],
  ];
  for (const [search, field] of invalid) {
    const response = await handleGptActionsRequest(new Request(path + '?' + search, { headers: auth }), env, async () => { throw new Error('must not call upstream'); });
    assert.equal(response.status, 400, search);
    assert.equal((await response.json()).field, field);
  }
  for (const malformed of [{ items: [] }, [{ ...row, metadata: { private: true } }], [{ ...row, occurred_at: 'infinity' }], [row,row,row]]) {
    const response = await handleGptActionsRequest(request(), env, async () => new Response(JSON.stringify(malformed), { status: 200 }));
    assert.equal(response.status, 502, 'wrong or overlong upstream shape must not leak or masquerade as empty history');
    assert.deepEqual(await response.json(), { error: 'invalid_upstream_response' });
  }
  const empty = await handleGptActionsRequest(request(), env, async () => new Response('[]', { status: 200 }));
  assert.deepEqual(await empty.json(), []);
  const denied = await handleGptActionsRequest(request(), env, async () => new Response(JSON.stringify({ code:'42501',message:'private policy detail' }),{status:403}));
  assert.equal(denied.status,403);
  assert.doesNotMatch((await denied.json()).message,/private policy detail/);
}


{
  const path = 'https://gpt.example/v1/enquiries/' + ID + '/reply-state';
  const row = { enquiry_id: ID, answered: true, first_reply_at: null, first_reply_source: null,
    attestation_source: 'operator_waiting_for_client', outside_crm_channel: null, outside_crm_recorded_at: null };
  const request = () => new Request(path, { headers: auth });
  const calls = [];
  const response = await handleGptActionsRequest(request(), env, async (url, init) => {
    calls.push({ url, payload: JSON.parse(init.body), token: init.headers.authorization });
    return Response.json(row);
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), row);
  assert.deepEqual(calls, [{ url: env.SUPABASE_URL + '/rest/v1/rpc/gpt_get_enquiry_reply_state', payload: { p_enquiry_id: ID }, token: auth.authorization }]);
  const { first_reply_at, ...missing } = row;
  for (const invalid of [missing, { ...row, body: 'private' }, { ...row, answered: 'true' },
    { ...row, enquiry_id: '22222222-2222-4222-8222-222222222222' }, { ...row, first_reply_at: 'infinity' }, [], null]) {
    const result = await handleGptActionsRequest(request(), env, async () => Response.json(invalid));
    assert.equal(result.status, 502);
    assert.deepEqual(await result.json(), { error: 'invalid_upstream_response' });
  }
  for (const query of ['artist_id=' + ID, 'answered=false', 'rpc=anything']) {
    const result = await handleGptActionsRequest(new Request(path + '?' + query, { headers: auth }), env, async () => { throw new Error('unexpected upstream'); });
    assert.equal(result.status, 400);
  }
  const denied = await handleGptActionsRequest(request(), env, async () => Response.json({ code: '42501', message: 'private detail' }, { status: 403 }));
  assert.equal(denied.status, 403);
  assert.doesNotMatch(JSON.stringify(await denied.json()), /private detail/);
}
console.log(`GPT domain operations passed: ${DOMAIN_OPERATIONS.length} registry operations route to named RPCs with exact typed parameters and no Artist selector.`);
