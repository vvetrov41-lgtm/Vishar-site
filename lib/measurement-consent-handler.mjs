import { allowedOrigin, validate, readCookie, writeCookie } from './measurement-consent.mjs';

// Pages Functions registers this handler on deployment; only apex requests are accepted.
const APEX = 'https://vishartattoo.com';
const PATH = '/api/measurement-consent';
export async function handleMeasurementConsent(request) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'application/json; charset=utf-8',
  });
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });
  if (url.origin !== APEX || url.pathname !== PATH || url.search) return reply(404, { ok: false });
  // Same-origin GET may omit Origin. Require browser same-origin metadata in that case.
  const sameOriginRead = request.method === 'GET' && origin === null &&
    request.headers.get('Sec-Fetch-Site') === 'same-origin';
  if (!allowedOrigin(origin) && !sameOriginRead) return reply(403, { ok: false });
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
  }
  if (request.method === 'OPTIONS') {
    const method = request.headers.get('Access-Control-Request-Method');
    const requested = (request.headers.get('Access-Control-Request-Headers') || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
    if (!['GET', 'POST'].includes(method) || requested.some(x => x !== 'content-type')) return reply(403, { ok: false });
    headers.set('Access-Control-Allow-Methods', 'GET, POST');
    headers.set('Access-Control-Allow-Headers', 'Content-Type');
    return new Response(null, { status: 204, headers });
  }
  if (request.method === 'GET') {
    return reply(200, { ok: true, choice: readCookie(request.headers.get('Cookie')) });
  }
  if (request.method !== 'POST') {
    headers.set('Allow', 'GET, POST, OPTIONS');
    return reply(405, { ok: false });
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) return reply(415, { ok: false });
  // Bound actual bytes, including requests with absent or false Content-Length.
  const reader = request.body?.getReader();
  if (!reader) return reply(400, { ok: false });
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024) { await reader.cancel(); return reply(413, { ok: false }); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const choice = validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (!choice) return reply(400, { ok: false });
    headers.set('Set-Cookie', writeCookie(choice));
    // Client must read back before enabling anything; POST alone is not persistence proof.
    return reply(200, { ok: true });
  } catch { return reply(400, { ok: false }); }
}
