// Synthetic mailbox: listing and reading photos from a client's letters.
// No live provider, database or mail is involved.
import assert from 'node:assert/strict';
import { listClientImages, readClientImage } from '../workers/lib/gmail-attachments.js';
import { handleGmailOperatorRequest } from '../workers/gmail-operator-api.js';
import { __testing as gmailCrypto } from '../workers/lib/google-gmail.js';

const target = { artist_id: 'a1111111-1111-4111-8111-111111111111', client_email: 'client@example.test', mailbox_email: 'studio@example.test' };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const part = (partId, mimeType, filename, size, extra = {}) => ({
  partId, mimeType, filename, headers: extra.headers || [], body: { size, attachmentId: extra.attachmentId || `att-${partId}` },
});
const letter = (id, from, to, parts) => ({
  id, internalDate: '1760000000000',
  payload: { mimeType: 'multipart/mixed', headers: [{ name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: 'Idea' }], parts },
});
const messages = {
  msg1: letter('msg1', 'Client <client@example.test>', 'studio@example.test', [
    part('1', 'image/jpeg', 'photo.jpg', 200_000),
    part('2', 'image/png', 'logo.png', 4_000, { headers: [{ name: 'Content-ID', value: '<x>' }, { name: 'Content-Disposition', value: 'inline' }] }),
    part('3', 'application/pdf', 'form.pdf', 9_000),
    part('4', 'image/jpeg', 'huge.jpg', 5 * 1024 * 1024),
  ]),
  // Our own letter and a stranger's letter match the search but are not the client's.
  msg2: letter('msg2', 'studio@example.test', 'client@example.test', [part('1', 'image/jpeg', 'ours.jpg', 90_000)]),
  msg3: letter('msg3', 'stranger@example.test', 'studio@example.test', [part('1', 'image/jpeg', 'theirs.jpg', 90_000)]),
};
const calls = [];
const gmail = async (input, init = {}) => {
  const url = new URL(String(input));
  calls.push(url.pathname);
  assert.equal(init.method || 'GET', 'GET', 'the mailbox is only read');
  if (url.pathname === '/gmail/v1/users/me/messages') {
    assert.equal(url.searchParams.get('q'), 'from:client@example.test has:attachment');
    return Response.json({ messages: Object.keys(messages).map((id) => ({ id })) });
  }
  const attachment = /messages\/(\w+)\/attachments\/([\w-]+)$/.exec(url.pathname);
  if (attachment) return Response.json({ data: JPEG.toString('base64url') });
  return Response.json(messages[url.pathname.split('/').pop()]);
};

const listed = await listClientImages('token', target, gmail);
assert.deepEqual(listed.map((image) => [image.filename, image.too_large]), [['photo.jpg', false], ['huge.jpg', true]]);
assert.ok(listed.every((image) => /^[0-9a-f]{32}$/.test(image.ref)));
assert.ok(!JSON.stringify(listed).includes('att-'), 'no provider id leaves the Worker');
assert.deepEqual(await listClientImages('token', target, gmail), listed, 'refs are stable across reads');

const image = await readClientImage('token', target, listed[0].ref, gmail);
assert.equal(image.mimeType, 'image/jpeg');
assert.deepEqual([...image.bytes], [...JPEG]);
await assert.rejects(readClientImage('token', target, listed[1].ref, gmail), /gmail_image_too_large/);
await assert.rejects(readClientImage('token', { ...target, artist_id: 'b2222222-2222-4222-8222-222222222222' }, listed[0].ref, gmail), /gmail_image_unavailable/);
await assert.rejects(readClientImage('token', target, '0'.repeat(32), gmail), /gmail_image_unavailable/);

// The route: the operator's own session, then capability, binding and mailbox.
const enquiryId = '96320000-0000-4000-8000-000000000001';
const clientId = '96310000-0000-4000-8000-000000000001';
const route = `https://gmail.vishartattoo.com/v1/operator/enquiries/${enquiryId}/gmail/images`;
const encryptionKey = gmailCrypto.b64urlEncode(new Uint8Array(32).fill(7));
const sealed = await gmailCrypto.sealToken({
  v: 1,
  artist_id: target.artist_id,
  integration_key: 'google_gmail_vladimir',
  mailbox_email: target.mailbox_email,
  refresh_token: ['synthetic', 'refresh', 'token', 'value'].join('-'),
  scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
}, encryptionKey);
const env = {
  VISHAR_ENVIRONMENT: 'production',
  SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
  SUPABASE_SECRET_KEY: ['sb', 'secret', 'synthetic', 'test', 'value'].join('_'),
  SUPABASE_PUBLISHABLE_KEY: ['sb', 'publishable', 'synthetic', 'test', 'value'].join('_'),
  GOOGLE_OAUTH_CLIENT_ID: ['synthetic', 'client', 'id'].join('-'),
  GOOGLE_OAUTH_CLIENT_SECRET: ['synthetic', 'client', 'secret', 'value'].join('-'),
  GMAIL_TOKEN_ENCRYPTION_KEY: encryptionKey,
  GMAIL_OAUTH_TOKENS: { async get() { return sealed; }, async put() {}, async delete() {} },
  GMAIL_READ_ENABLED: 'true',
  GMAIL_ATTACHMENT_IMPORT_ENABLED: 'true',
};
let capabilities = [{ artist_id: target.artist_id, capability: 'manage_communications' }];
let googleCalls = 0;
const backend = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.pathname === '/rest/v1/enquiries') {
    return Response.json([{ id: enquiryId, artist_id: target.artist_id, client_id: clientId }]);
  }
  if (url.pathname === '/rest/v1/rpc/list_capabilities') return Response.json(capabilities);
  if (url.pathname === '/rest/v1/rpc/service_resolve_gmail_target') {
    return Response.json([{ ...target, enquiry_id: enquiryId, client_id: clientId, integration_key: 'google_gmail_vladimir' }]);
  }
  assert.ok(!url.pathname.startsWith('/rest/'), `unexpected database call ${url.pathname}`);
  googleCalls += 1;
  if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'synthetic-access-token' });
  if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: target.mailbox_email });
  return gmail(input, init);
};
const get = (url, flags = env) => handleGmailOperatorRequest(new Request(url, {
  headers: { origin: 'https://crm.vishartattoo.com', authorization: 'Bearer synthetic.crm.session.token.1234567890' },
}), flags, backend);

const listing = await get(route);
assert.equal(listing.status, 200);
const body = await listing.json();
assert.equal(body.enquiry_id, enquiryId);
assert.deepEqual(body.images, listed);

const download = await get(`${route}/${listed[0].ref}`);
assert.equal(download.status, 200);
assert.equal(download.headers.get('content-type'), 'image/jpeg');
assert.equal(download.headers.get('cache-control'), 'no-store');
assert.equal(download.headers.get('access-control-allow-origin'), 'https://crm.vishartattoo.com');
assert.deepEqual([...new Uint8Array(await download.arrayBuffer())], [...JPEG]);
assert.equal((await get(`${route}/${'0'.repeat(32)}`)).status, 404);
assert.equal((await get(`${route}/${listed[1].ref}`)).status, 413);

googleCalls = 0;
assert.equal((await get(route, { ...env, GMAIL_ATTACHMENT_IMPORT_ENABLED: undefined })).status, 404);
capabilities = [];
assert.equal((await get(route)).status, 403);
assert.equal(googleCalls, 0, 'neither a disabled route nor a denied operator reaches Google');

console.log('Gmail attachment checks passed');
