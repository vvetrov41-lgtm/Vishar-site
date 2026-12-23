// Photos attached to a client's incoming letters, read on demand (#1586).
//
// Read-only: the existing gmail.readonly grant, nothing stored, nothing marked.
// The browser never receives a Gmail message or attachment id. It gets an
// opaque ref, and every download looks that ref up again inside the same
// client's letters, so a ref cannot reach anything outside that scope.

import { extractEmails, gmailFetch, normalizeMessage } from './google-gmail.js';

const MAX_BYTES = 4 * 1024 * 1024; // the enquiry reference limit
const MAX_MESSAGES = 15;
const MAX_IMAGES = 30;
// Signature logos arrive as small inline parts; real photos are far bigger.
const SMALL_INLINE_BYTES = 30 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function providerId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
}

function header(part, name) {
  const found = (Array.isArray(part?.headers) ? part.headers : [])
    .find((item) => String(item?.name || '').toLowerCase() === name);
  return typeof found?.value === 'string' ? found.value : '';
}

function imageParts(payload) {
  const stack = [payload].filter(Boolean);
  const found = [];
  while (stack.length) {
    const part = stack.shift();
    for (const child of Array.isArray(part?.parts) ? part.parts : []) stack.push(child);
    const mimeType = String(part?.mimeType || '').toLowerCase();
    const size = Number(part?.body?.size || 0);
    if (!IMAGE_TYPES.has(mimeType) || !part.filename || !part.partId || !(size > 0)) continue;
    const inline = header(part, 'content-id') && /^\s*inline/i.test(header(part, 'content-disposition'));
    if (inline && size < SMALL_INLINE_BYTES) continue;
    found.push({ part, mimeType, size });
  }
  return found;
}

async function imageRef(artistId, messageId, partId) {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`gmail-image:v1:${artistId}:${messageId}:${partId}`),
  );
  return [...new Uint8Array(digest)].slice(0, 16).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Image attachments of inbound letters from this client to this mailbox. */
async function findClientImages(accessToken, target, fetchImpl) {
  const [client] = extractEmails(target.client_email);
  if (!client) throw new Error('gmail_client_email_invalid');
  const query = `from:${client} has:attachment`;
  const listing = await gmailFetch(
    `/gmail/v1/users/me/messages?maxResults=${MAX_MESSAGES}&q=${encodeURIComponent(query)}`,
    accessToken, { fetchImpl },
  );
  const ids = (Array.isArray(listing.messages) ? listing.messages : [])
    .map((message) => providerId(message?.id))
    .filter(Boolean)
    .slice(0, MAX_MESSAGES);

  const images = [];
  for (const id of ids) {
    const message = await gmailFetch(`/gmail/v1/users/me/messages/${id}?format=full`, accessToken, { fetchImpl });
    // The search is only a filter; the headers decide whose letter it is.
    const letter = message.id === id ? normalizeMessage(message, {
      mailboxEmail: target.mailbox_email, clientEmail: target.client_email,
    }) : null;
    if (letter?.direction !== 'inbound') continue;
    for (const { part, mimeType, size } of imageParts(message.payload)) {
      images.push({
        ref: await imageRef(target.artist_id, id, part.partId),
        filename: String(part.filename).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120),
        mime_type: mimeType,
        byte_size: size,
        sent_at: letter.timestamp,
        subject: letter.subject,
        too_large: size > MAX_BYTES,
        source: { messageId: id, attachmentId: part.body.attachmentId, data: part.body.data },
      });
      if (images.length >= MAX_IMAGES) return images;
    }
  }
  return images;
}

export async function listClientImages(accessToken, target, fetchImpl = fetch) {
  const images = await findClientImages(accessToken, target, fetchImpl);
  return images.map(({ source, ...image }) => image);
}

function decodeBase64Url(data) {
  const match = typeof data === 'string' ? /^([A-Za-z0-9_-]+)={0,2}$/.exec(data) : null;
  if (!match) return null;
  try {
    const binary = atob(match[1].replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The type the bytes really are; the letter's own label is not trusted. */
function sniffImage(bytes) {
  const text = String.fromCharCode(...bytes.subarray(0, 12));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (text.startsWith('\x89PNG')) return 'image/png';
  if (text.startsWith('RIFF') && text.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

export async function readClientImage(accessToken, target, ref, fetchImpl = fetch) {
  const image = (await findClientImages(accessToken, target, fetchImpl)).find((item) => item.ref === ref);
  if (!image) throw new Error('gmail_image_unavailable');
  if (image.too_large) throw new Error('gmail_image_too_large');

  const { messageId, attachmentId, data } = image.source;
  let encoded = data;
  if (!encoded) {
    // Attachment ids are far longer than message ids.
    if (!/^[A-Za-z0-9_-]{1,2000}$/.test(attachmentId || '')) {
      throw new Error('gmail_image_unavailable');
    }
    const attachment = await gmailFetch(
      `/gmail/v1/users/me/messages/${messageId}/attachments/${attachmentId}`, accessToken, { fetchImpl },
    );
    encoded = attachment.data;
  }
  const bytes = decodeBase64Url(encoded);
  if (!bytes) throw new Error('gmail_image_unavailable');
  if (bytes.byteLength > MAX_BYTES) throw new Error('gmail_image_too_large');
  const mimeType = sniffImage(bytes);
  if (!mimeType) throw new Error('gmail_image_type_invalid');
  return { bytes, mimeType };
}
