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
});
