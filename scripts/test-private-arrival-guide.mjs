#!/usr/bin/env node
// Synthetic only: no network, no real guide, no real token.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import telegramWorker from '../workers/telegram-drain-worker.js';
import { handleProductionBookingHostRequest } from '../workers/booking-host-production.js';
import { handlePrivateArrivalGuideRequest as handle } from '../workers/routes/private-arrival-guide.js';

const TOKEN = 'a'.repeat(64);
const REF = 'c'.repeat(32);
const url = (tail = '') => `https://booking.vishartattoo.com/appointments/arrival/${TOKEN}${tail}`;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1]);
const files = new Map([
  [`arrival/${REF}/v3/page.html`, new TextEncoder().encode('<h1>Synthetic</h1><img src="asset:image-1">')],
  [`arrival/${REF}/v3/image-1`, PNG],
  [`arrival/${REF}/v3/image-2`, new TextEncoder().encode('<svg onload="x"/>')],
]);
const reads = [];
const env = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'legacy-test-key',
  PRIVATE_ARRIVAL_GUIDE_ENABLED: 'true',
  PRIVATE_ARRIVAL_CONTENT: {
    async get(key) {
      reads.push(key);
      const bytes = files.get(key);
      return bytes ? { size: bytes.byteLength, arrayBuffer: async () => bytes.slice().buffer } : null;
    },
  },
};
const calls = [];
const backend = (status = 200, row = { guide_ref: REF, content_version: 3, image_count: 2 }) => async (href, init) => {
  calls.push({ href: String(href), body: JSON.parse(init.body) });
  return status === 200 ? Response.json([row]) : new Response('{}', { status });
};
const get = (tail, { method = 'GET', fetchImpl = backend(), environment = env } = {}) =>
  handle(new Request(url(tail), { method }), environment, { fetchImpl });
function assertPrivate(response) {
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('x-robots-tag'), /noindex/);
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'.*form-action 'none'/);
}
const logged = [];
for (const level of ['log', 'warn', 'error', 'info']) console[level] = (...args) => logged.push(args.join(' '));

// A scanner may open the page repeatedly; the only backend call is the resolver.
for (const method of ['GET', 'HEAD', 'GET']) {
  const response = await get('', { method });
  assert.equal(response.status, 200);
  assertPrivate(response);
  const text = await response.text();
  if (method === 'HEAD') assert.equal(text, '');
  else assert.match(text, new RegExp(`src="/appointments/arrival/${TOKEN}/image-1"`));
}
assert.equal(calls.length, 3);
assert.ok(calls.every((c) => c.href.endsWith('/rpc/service_resolve_private_arrival_guide') && c.body.p_token === TOKEN));

// An image passes the same authorisation, with its own number and sniffed type.
const image = await get('/image-1');
assert.equal(image.headers.get('content-type'), 'image/png');
assertPrivate(image);
assert.deepEqual(calls.at(-1).body, { p_token: TOKEN, p_image: 1 });
assert.equal((await get('/image-2')).status, 404, 'not an image');
assert.equal((await get('/image-3')).status, 404, 'beyond the declared count');

// No other key can be named, and refused names never reach the backend or storage.
let before = [calls.length, reads.length];
for (const tail of ['/page.html', '/image-0', '/image-001', '/../v2/page.html', '/image-1/x', 'b', '/%2e%2e/image-1']) {
  assert.equal((await get(tail)).status, 404, tail);
}
assert.deepEqual([calls.length, reads.length], before);

// Refusals are identical whatever the cause; a backend outage is retryable.
const denied = await (await get('', { fetchImpl: backend(403) })).text();
const off = await get('', { environment: { ...env, PRIVATE_ARRIVAL_GUIDE_ENABLED: 'false' } });
const unbound = await get('', { environment: { ...env, PRIVATE_ARRIVAL_CONTENT: undefined } });
assert.equal(off.status, 404);
assert.equal(await off.text(), denied);
assert.equal(await unbound.text(), denied);
assert.doesNotMatch(denied, new RegExp(TOKEN));
assert.equal((await get('', { fetchImpl: backend(500) })).status, 503);
assert.equal((await get('', { fetchImpl: backend(200, { guide_ref: '../x', content_version: 3, image_count: 1 }) })).status, 404);
before = [calls.length, reads.length];
for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await get('', { method })).status, 405);
assert.deepEqual([calls.length, reads.length], before);

// Shipped state: mounted, switched off, no content binding, no secret-bearing invocation logs.
const shipped = await telegramWorker.fetch(new Request(url()), { SUPABASE_URL: env.SUPABASE_URL });
assert.equal(shipped.status, 404);
assert.match(await shipped.text(), /This link is unavailable/);
const config = readFileSync(new URL('../wrangler.telegram-drain.production.toml', import.meta.url), 'utf8');
assert.match(config, /^PRIVATE_ARRIVAL_GUIDE_ENABLED = "false"$/m);
assert.doesNotMatch(config, /^\s*binding = "PRIVATE_ARRIVAL_CONTENT"/m);
assert.match(config, /invocation_logs = false/);

// The branded host forwards the path only: no browser header, no other method, no redirect.
const forwarded = [];
const proxy = (tail, init, upstream) => handleProductionBookingHostRequest(new Request(url(tail), init), {
  fetchImpl: async (href, options) => { forwarded.push({ href, options }); return upstream; },
});
const proxied = await proxy('/image-1?utm=x', { headers: { Cookie: 'private=1' } },
  new Response(PNG, { headers: { 'content-type': 'image/png', 'set-cookie': 'x=1' } }));
assert.equal(proxied.headers.get('content-type'), 'image/png');
assert.equal(proxied.headers.get('set-cookie'), null);
assert.match(proxied.headers.get('cache-control'), /no-store/);
assert.equal(forwarded[0].href, `https://telegram.vishartattoo.com/appointments/arrival/${TOKEN}/image-1`);
assert.deepEqual(Object.keys(forwarded[0].options.headers).sort(), ['Accept', 'User-Agent']);
assert.equal((await proxy('', { method: 'POST' })).status, 405);
assert.equal((await proxy('/other', {})).status, 404);
assert.equal(forwarded.length, 1);
assert.equal((await proxy('', {}, new Response(null, { status: 302, headers: { location: 'https://x.example' } }))).status, 502);

assert.equal(logged.length, 0, 'nothing on this route is logged');
process.stdout.write('private arrival guide: ok\n');
