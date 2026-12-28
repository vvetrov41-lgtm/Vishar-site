const DOWNLOAD_ROUTE = 'https://api.vishartattoo.com/api/lead-magnets/download';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PDF = /^https:\/\/vishartattoo\.com\/assets\/lead-magnets\/cover-up-guide-v[0-9]+\.pdf$/;
// Public, untracked recovery asset; keep available when issuing a new guide version.
const FALLBACK_PDF = 'https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf';
const FALLBACK_LINK = `<p>If the button does not work, <a href="${FALLBACK_PDF}" rel="noreferrer">open the PDF directly</a>.</p>`;
const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; form-action 'self' https://vishartattoo.com; frame-ancestors 'none'",
};

export function leadMagnetDownloadUrl(id, channel) {
  return `${DOWNLOAD_ROUTE}?channel=${channel}&id=${id}`;
}

export async function handleLeadMagnetDownload(request, { issue, rateLimit }) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id') ?? '';
  const channel = url.searchParams.get('channel');
  const reply = (body, status, headers = {}) => new Response(body, { status, headers: { ...HEADERS, ...headers } });
  const unavailable = (status, message) => reply(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tattoo cover-up guide</title><main><p>${message}</p>${FALLBACK_LINK}</main></html>`, status, { 'Content-Type': 'text/html; charset=utf-8' });
  if (!UUID.test(id) || !['email', 'website'].includes(channel)) return reply('Link unavailable', 404);

  if (request.method === 'HEAD') return reply(null, 200);
  if (request.method === 'GET') {
    return reply(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tattoo cover-up guide</title><main><h1>Tattoo cover-up guide</h1>
<form method="post"><button type="submit">Open PDF</button></form>${FALLBACK_LINK}</main></html>`,
    200, { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (request.method !== 'POST') return reply('Method not allowed', 405, { Allow: 'GET, HEAD, POST' });
  // Email webviews may omit Origin or serialize it as null. The UUID capability,
  // rate limiter and server-owned PDF destination still gate this public route.
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== 'null' && origin !== url.origin) return unavailable(403, 'Open the link again to download the PDF');

  try {
    const address = request.headers.get('CF-Connecting-IP');
    if (!address) return unavailable(503, 'Please try again shortly');
    if (!await rateLimit(address)) return reply('Please try again shortly', 429);
    const target = await issue(id, channel);
    if (typeof target !== 'string' || !PDF.test(target)) return reply('Link unavailable', 404);
    return reply(null, 303, { Location: target });
  } catch {
    return unavailable(503, 'Please try again shortly');
  }
}
