// #1554: a first enquiry from an unknown address must be visible to the artist's
// operator, without exposing bulk mail, known clients or another artist's box.
import assert from 'node:assert/strict';
import { handleGmailNewSendersRequest } from '../workers/gmail-new-senders-api.js';
import { handleGmailOperatorRequest } from '../workers/gmail-operator-api.js';
import { handleCachedGmailDiscoveryRequest } from '../workers/gmail-metadata-snapshot.js';
import { handleCompleteGmailDiscoveryRequest } from '../workers/gmail-complete-discovery-api.js';
import { __testing as gmailCrypto } from '../workers/lib/google-gmail.js';

const artist = 'a1111111-1111-4111-8111-111111111111';
const other = 'a2222222-2222-4222-8222-222222222222';
const token = 'synthetic.crm.session.token.1234567890';
// Stands in for the artist's own, partly private, mailbox.
const mailbox = 'studio@example.test';
const studio = 'info@vishartattoo.com';
const key = gmailCrypto.b64urlEncode(new Uint8Array(32).fill(7));

async function env(extra = {}, integration = 'google_gmail_vladimir') {
  const sealed = await gmailCrypto.sealToken({
    v: 1, artist_id: artist, integration_key: integration, mailbox_email: mailbox,
    refresh_token: ['synthetic', 'refresh', 'token', 'value'].join('-'),
    scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
  }, key);
  const store = new Map([[gmailCrypto.tokenKey(artist), sealed]]);
  return {
    VISHAR_ENVIRONMENT: 'production',
    SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
    SUPABASE_SECRET_KEY: ['sb', 'secret', 'synthetic', 'test', 'value'].join('_'),
    SUPABASE_PUBLISHABLE_KEY: ['sb', 'publishable', 'synthetic', 'test', 'value'].join('_'),
    GMAIL_READ_ENABLED: 'true',
    GMAIL_NEW_SENDERS_ENABLED: 'true',
    GOOGLE_OAUTH_CLIENT_ID: ['synthetic', 'client', 'id'].join('-') + '.apps.googleusercontent.com',
    GOOGLE_OAUTH_CLIENT_SECRET: ['synthetic', 'client', 'secret', 'value'].join('-'),
    GMAIL_TOKEN_ENCRYPTION_KEY: key,
    GMAIL_OAUTH_TOKENS: {
      async get(name) { return store.get(name) ?? null; },
      async put() { throw new Error('a read must not write a token'); },
      async delete() { throw new Error('a read must not delete a token'); },
    },
    ...extra,
  };
}

const message = (from, subject, at, extra = {}) => ({
  internalDate: String(Date.parse(at)),
  payload: { headers: [
    { name: 'From', value: from }, { name: 'Subject', value: subject },
    ...Object.entries({ To: studio, ...extra }).map(([name, value]) => ({ name, value })),
  ] },
});

const inbox = {
  m001: message('New Person <first@example.test>', 'Raven on forearm', '2026-12-20T10:00:00Z'),
  m002: message('New Person <first@example.test>', 'One more photo', '2026-12-21T10:00:00Z'),
  m003: message('Known Client <known@example.test>', 'See you Friday', '2026-12-21T11:00:00Z'),
  // A display name that imitates a known client must not hide the real address.
  m004: message('"known@example.test" <stranger@example.test>', 'Quote please', '2026-12-19T09:00:00Z'),
  m005: message('Shop <news@shop.example.test>', 'Sale', '2026-12-21T12:00:00Z', { 'List-Unsubscribe': '<mailto:u@shop.example.test>' }),
  // A real form says it is automatic; the person in Reply-To still wrote.
  m006: message('no-reply@forms.example.test', 'Contact form', '2026-12-22T08:00:00Z', {
    'Reply-To': 'Form Sender <form@example.test>', 'Auto-Submitted': 'auto-generated',
  }),
  m007: message('mailer-daemon@example.test', 'Undelivered', '2026-12-22T09:00:00Z'),
  m008: message(`Studio <${mailbox}>`, 'My own note', '2026-12-22T09:30:00Z'),
  // A newsletter from a no-reply address with a Reply-To is still a newsletter.
  m009: message('no-reply@list.example.test', 'Digest', '2026-12-22T10:00:00Z', {
    'Reply-To': 'editor@list.example.test', 'List-Id': '<digest.list.example.test>',
  }),
  // Private mail in the same mailbox. Neither a quoted display name nor the
  // sender's own Reply-To puts it on the studio route.
  m010: message('Old Friend <friend@example.test>', 'Dinner', '2026-12-22T11:00:00Z', {
    To: `"${studio}" <${mailbox}>`, 'Reply-To': studio,
  }),
  // Forwarding headers are anybody's to write: without the studio address in
  // To or Cc this stays unread, and the CRM does not claim to cover it.
  m011: message('Forwarded Only <forwarded@example.test>', 'Header only', '2026-12-18T09:00:00Z', {
    To: 'someone@example.test', 'X-Forwarded-To': studio, 'Delivered-To': studio,
  }),
  m012: message('Walk In <walkin@example.test>', 'Sleeve enquiry', '2026-12-18T08:00:00Z', {
    To: 'someone@example.test', Cc: `Studio <${studio}>`,
  }),
};

// The listing repeats one id: a message counts once per mailbox.
const header = (id, name) => inbox[id].payload.headers.find((item) => item.name === name)?.value || '';
function search(ids, q) {
  const terms = [.../\{([^}]*)\}/.exec(q)[1].matchAll(/(to|cc):(\S+)/g)];
  return ids.filter((id) => terms.some(([, field, value]) => header(id, field === 'to' ? 'To' : 'Cc').includes(value)));
}

function backend({ ids = [...Object.keys(inbox), 'm001'], broken = [], listing, malformed = [], ignoreQuery = false, integration = 'google_gmail_vladimir' } = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push(url);
    const path = url.pathname;
    const body = () => JSON.parse(String(init.body));
    if (path === '/rest/v1/rpc/list_capabilities') {
      return Response.json(body().p_artist_id === artist
        ? [{ artist_id: artist, capability: 'manage_communications' }] : []);
    }
    if (path === '/rest/v1/rpc/service_resolve_gmail_mailbox') {
      return Response.json([{ artist_id: artist, integration_key: integration, mailbox_email: mailbox }]);
    }
    if (path === '/rest/v1/rpc/service_match_gmail_clients') {
      assert.equal(body().p_artist_id, artist);
      return Response.json(body().p_emails.filter((e) => e === 'known@example.test')
        .map((client_email) => ({ client_id: '96310000-0000-4000-8000-000000000001', client_email })));
    }
    if (path.endsWith('/token')) return Response.json({ access_token: 'synthetic-access-token', expires_in: 3600 });
    if (path === '/gmail/v1/users/me/profile') return Response.json({ emailAddress: mailbox });
    if (path === '/gmail/v1/users/me/messages') {
      const found = ignoreQuery ? ids : search(ids, url.searchParams.get('q'));
      return Response.json(listing ?? { messages: found.map((id) => ({ id })), nextPageToken: 'older_1' });
    }
    if (path.startsWith('/gmail/v1/users/me/messages/')) {
      const id = path.split('/').pop();
      assert.equal(url.searchParams.get('format'), 'metadata');
      if (broken.includes(id)) return Response.json({ error: {} }, { status: 503 });
      return Response.json(malformed.includes(id) ? { id } : inbox[id]);
    }
    throw new Error(`unexpected downstream call: ${path}`);
  };
  return { calls, fetchImpl };
}

const ask = async (artistId, { envExtra = {}, query = '', ...options } = {}) => {
  const api = backend(options);
  const response = await handleGmailNewSendersRequest(new Request(
    `https://gmail.vishartattoo.com/v1/operator/artists/${artistId}/gmail/new-senders${query}`,
    { headers: { origin: 'https://crm.vishartattoo.com', authorization: `Bearer ${token}` } },
  ), await env(envExtra, options.integration), api.fetchImpl);
  return { response, body: await response.json(), calls: api.calls };
};

// Unknown first senders are listed once each; known, bulk, bounce and own mail are not.
{
  const { response, body, calls } = await ask(artist);
  assert.equal(response.status, 200);
  assert.deepEqual(body.senders.map((s) => [s.email, s.message_count, s.subject]), [
    ['first@example.test', 2, 'One more photo'],
    ['stranger@example.test', 1, 'Quote please'],
    ['form@example.test', 1, 'Contact form'],
    ['walkin@example.test', 1, 'Sleeve enquiry'],
  ]);
  assert.equal(JSON.stringify(body).includes('friend@'), false, 'private mail never leaves the Worker');
  assert.equal(body.automated_hidden, 3);
  assert.equal(body.scanned, 11, 'the query never fetched the header-only message');
  assert.equal(calls.some((url) => url.pathname.endsWith('/m011')), false);
  const originals = body.senders.map((s) => new URL(s.original_url));
  assert.ok(originals.every((u) => u.origin === 'https://mail.google.com' && u.searchParams.get('authuser') === mailbox));
  const second = Date.parse('2026-12-22T08:00:00Z') / 1000;
  assert.deepEqual(originals.map((u) => decodeURIComponent(u.hash.slice('#search/'.length))), [
    'from:first@example.test',
    'from:stranger@example.test',
    `from:no-reply@forms.example.test after:${second - 1} before:${second + 1}`,
    'from:walkin@example.test',
  ]);
  assert.equal(body.next_page_token, 'older_1');
  assert.equal(JSON.stringify(body).includes('m00'), false, 'no provider message id leaves the Worker');
  const list = calls.find((url) => url.pathname === '/gmail/v1/users/me/messages');
  assert.ok(list.searchParams.get('q').startsWith(`in:inbox newer_than:30d {to:${studio} cc:${studio}} `));
  assert.ok(calls.length <= 45, 'stays inside the subrequest limit');
}
// Even if Gmail returned it, a forwarding header alone proves nothing.
{
  const { body } = await ask(artist, { ignoreQuery: true });
  assert.equal(body.scanned, 12);
  assert.equal(JSON.stringify(body).includes('forwarded@'), false);
}
// A partly unreadable page says so; a wholly unreadable one is an error, not "nobody wrote".
assert.equal((await ask(artist, { broken: ['m004'] })).body.unread, 1);
assert.equal((await ask(artist, { broken: Object.keys(inbox) })).response.status, 502);
// A broken listing or message is an error or a counted gap, never an empty inbox.
for (const listing of [{}, { messages: 'oops' }, { resultSizeEstimate: 4 }, { messages: [{}] }]) {
  assert.equal((await ask(artist, { listing })).response.status, 502, JSON.stringify(listing));
}
assert.deepEqual((await ask(artist, { listing: { resultSizeEstimate: 0 } })).body.senders, []);
assert.equal((await ask(artist, { malformed: ['m004'] })).body.unread, 1);
assert.equal((await ask(artist, { malformed: Object.keys(inbox) })).response.status, 502);
// Another artist: refused before any mailbox is resolved or read.
{
  const { response, calls } = await ask(other);
  assert.equal(response.status, 403);
  assert.equal(calls.some((url) => url.pathname.includes('gmail')), false);
}
// Off unless switched on, and a mailbox with no verified studio route is not read.
for (const value of ['false', undefined]) {
  assert.equal((await ask(artist, { envExtra: { GMAIL_NEW_SENDERS_ENABLED: value } })).response.status, 404);
}
{
  const { response, body, calls } = await ask(artist, { integration: 'google_gmail_kristina' });
  assert.equal(response.status, 409);
  assert.equal(body.error, 'studio_route_unverified');
  assert.equal(calls.some((url) => url.pathname.startsWith('/gmail/')), false);
}
assert.equal((await ask(artist, { query: '?q=x' })).response.status, 400);

// Every Gmail CRM API answers the operator CRM on app. and the older crm. host, and nobody else.
for (const [handler, path] of [
  [handleGmailNewSendersRequest, 'new-senders'],
  [handleGmailOperatorRequest, 'inbox'],
  [handleCachedGmailDiscoveryRequest, 'inbox'],
  [handleCompleteGmailDiscoveryRequest, 'inbox'],
]) {
  const preflight = (origin) => handler(new Request(
    `https://gmail.vishartattoo.com/v1/operator/artists/${artist}/gmail/${path}`,
    { method: 'OPTIONS', headers: { origin } },
  ), {}, () => { throw new Error('a preflight never calls downstream'); });
  for (const origin of ['https://app.vishartattoo.com', 'https://crm.vishartattoo.com']) {
    const response = await preflight(origin);
    assert.equal(response.status, 204, `${handler.name} ${origin}`);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
  }
  for (const origin of ['https://evil.example', 'https://app.vishartattoo.com.evil.example',
    'https://preview.vishar-crm-internal.pages.dev', 'http://app.vishartattoo.com']) {
    const response = await preflight(origin);
    assert.equal(response.status, 403, `${handler.name} ${origin}`);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
}

console.log('gmail new senders: ok');
