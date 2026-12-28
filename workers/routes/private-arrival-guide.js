// Private arrival guide: a personal, read-only page.
//
// The token in the path is the whole authority. It is not an appointment action:
// opening the link any number of times changes nothing, so mail and security
// scanners are harmless. The page and each image are authorised separately.
//
// Default OFF. Content comes only from the PRIVATE_ARRIVAL_CONTENT binding (an R2
// bucket shape: get(key) -> { size, arrayBuffer() } | null). No configuration in
// this repository declares that binding and there is no static fallback. Object
// keys are built here from the resolver's answer; a request can only name an image
// number. Nothing on this route is logged: the URL is a secret.

import { sniffImage } from '../lib/communication-media.js';
import { createSupabaseClient, SupabaseError } from '../lib/supabase.js';

const NAMESPACE_PREFIX = '/appointments/arrival/';
const PATH_RE = /^\/appointments\/arrival\/([0-9a-f]{64})(?:\/|\/image-([1-9][0-9]?))?$/;
const GUIDE_REF_RE = /^[0-9a-f]{32}$/;
const ASSET_RE = /asset:image-([0-9]{1,3})(?![0-9])/g;
const MAX_PAGE_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function headers(contentType) {
  return {
    'Cache-Control': 'no-store, max-age=0',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    'Content-Type': contentType,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
  };
}

// One answer for every refusal: unknown, expired, revoked, switched off, no content.
function unavailable(request, status = 404) {
  const body = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>Link unavailable</title>
<body style="margin:0;padding:56px 20px;background:#f6f6f4;color:#171717;font-family:system-ui,sans-serif">
<main style="max-width:560px;margin:auto"><h1>This link is unavailable</h1>
<p>Please message your artist and they will send you the arrival details.</p></main></body></html>`;
  return new Response(request.method === 'HEAD' ? null : body, {
    status, headers: headers('text/html; charset=utf-8'),
  });
}

function parse(request) {
  try {
    const match = PATH_RE.exec(new URL(request.url).pathname);
    return match && { token: match[1], image: match[2] ? Number(match[2]) : null };
  } catch {
    return null;
  }
}

function normalizeGuide(payload, image) {
  const row = Array.isArray(payload) && payload.length === 1 ? payload[0] : null;
  if (!row || !GUIDE_REF_RE.test(row.guide_ref ?? '')
      || !Number.isInteger(row.content_version) || row.content_version < 1
      || !Number.isInteger(row.image_count) || row.image_count < 0
      || (image !== null && image > row.image_count)) return null;
  return row;
}

async function readObject(bucket, key, maxBytes) {
  const object = await bucket.get(key);
  if (!object || !(object.size > 0) || object.size > maxBytes) return null;
  const buffer = await object.arrayBuffer();
  return buffer.byteLength > 0 && buffer.byteLength <= maxBytes ? buffer : null;
}

export function isPrivateArrivalGuidePath(request) {
  try {
    return new URL(request.url).pathname.startsWith(NAMESPACE_PREFIX);
  } catch {
    return false;
  }
}

export async function handlePrivateArrivalGuideRequest(request, env, { fetchImpl = fetch } = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, {
      status: 405,
      headers: { ...headers('text/plain; charset=utf-8'), Allow: 'GET, HEAD' },
    });
  }
  const target = parse(request);
  const bucket = env?.PRIVATE_ARRIVAL_CONTENT;
  if (!target || env?.PRIVATE_ARRIVAL_GUIDE_ENABLED !== 'true'
      || typeof bucket?.get !== 'function') return unavailable(request);

  try {
    const guide = normalizeGuide(
      await createSupabaseClient(env, fetchImpl).rpc('service_resolve_private_arrival_guide', {
        p_token: target.token, p_image: target.image,
      }),
      target.image,
    );
    if (!guide) return unavailable(request);
    const prefix = `arrival/${guide.guide_ref}/v${guide.content_version}/`;

    if (target.image !== null) {
      const bytes = await readObject(bucket, `${prefix}image-${target.image}`, MAX_IMAGE_BYTES);
      const mime = bytes && sniffImage(bytes)?.mime;
      if (!IMAGE_TYPES.has(mime)) return unavailable(request);
      return new Response(request.method === 'HEAD' ? null : bytes, { headers: headers(mime) });
    }

    const bytes = await readObject(bucket, `${prefix}page.html`, MAX_PAGE_BYTES);
    if (!bytes) return unavailable(request);
    // The stored page never holds a token: it says src="asset:image-1".
    const html = new TextDecoder().decode(bytes)
      .replace(ASSET_RE, `${NAMESPACE_PREFIX}${target.token}/image-$1`);
    return new Response(request.method === 'HEAD' ? null : html, {
      headers: headers('text/html; charset=utf-8'),
    });
  } catch (error) {
    const refused = error instanceof SupabaseError && error.status < 500 && error.status !== 429;
    return unavailable(request, refused ? 404 : 503);
  }
}
