import assert from 'node:assert/strict';
import test from 'node:test';
import { handleLeadMagnetDownload, leadMagnetDownloadUrl } from './download.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const url = leadMagnetDownloadUrl(id, 'email');
const pdf = 'https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf';
const origin = 'https://api.vishartattoo.com';

function submit(from = origin) {
  return new Request(url, { method: 'POST', headers: { Origin: from, 'CF-Connecting-IP': '192.0.2.1' } });
}

test('email previews never record an issue or follow a PDF redirect', async () => {
  const issue = () => assert.fail('preview attempted a write');
  for (const method of ['GET', 'HEAD']) {
    const response = await handleLeadMagnetDownload(new Request(url, { method }), { issue });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Location'), null);
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    if (method === 'GET') assert.ok((await response.text()).includes(`href="${pdf}"`));
  }
});

test('a same-origin confirmation issues only the selected PDF', async () => {
  const response = await handleLeadMagnetDownload(submit(), {
    rateLimit: async () => true,
    issue: async (token, channel) => {
      assert.equal(token, id);
      assert.equal(channel, 'email');
      return pdf;
    },
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('Location'), pdf);
});

test('cross-origin forms, unapproved destinations and outage do not redirect', async () => {
  const rateLimit = async () => true;
  const crossOrigin = await handleLeadMagnetDownload(submit('https://example.test'), {
    rateLimit, issue: () => assert.fail('cross-origin attempted a write'),
  });
  assert.equal(crossOrigin.status, 403);
  const invalid = await handleLeadMagnetDownload(submit(), { rateLimit, issue: async () => 'https://example.test/file.pdf' });
  assert.equal(invalid.status, 404);
  const failed = await handleLeadMagnetDownload(submit(), { rateLimit, issue: async () => { throw Error('unavailable'); } });
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('Location'), null);
  assert.ok((await failed.text()).includes(`href="${pdf}"`));
});


test('email webviews with missing or opaque Origin can confirm a valid link', async () => {
  for (const from of [null, 'null']) {
    const headers = { 'CF-Connecting-IP': '192.0.2.1' };
    if (from !== null) headers.Origin = from;
    let calls = 0;
    const response = await handleLeadMagnetDownload(new Request(url, { method: 'POST', headers }), {
      rateLimit: async () => true,
      issue: async (token, channel) => { calls++; assert.equal(token, id); assert.equal(channel, 'email'); return pdf; },
    });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('Location'), pdf);
    assert.equal(calls, 1);
  }
});

test('missing or opaque Origin does not bypass capability, rate limit or destination checks', async () => {
  for (const from of [null, 'null']) {
    const headers = { 'CF-Connecting-IP': '192.0.2.1' };
    if (from !== null) headers.Origin = from;
    const request = (target = url) => new Request(target, { method: 'POST', headers });
    const never = () => assert.fail('unexpected issue');
    assert.equal((await handleLeadMagnetDownload(request(url.replace(id, 'invalid')), { rateLimit: never, issue: never })).status, 404);
    assert.equal((await handleLeadMagnetDownload(request(), { rateLimit: async () => false, issue: never })).status, 429);
    assert.equal((await handleLeadMagnetDownload(request(), { rateLimit: async () => true, issue: async () => null })).status, 404);
    assert.equal((await handleLeadMagnetDownload(request(), { rateLimit: async () => true, issue: async () => 'https://example.test/file.pdf' })).status, 404);
  }
});
