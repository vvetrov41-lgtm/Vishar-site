import assert from 'node:assert/strict';
import { managementReadback } from './private-photo-scope-switch-operator.mjs';

const CODE_FILTER = /^[A-Za-z0-9_]{3,100}$/;
const SECRET_MARKER = 'sbp_synthetic_secret_should_never_leak';
const CLIENT_MARKER = 'client@example.test';
const UUID_MARKER = '11111111-2222-3333-4444-555555555555';

function assertSafeCode(err, expected) {
  assert.equal(err?.message, expected);
  assert.match(err.message, CODE_FILTER);
  assert.ok(!err.message.includes(SECRET_MARKER));
  assert.ok(!err.message.includes(CLIENT_MARKER));
  assert.ok(!err.message.includes(UUID_MARKER));
}

// 1. Happy path preserves exact request contract and returns rows.
let seen;
const okRows = await managementReadback({
  label: 'ledger',
  query: 'select 1',
  accessToken: SECRET_MARKER,
  url: 'https://api.supabase.com/v1/projects/vfjexhfdbrjmuxfdvbdx/database/query',
  fetchImpl: async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify([{ ok: true }]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  },
});
assert.deepEqual(okRows, [{ ok: true }]);
assert.equal(seen.url, 'https://api.supabase.com/v1/projects/vfjexhfdbrjmuxfdvbdx/database/query');
assert.equal(seen.init.method, 'POST');
assert.equal(seen.init.redirect, 'error');
assert.equal(seen.init.headers.Authorization, 'Bearer ' + SECRET_MARKER);
assert.equal(seen.init.headers['Content-Type'], 'application/json');
assert.deepEqual(JSON.parse(seen.init.body), { query: 'select 1', read_only: true });

// 2. Non-OK, non-array, invalid JSON, timeout, and unknown label cases.
const cases = [
  {
    name: '400 permission denied with SQLSTATE 42501',
    label: 'target_metadata',
    fetchImpl: async () => new Response(
      JSON.stringify({ code: '42501', message: `permission denied for ${CLIENT_MARKER} ${UUID_MARKER} ${SECRET_MARKER}` }),
      { status: 400 },
    ),
    expected: 'management_target_metadata_http_400_permission_denied',
  },
  {
    name: '400 undefined column 42703',
    label: 'target_metadata',
    fetchImpl: async () => new Response(
      JSON.stringify({ code: '42703', message: `column o.version does not exist ${CLIENT_MARKER}` }),
      { status: 400 },
    ),
    expected: 'management_target_metadata_http_400_undefined_column',
  },
  {
    name: '401 unauthorized',
    label: 'ledger',
    fetchImpl: async () => new Response(JSON.stringify({ message: `bad token ${SECRET_MARKER}` }), { status: 401 }),
    expected: 'management_ledger_http_401_unauthorized',
  },
  {
    name: '403 forbidden',
    label: 'receipt_manifest',
    fetchImpl: async () => new Response(JSON.stringify({ message: 'missing scope' }), { status: 403 }),
    expected: 'management_receipt_manifest_http_403_forbidden',
  },
  {
    name: '429 rate limited',
    label: 'closed_readiness',
    fetchImpl: async () => new Response(JSON.stringify({ message: 'Too Many Requests' }), { status: 429 }),
    expected: 'management_closed_readiness_http_429_rate_limited',
  },
  {
    name: '503 server error',
    label: 'ledger',
    fetchImpl: async () => new Response('upstream unavailable', { status: 503 }),
    expected: 'management_ledger_http_503_server_error',
  },
  {
    name: '200 non-array JSON',
    label: 'ledger',
    fetchImpl: async () => new Response(JSON.stringify({ message: `error ${CLIENT_MARKER}` }), { status: 200 }),
    expected: 'management_ledger_http_200_non_array',
  },
  {
    name: '200 invalid JSON',
    label: 'ledger',
    fetchImpl: async () => new Response(`not-json-${SECRET_MARKER}`, { status: 200 }),
    expected: 'management_ledger_http_200_invalid_json',
  },
  {
    name: 'timeout error',
    label: 'target_metadata',
    fetchImpl: async () => { const e = new Error(SECRET_MARKER); e.name = 'TimeoutError'; throw e; },
    expected: 'management_target_metadata_timeout',
  },
  {
    name: 'unknown label sanitised',
    label: `arbitrary-${CLIENT_MARKER}`,
    fetchImpl: async () => new Response('{}', { status: 400 }),
    expected: 'management_unknown_http_400_bad_request',
  },
];

for (const tc of cases) {
  await assert.rejects(
    () => managementReadback({ label: tc.label, query: 'select 1', accessToken: SECRET_MARKER, fetchImpl: tc.fetchImpl }),
    err => { assertSafeCode(err, tc.expected); return true; },
    tc.name,
  );
}

console.log(`managementReadback regression passed (${cases.length + 1} scenarios)`);
