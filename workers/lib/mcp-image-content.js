// Isolated candidate: converts an already-authorized private binary response.
// This module does not authorize, resolve a source, fetch or mount an endpoint.
import { MAX_MEDIA_BYTES, sniffImage } from './communication-media.js';

const MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export class McpImageContentError extends Error {
  constructor(code) {
    super('The original CRM image is unavailable.');
    this.name = 'McpImageContentError';
    this.code = code;
  }
}
function fail(code) { throw new McpImageContentError(code); }

async function discard(body) {
  try { await body?.cancel(); } catch { /* preserve the fixed error */ }
}

export async function originalImageContent(response, { maxBytes = MAX_MEDIA_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_MEDIA_BYTES) {
    fail('image_limit_invalid');
  }
  if (response?.status !== 200 || response.redirected) {
    await discard(response?.body);
    fail('image_unavailable');
  }
  const mime = (response.headers.get('content-type') || '').trim().toLowerCase();
  if (!MIME_TYPES.has(mime)) {
    await discard(response.body);
    fail('image_type_invalid');
  }
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) {
    await discard(response.body);
    fail('image_length_invalid');
  }
  if (length !== null && Number(length) > maxBytes) {
    await discard(response.body);
    fail('image_too_large');
  }
  const reader = response.body?.getReader();
  if (!reader) fail('image_unavailable');
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) fail('image_unavailable');
      total += value.byteLength;
      if (total > maxBytes) fail('image_too_large');
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* preserve fixed error */ }
    if (error instanceof McpImageContentError) throw error;
    fail('image_unavailable');
  } finally {
    reader.releaseLock();
  }
  if (!total || (length !== null && Number(length) !== total)) fail('image_length_invalid');
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (sniffImage(bytes.buffer)?.mime !== mime) fail('image_type_invalid');
  // MCP ImageContent requires base64 in a typed image item, not a text item.
  // Preserve exact bytes; avoid spreading a multi-megabyte array at once.
  const parts = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return { type: 'image', mimeType: mime, data: btoa(parts.join('')) };
}
