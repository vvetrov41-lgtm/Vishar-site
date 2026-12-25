import assert from 'node:assert/strict';
import worker, { __testing } from '../workers/gpt-actions-production-full.js';

{
  const response = await worker.fetch(
    new Request('https://gpt-actions.vishartattoo.com/privacy'),
    {},
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /artist-scoped operational CRM/);
  assert.match(html, /server-owned active Artist context/);
  assert.match(html, /legacy artist-bound GPT clients remain fixed/i);
  assert.match(html, /canonical contact information/);
  assert.match(html, /Finance and communications are separate owner-controlled capabilities/);
  assert.match(html, /Storage paths, checksums, signed URLs and file bytes are not exposed/);
  assert.match(html, /arbitrary SQL/);
  assert.match(html, /team-role administration/);
  assert.doesNotMatch(html, /retained-staging|service_role|SUPABASE_SECRET_KEY|sb_secret_/);
}

{
  const seen = [];
  const response = await worker.fetch(
    new Request('https://gpt-actions.vishartattoo.com/privacy', {
      headers: { 'CF-Connecting-IP': '203.0.113.70' },
    }),
    {
      GPT_RATE_LIMIT: {
        async limit({ key }) {
          seen.push(key);
          return { success: false };
        },
      },
    },
  );
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { error: 'rate_limited' });
  assert.deepEqual(seen, ['privacy:203.0.113.70']);
}

for (const host of ['gpt-communications.vishartattoo.com', 'gpt-operations.vishartattoo.com']) {
  const request = new Request(`https://${host}/v1/enquiries/00000000-0000-4000-8000-000000000001/gmail/history`);
  assert.equal(
    __testing.isGmailActionRoute(request),
    true,
    `${host} must route Gmail through the provider service during Builder migration`,
  );

  const seen = [];
  const response = await worker.fetch(request, {
    GMAIL_SERVICE: {
      async fetch(forwarded) {
        seen.push(new URL(forwarded.url).hostname);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(seen, [host]);
}

assert.equal(
  __testing.isGmailActionRoute(
    new Request('https://gpt-actions.vishartattoo.com/v1/enquiries/00000000-0000-4000-8000-000000000001/gmail/history'),
  ),
  false,
  'Core host must not proxy Gmail actions',
);

// Real external entrypoint -> production boundary -> shared normalization ->
// strict activity RPC. All fetches are stubbed; no production service is contacted.
{
  const env = {
    VISHAR_ENVIRONMENT: 'production',
    GPT_ACTIONS_ENABLED: 'true',
    SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_value_1234567890',
  };
  const headers = { authorization: 'Bearer header.payload.signature' };
  const host = 'https://gpt-projects.vishartattoo.com';
  const cursor = '2026-10-25T01:30:00.000850+01:00';
  const id = '22222222-2222-4222-8222-222222222222';
  const row = {
    activity_id: id,
    occurred_at: cursor,
    event_type: 'enquiry.created',
    actor_kind: 'profile',
    actor_name: null,
    client_id: '33333333-3333-4333-8333-333333333333',
    enquiry_id: null,
    project_id: null,
    session_id: null,
  };
  const requiredKeys = ['activity_id', 'occurred_at', 'event_type', 'actor_kind',
    'actor_name', 'client_id', 'enquiry_id', 'project_id', 'session_id'];
  const originalFetch = globalThis.fetch;
  const calls = [];
  let payload = [row];
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const allowed = ['/rest/v1/rpc/gpt_list_activity_filtered', '/rest/v1/rpc/gpt_list_activity'];
    assert.ok(allowed.some(path => target === env.SUPABASE_URL + path), 'unexpected offline RPC');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers.authorization, headers.authorization);
    calls.push({ target, body: JSON.parse(init.body) });
    return Response.json(payload);
  };
  try {
    const request = (path, method = 'GET') => worker.fetch(new Request(host + path, {method, headers}), env);
    const first = await request('/v1/activity/filtered?limit=1');
    assert.equal(first.status, 200);
    assert.ok(first.headers.get('content-type').startsWith('application/json'));
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const page = await first.json();
    assert.deepEqual(page, [row], 'all nine mandatory fields survive the external Worker');
    assert.deepEqual(Object.keys(page[0]).sort(), requiredKeys.slice().sort());
    for (const key of ['actor_name', 'enquiry_id', 'project_id', 'session_id']) {
      assert.ok(Object.hasOwn(page[0], key));
      assert.equal(page[0][key], null);
    }
    assert.equal(page[0].occurred_at, cursor);
    assert.equal(calls[0].target, env.SUPABASE_URL + '/rest/v1/rpc/gpt_list_activity_filtered');

    const query = new URLSearchParams({ limit: '1', before_at: page[0].occurred_at, before_id: page[0].activity_id });
    payload = [];
    const next = await request('/v1/activity/filtered?' + query);
    assert.equal(next.status, 200);
    assert.deepEqual(await next.json(), []);
    assert.equal(calls[1].body.p_before_at, cursor, 'original six-digit timestamp and offset reach the RPC');
    assert.equal(calls[1].body.p_before_id, id);

    // Legacy activity still omits nulls, including nested object properties.
    payload = [{ ...row, nested: { retained: 'yes', optional: null } }];
    const legacy = await request('/v1/activity?limit=1');
    assert.equal(legacy.status, 200);
    const legacyBody = await legacy.json();
    const { actor_name, enquiry_id, project_id, session_id, ...nonNull } = row;
    assert.deepEqual(legacyBody, [{ ...nonNull, nested: { retained: 'yes' } }]);
    assert.equal(calls[2].target, env.SUPABASE_URL + '/rest/v1/rpc/gpt_list_activity');

    // The exemption must not weaken strict validation or expose additional data.
    const { actor_name: missing, ...incomplete } = row;
    for (const invalid of [incomplete, { ...row, metadata: { private: true } }]) {
      payload = [invalid];
      const response = await request('/v1/activity/filtered?limit=1');
      assert.equal(response.status, 502);
      assert.deepEqual(await response.json(), { error: 'invalid_upstream_response' });
    }
    console.log('Full Worker filtered activity: required nulls, nine keys, exact cursor, legacy normalization and strict rejection passed.');
  } finally {
    globalThis.fetch = originalFetch;
  }
}


{
  const env = { VISHAR_ENVIRONMENT: 'production', GPT_ACTIONS_ENABLED: 'true', SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_value_1234567890' };
  const headers = { authorization: 'Bearer header.payload.signature' };
  const id = '22222222-2222-4222-8222-222222222222';
  const url = 'https://gpt-projects.vishartattoo.com/v1/enquiries/' + id + '/reply-state';
  const row = { enquiry_id: id, answered: true, first_reply_at: null, first_reply_source: null, attestation_source: 'operator_waiting_for_client', outside_crm_channel: null, outside_crm_recorded_at: null };
  let payload = row;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    assert.equal(String(target), env.SUPABASE_URL + '/rest/v1/rpc/gpt_get_enquiry_reply_state');
    assert.deepEqual(JSON.parse(init.body), { p_enquiry_id: id });
    assert.equal(init.headers.authorization, headers.authorization);
    return Response.json(payload);
  };
  try {
    for (const path of [url, url + '/']) {
      const response = await worker.fetch(new Request(path, { headers }), env);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), row, 'seven keys including null survive the external wrapper');
    }
    const { first_reply_at, ...incomplete } = row;
    payload = incomplete;
    const response = await worker.fetch(new Request(url, { headers }), env);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'invalid_upstream_response' });
  } finally { globalThis.fetch = originalFetch; }
}

console.log('GPT full production wrapper tests passed: profile-bound privacy, rate limit and Communications Gmail routing with legacy Operations compatibility.');
