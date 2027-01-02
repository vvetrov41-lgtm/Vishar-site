// Public Meta WhatsApp webhook boundary.
//
// The request body is authenticated before JSON is parsed. After signature
// verification the signed WABA id + phone-number id must match exactly one
// artist-scoped encrypted binding. No request field can choose artist_id,
// integration_key, credential binding or destination.

import { providerAccountFingerprint, rpcWithAccount } from './provider-account.js';
import { queueCommunicationMedia } from './communication-media.js';
import { bindingNameFor } from './provider-routing.js';

export const WHATSAPP_WEBHOOK_PATH = '/webhook';
export const MAX_WEBHOOK_BYTES = 256 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROVIDER_ID = /^[0-9]{5,32}$/;
const WA_ID = /^[0-9]{6,20}$/;
const MESSAGE_ID = /^[A-Za-z0-9_=./-]{8,255}$/;
const MESSAGE_TYPE = /^[a-z][a-z0-9_]{1,31}$/;
const BOOKING_ACTION_PAYLOAD = /^booking_action:[0-9a-f]{64}$/;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/i;
const INTEGRATION_KEY = /^[a-z][a-z0-9_-]{2,79}$/;
const ARTIST_BINDING_PREFIX = 'ARTIST_WHATSAPP_';
const PRODUCTION_ROUTE = /^([a-z0-9]+(?:-[a-z0-9]+)*)-production$/;

export class WhatsappWebhookError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = 'WhatsappWebhookError';
    this.code = code;
    this.status = status;
  }
}

function textBytes(value) {
  return new TextEncoder().encode(value);
}

export function constantTimeEqual(left, right) {
  const a = textBytes(typeof left === 'string' ? left : '');
  const b = textBytes(typeof right === 'string' ? right : '');
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

export function integrationKeyFromWhatsappBinding(bindingName) {
  if (typeof bindingName !== 'string' || !bindingName.startsWith(ARTIST_BINDING_PREFIX)) return null;
  const encoded = bindingName.slice(ARTIST_BINDING_PREFIX.length);
  if (!encoded) return null;

  let key = '';
  for (let index = 0; index < encoded.length; index += 1) {
    const value = encoded[index];
    if (value === '_') {
      const escaped = encoded[index + 1];
      if (escaped === '_') key += '_';
      else if (escaped === 'H') key += '-';
      else return null;
      index += 1;
      continue;
    }
    if (!/[A-Z0-9]/.test(value)) return null;
    key += value.toLowerCase();
  }

  if (!INTEGRATION_KEY.test(key)) return null;
  try {
    return bindingNameFor('whatsapp', key) === bindingName ? key : null;
  } catch {
    return null;
  }
}

function legacyArtistIdEnv(integrationKey) {
  const match = PRODUCTION_ROUTE.exec(integrationKey);
  if (!match) return null;
  return `WHATSAPP_${match[1].toUpperCase().replace(/-/g, '_')}_ARTIST_ID`;
}

function parseBinding(raw, bindingName, env) {
  let credentials;
  try {
    credentials = JSON.parse(raw);
  } catch {
    throw new WhatsappWebhookError('whatsapp_webhook_binding_invalid', 503);
  }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new WhatsappWebhookError('whatsapp_webhook_binding_invalid', 503);
  }

  const phoneNumberId = typeof credentials.phoneNumberId === 'string'
    ? credentials.phoneNumberId.trim()
    : '';
  const wabaId = typeof credentials.wabaId === 'string' ? credentials.wabaId.trim() : '';
  const appSecret = typeof credentials.appSecret === 'string' ? credentials.appSecret : '';
  const envelopeArtistId = typeof credentials.artistId === 'string'
    ? credentials.artistId.trim()
    : '';
  const envelopeIntegrationKey = typeof credentials.integrationKey === 'string'
    ? credentials.integrationKey.trim()
    : '';

  if (!PROVIDER_ID.test(phoneNumberId) || !PROVIDER_ID.test(wabaId)) {
    throw new WhatsappWebhookError('whatsapp_webhook_binding_invalid', 503);
  }
  if (appSecret.length < 16 || appSecret.length > 512) {
    throw new WhatsappWebhookError('whatsapp_webhook_binding_invalid', 503);
  }

  let artistId = envelopeArtistId;
  let integrationKey = envelopeIntegrationKey;
  if (!artistId && !integrationKey) {
    integrationKey = integrationKeyFromWhatsappBinding(bindingName) || '';
    const artistIdEnv = legacyArtistIdEnv(integrationKey);
    artistId = artistIdEnv && typeof env?.[artistIdEnv] === 'string'
      ? env[artistIdEnv].trim()
      : '';
  }

  if (
    !UUID.test(artistId)
    || !INTEGRATION_KEY.test(integrationKey)
    || bindingNameFor('whatsapp', integrationKey) !== bindingName
  ) {
    throw new WhatsappWebhookError('whatsapp_webhook_route_invalid', 503);
  }

  return {
    label: integrationKey,
    artistId,
    integrationKey,
    bindingName,
    phoneNumberId,
    wabaId,
    appSecret,
  };
}

export function readWebhookRoutes(env) {
  const routes = [];

  const bindings = Object.entries(env || {})
    .filter(([name, raw]) => name.startsWith(ARTIST_BINDING_PREFIX) && typeof raw === 'string' && raw)
    .sort(([left], [right]) => left.localeCompare(right));
  for (const [bindingName, raw] of bindings) {
    if (!integrationKeyFromWhatsappBinding(bindingName)) {
      throw new WhatsappWebhookError('whatsapp_webhook_route_invalid', 503);
    }
    routes.push(parseBinding(raw, bindingName, env));
  }

  if (routes.length === 0) {
    throw new WhatsappWebhookError('whatsapp_webhook_not_configured', 503);
  }

  for (let left = 0; left < routes.length; left += 1) {
    for (let right = left + 1; right < routes.length; right += 1) {
      if (
        routes[left].bindingName === routes[right].bindingName
        || routes[left].artistId === routes[right].artistId
        || routes[left].integrationKey === routes[right].integrationKey
        || routes[left].phoneNumberId === routes[right].phoneNumberId
      ) {
        throw new WhatsappWebhookError('whatsapp_webhook_route_collision', 503);
      }
    }
  }

  return routes;
}

async function hmacHex(secret, bytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    textBytes(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes));
  return [...digest].map((value) => value.toString(16).padStart(2, '0')).join('');
}

export async function verifyWebhookSignature(rawBytes, headerValue, routes) {
  const match = typeof headerValue === 'string' ? SIGNATURE.exec(headerValue.trim()) : null;
  if (!match) return new Set();

  const expected = match[1].toLowerCase();
  const matchedBindings = new Set();
  const digestBySecret = new Map();

  for (const route of routes) {
    let digest = digestBySecret.get(route.appSecret);
    if (!digest) {
      digest = await hmacHex(route.appSecret, rawBytes);
      digestBySecret.set(route.appSecret, digest);
    }
    if (constantTimeEqual(digest, expected)) matchedBindings.add(route.bindingName);
  }

  return matchedBindings;
}

function parseProviderTimestamp(value) {
  if (typeof value !== 'string' || !/^[0-9]{9,11}$/.test(value)) return null;
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString();
}

function normaliseMessageType(value) {
  if (typeof value !== 'string') return 'unsupported';
  const lowered = value.toLowerCase();
  return MESSAGE_TYPE.test(lowered) ? lowered : 'unsupported';
}

function resolveSignedRoute(routes, matchedBindings, wabaId, phoneNumberId) {
  const matches = routes.filter((route) => (
    route.wabaId === wabaId
    && route.phoneNumberId === phoneNumberId
    && matchedBindings.has(route.bindingName)
  ));
  return matches.length === 1 ? matches[0] : null;
}

function safeFailureCode(error) {
  const code = error?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(code)
    ? code
    : 'whatsapp_webhook_error';
}

function jsonError(status) {
  return new Response(JSON.stringify({ ok: false }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function assertJsonContentType(request) {
  const raw = request.headers.get('Content-Type') || '';
  const mediaType = raw.split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    throw new WhatsappWebhookError('whatsapp_webhook_content_type_invalid', 415);
  }
}

async function readBoundedBody(request) {
  const declared = request.headers.get('Content-Length');
  if (declared && /^[0-9]+$/.test(declared) && Number(declared) > MAX_WEBHOOK_BYTES) {
    throw new WhatsappWebhookError('whatsapp_webhook_too_large', 413);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) throw new WhatsappWebhookError('whatsapp_webhook_empty', 400);
  if (bytes.byteLength > MAX_WEBHOOK_BYTES) {
    throw new WhatsappWebhookError('whatsapp_webhook_too_large', 413);
  }
  return bytes;
}

// Counts only: where each delivered message ended up. Meta is told 200 for most
// of the outcomes that store nothing and does not resend those, so without this
// line a lost message leaves no trace. Never add ids, numbers or content.
//
// stored / already_stored: the database returned a message receipt.
// unconfirmed: acknowledged without one, so it may be a duplicate. Not proven lost.
// booking_actions: a button the booking action took; it returns no receipt.
// followup_failed: of the accounted messages, a later caption or media step failed.
function newAccounting() {
  return { received: 0, stored: 0, already_stored: 0, unconfirmed: 0, booking_actions: 0,
    not_stored: {}, unfinished: 0, followup_failed: 0, changes_not_read: 0 };
}

function accountedMessages(accounting) {
  return accounting.stored + accounting.already_stored + accounting.unconfirmed + accounting.booking_actions
    + Object.values(accounting.not_stored).reduce((sum, n) => sum + n, 0);
}

function countNotStored(accounting, reason, count = 1) {
  if (count > 0) accounting.not_stored[reason] = (accounting.not_stored[reason] || 0) + count;
}

function messagesIn(change) {
  const value = change?.value;
  return (Array.isArray(value?.messages) ? value.messages.length : 0)
    + (Array.isArray(value?.message_echoes) ? value.message_echoes.length : 0);
}

// The reaction with its target and emoji (no emoji means removed). There is no
// unbound fallback: a failed or unreadable receipt fails the delivery and Meta
// retries it. Null means the database refused to bind it and wrote nothing.
async function recordReaction(supabase, route, event, contactWaId, providerMessageId, providerTimestamp, direction) {
  const target = typeof event?.reaction?.message_id === 'string' ? event.reaction.message_id.trim() : '';
  const emoji = typeof event?.reaction?.emoji === 'string' ? event.reaction.emoji.trim() : '';
  const receipt = await supabase.rpc('service_record_whatsapp_reaction', {
    p_artist_id: route.artistId,
    p_integration_key: route.integrationKey,
    p_contact_wa_id: contactWaId,
    p_provider_message_id: providerMessageId,
    p_provider_timestamp: providerTimestamp,
    p_direction: direction,
    p_target_provider_message_id: MESSAGE_ID.test(target) ? target : null,
    p_emoji: emoji || null,
  });
  if (receipt?.changed === false && receipt.message_id === null && receipt.reason === 'reaction_unbound') {
    return null;
  }
  const stored = typeof receipt?.message_id === 'string' && UUID.test(receipt.message_id);
  const valid = typeof receipt?.changed === 'boolean' && receipt.reason === undefined
    && (direction === 'inbound'
      ? stored && typeof receipt.conversation_id === 'string' && UUID.test(receipt.conversation_id)
      // A duplicate echo carries no id.
      : (receipt.changed ? stored : receipt.message_id === null));
  if (!valid) throw receiptFailure('whatsapp_reaction_receipt_invalid');
  return receipt;
}

// Meta supplies a display name alongside the sender's WhatsApp ID. It is
// only a cosmetic label, never proof of client identity or a routing input.
function inboundParticipantLabel(value, contactWaId) {
  if (!Array.isArray(value?.contacts)) return null;
  const matches = value.contacts.filter(contact => contact?.wa_id === contactWaId);
  if (matches.length !== 1 || typeof matches[0]?.profile?.name !== 'string') return null;
  const label = matches[0].profile.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  return Array.from(label).slice(0, 160).join('').trim() || null;
}

async function ingestMessages(value, route, supabase, accounting) {
  const messages = Array.isArray(value?.messages) ? value.messages : [];
  for (const message of messages) {
    const contactWaId = typeof message?.from === 'string' ? message.from.trim() : '';
    const providerMessageId = typeof message?.id === 'string' ? message.id.trim() : '';
    const providerTimestamp = parseProviderTimestamp(message?.timestamp);
    if (!WA_ID.test(contactWaId) || !MESSAGE_ID.test(providerMessageId) || !providerTimestamp) {
      countNotStored(accounting, !WA_ID.test(contactWaId) ? 'sender_unreadable'
        : !MESSAGE_ID.test(providerMessageId) ? 'message_id_unreadable' : 'timestamp_unreadable');
      continue;
    }

    const messageType = normaliseMessageType(message?.type);

    // Approved template quick replies arrive as signed WhatsApp button events.
    // The opaque payload is applied atomically with inbound persistence by the
    // database, so a webhook retry cannot record the click without applying it.
    const bookingActionPayload = messageType === 'button'
      && typeof message?.button?.payload === 'string'
      && BOOKING_ACTION_PAYLOAD.test(message.button.payload)
      ? message.button.payload
      : null;

    if (bookingActionPayload) {
      const actionResult = await supabase.rpc('service_apply_whatsapp_booking_card_action', {
        p_artist_id: route.artistId,
        p_integration_key: route.integrationKey,
        p_contact_wa_id: contactWaId,
        p_provider_message_id: providerMessageId,
        p_provider_timestamp: providerTimestamp,
        p_payload: bookingActionPayload,
      });
      // The database records the tap only when it applies the action. A tap on
      // a card that is no longer actionable (expired, already used, superseded
      // by a reschedule) is still something the client did: without a record
      // the artist never learns the client tried to answer. Fall through to
      // the ordinary inbound record, which is idempotent on the provider
      // message id, so a webhook retry cannot duplicate it. The opaque payload
      // is never stored.
      const applied = actionResult?.applied === true && actionResult?.replayed === false
        && ((actionResult.action === 'confirm_attendance' && actionResult.outcome === 'attendance_confirmed')
          || (actionResult.action === 'request_reschedule' && actionResult.outcome === 'reschedule_requested'));
      const replayed = actionResult?.applied === false && actionResult?.replayed === true
        && actionResult?.reason === 'provider_event_replayed';
      if (applied || replayed) {
        accounting.booking_actions += 1;
        continue;
      }
      if (actionResult?.applied !== false || actionResult?.reason !== 'action_unavailable'
          || actionResult?.replayed === true) {
        const error = new Error('whatsapp_booking_action_receipt_invalid');
        error.code = 'whatsapp_booking_action_receipt_invalid';
        throw error;
      }
    }

    let body = null;
    if (messageType === 'text') {
      body = typeof message?.text?.body === 'string' ? message.text.body : '';
      if (!body.trim()) {
        countNotStored(accounting, 'text_empty');
        continue;
      }
      // The outbound API's 4096-character limit is not a safe inbound
      // filter. Pass the complete bounded request body to the canonical
      // RPC. Until storage accepts longer text, its rejection must produce
      // a retryable response, never an acknowledged silent drop.
    }
    // Canonical media ingestion accepts only a null body. Persist signed
    // video/document captions separately after its idempotent receipt.
    const mediaCaption = (messageType === 'video' || messageType === 'document')
      ? boundedMediaCaption(message?.[messageType]) : null;

    const receipt = messageType === 'reaction'
      ? await recordReaction(supabase, route, message, contactWaId, providerMessageId, providerTimestamp, 'inbound')
      // route was chosen by the verified signature, WABA and phone_number_id.
      : await rpcWithAccount(supabase, 'service_record_communication_inbound_with_account',
        'record_whatsapp_inbound_message', {
          p_artist_id: route.artistId,
          p_integration_key: route.integrationKey,
          p_contact_wa_id: contactWaId,
          p_provider_message_id: providerMessageId,
          p_provider_timestamp: providerTimestamp,
          p_message_type: messageType,
          p_body: body,
        }, await providerAccountFingerprint('whatsapp', route.phoneNumberId),
        { p_channel: 'whatsapp', p_external_contact_id: contactWaId, p_contact_wa_id: undefined });
    // Refused before anything was written: unknown thread, account or target.
    if (messageType === 'reaction' && receipt === null) {
      countNotStored(accounting, 'reaction_unbound');
      continue;
    }
    // A successful HTTP response alone is not the installed RPC's persistence
    // contract. A duplicate (changed=false) also carries both committed IDs.
    // Retry ambiguous outcomes; database idempotency protects an earlier commit.
    if (
      typeof receipt?.message_id !== 'string' || !UUID.test(receipt.message_id)
      || typeof receipt?.conversation_id !== 'string' || !UUID.test(receipt.conversation_id)
      || typeof receipt?.changed !== 'boolean'
    ) {
      const error = new Error('whatsapp_inbound_receipt_invalid');
      error.code = 'whatsapp_inbound_receipt_invalid';
      throw error;
    }
    accounting[receipt.changed ? 'stored' : 'already_stored'] += 1;

    if (mediaCaption !== null) {
      const captionReceipt = await supabase.rpc('service_record_whatsapp_media_caption', {
        p_artist_id: route.artistId,
        p_integration_key: route.integrationKey,
        p_provider_message_id: providerMessageId,
        p_external_contact_id: contactWaId,
        p_message_type: messageType,
        p_direction: 'inbound',
        p_caption: mediaCaption,
      });
      // Do not ACK a lost or ambiguous caption. Meta retries are safe because
      // the canonical message is unique on artist/channel/provider id.
      if (captionReceipt?.recorded !== true) {
        throw receiptFailure('whatsapp_inbound_caption_receipt_invalid');
      }
    }

    // The signed webhook carries a short-lived Meta media identifier, never
    // the audio bytes. Store it only in the private retry queue, after the
    // idempotent inbound record exists. A failed queue write returns 503 so
    // Meta may retry; no transcription work delays the webhook response.
    // Photos are copied later by the media drain; the caption is the client's
    // own text. A valid inbound media source needs a positive queue receipt.
    if (messageType === 'image') {
      const mediaId = typeof message?.image?.id === 'string' ? message.image.id.trim() : '';
      if (/^[0-9]{5,32}$/.test(mediaId)) {
        const mediaReceipt = await supabase.rpc('service_queue_communication_media', {
          p_artist_id: route.artistId,
          p_channel: 'whatsapp',
          p_integration_key: route.integrationKey,
          p_provider_message_id: providerMessageId,
          p_kind: 'image',
          p_media_id: mediaId,
          p_media_url: null,
          p_caption: imageCaption(message.image),
        });
        if (mediaReceipt?.queued !== true) throw receiptFailure('whatsapp_inbound_media_receipt_invalid');
      }
    }

    if (messageType === 'audio') {
      const mediaId = typeof message?.audio?.id === 'string' ? message.audio.id.trim() : '';
      if (/^[0-9]{5,32}$/.test(mediaId)) {
        const mediaReceipt = await supabase.rpc('service_queue_communication_media', {
          p_artist_id: route.artistId,
          p_channel: 'whatsapp',
          p_integration_key: route.integrationKey,
          p_provider_message_id: providerMessageId,
          p_kind: 'audio',
          p_media_id: mediaId,
          p_media_url: null,
          p_caption: null,
        });
        if (mediaReceipt?.queued !== true) throw receiptFailure('whatsapp_inbound_media_receipt_invalid');
      }
    }

    // Only a newly persisted, signed inbound event may refresh the label.
    // Historical duplicate deliveries cannot overwrite a more recent name.
    // Optional enrichment must never prevent delivery or media persistence.
    if (receipt.changed) {
      const label = inboundParticipantLabel(value, contactWaId);
      if (label !== null) {
        try {
          const result = await supabase.rpc('service_update_communication_participant', {
            p_artist_id: route.artistId,
            p_channel: 'whatsapp',
            p_external_contact_id: contactWaId,
            p_username: null,
            p_display_label: label,
          });
          if (result?.changed !== true) throw receiptFailure('whatsapp_participant_label_not_saved');
        } catch {
          // No names, phone numbers, payloads or provider errors in logs.
          console.warn('whatsapp participant label not saved');
        }
      }
    }
  }
}

// A reply the artist typed in the WhatsApp Business app on a Coexistence
// number arrives as an `smb_message_echoes` change (documented by Meta for
// Business-app onboarding). Recording it keeps the CRM honest about what the
// client received and lets "the artist answered" be seen. The echo is
// addressed *to* the client; it never opens a conversation, and the provider
// message id deduplicates retries and echoes of messages the CRM sent itself.
export function normaliseEcho(echo) {
  const contactWaId = typeof echo?.to === 'string' ? echo.to.replace(/^\+/, '').trim() : '';
  const providerMessageId = typeof echo?.id === 'string' ? echo.id.trim() : '';
  const providerTimestamp = parseProviderTimestamp(echo?.timestamp);
  if (!WA_ID.test(contactWaId) || !MESSAGE_ID.test(providerMessageId) || !providerTimestamp) return null;
  const messageType = normaliseMessageType(echo?.type);
  let body = null;
  if (messageType === 'text') {
    body = typeof echo?.text?.body === 'string' ? echo.text.body : '';
    if (!body.trim() || body.length > 4096) return null;
  }
  // Only image/audio have a download queue. Video/document captions still
  // belong to a recorded provider-app echo, never to an invented media row.
  const media = ['image', 'audio', 'video', 'document'].includes(messageType)
    ? echo?.[messageType] : null;
  const mediaId = (messageType === 'image' || messageType === 'audio')
    && typeof media?.id === 'string' && /^[0-9]{5,32}$/.test(media.id.trim())
    ? media.id.trim() : null;
  const caption = messageType === 'image' ? imageCaption(media)
    : (messageType === 'video' || messageType === 'document')
      ? boundedMediaCaption(media) : null;
  return { contactWaId, providerMessageId, providerTimestamp, messageType, body, mediaId, caption };
}

/** Never silently truncate a signed video/document caption. */
function boundedMediaCaption(media) {
  const caption = typeof media?.caption === 'string' ? media.caption.trim() : '';
  if (caption.length > 4096) throw receiptFailure('whatsapp_media_caption_too_long');
  return caption || null;
}

/** A photo caption, trimmed; null when absent or longer than a message body. */
export function imageCaption(image) {
  const caption = typeof image?.caption === 'string' ? image.caption.trim() : '';
  return caption && caption.length <= 4096 ? caption : null;
}

async function ingestEchoes(value, route, supabase, accounting) {
  const echoes = Array.isArray(value?.message_echoes) ? value.message_echoes : [];
  for (const echo of echoes) {
    const normalised = normaliseEcho(echo);
    if (!normalised) {
      countNotStored(accounting, 'echo_unreadable');
      continue;
    }
    const echoReceipt = normalised.messageType === 'reaction'
      ? await recordReaction(supabase, route, echo, normalised.contactWaId,
        normalised.providerMessageId, normalised.providerTimestamp, 'outbound')
      : await rpcWithAccount(supabase, 'service_record_communication_echo_with_account',
        'record_communication_outbound_echo', {
          p_artist_id: route.artistId,
          p_channel: 'whatsapp',
          p_integration_key: route.integrationKey,
          p_external_contact_id: normalised.contactWaId,
          p_provider_message_id: normalised.providerMessageId,
          p_provider_timestamp: normalised.providerTimestamp,
          p_message_type: normalised.messageType,
          p_body: normalised.body,
          p_attachments: [],
        }, await providerAccountFingerprint('whatsapp', route.phoneNumberId));
    if (normalised.messageType === 'reaction' && echoReceipt === null) {
      countNotStored(accounting, 'reaction_unbound');
      continue;
    }
    const echoStored = echoReceipt?.changed === true && UUID.test(echoReceipt?.message_id ?? '');
    if (echoStored) accounting.stored += 1;
    if (normalised.caption !== null
        && (normalised.messageType === 'video' || normalised.messageType === 'document')) {
      const captionReceipt = await supabase.rpc('service_record_whatsapp_media_caption', {
        p_artist_id: route.artistId,
        p_integration_key: route.integrationKey,
        p_provider_message_id: normalised.providerMessageId,
        p_external_contact_id: normalised.contactWaId,
        p_message_type: normalised.messageType,
        p_direction: 'outbound',
        p_caption: normalised.caption,
      });
      // The legacy echo RPC returns the same null message_id both for
      // duplicate provider IDs and ignored unknown contacts. Only an
      // explicit artist-scoped SQL "unknown_contact" result may be ACKed.
      const explicitlyIgnored = echoReceipt?.changed === false
        && echoReceipt?.message_id === null
        && captionReceipt?.recorded === false
        && captionReceipt?.reason === 'unknown_contact';
      if (captionReceipt?.recorded !== true && !explicitlyIgnored) {
        throw receiptFailure('whatsapp_echo_caption_receipt_invalid');
      }
      if (explicitlyIgnored) countNotStored(accounting, 'unknown_contact');
      else if (!echoStored) accounting.unconfirmed += 1;
    } else if (!echoStored) {
      // The echo RPC answers a duplicate and an unknown contact alike.
      accounting.unconfirmed += 1;
    }
    if (normalised.mediaId) {
      await queueCommunicationMedia(supabase, {
        artistId: route.artistId, channel: 'whatsapp', integrationKey: route.integrationKey,
        providerMessageId: normalised.providerMessageId, kind: normalised.messageType,
        mediaId: normalised.mediaId, caption: normalised.caption,
      });
    }
  }
}

async function ingestStatuses(value, route, supabase) {
  const statuses = Array.isArray(value?.statuses) ? value.statuses : [];
  for (const status of statuses) {
    const providerMessageId = typeof status?.id === 'string' ? status.id.trim() : '';
    const providerTimestamp = parseProviderTimestamp(status?.timestamp);
    const providerStatus = typeof status?.status === 'string' ? status.status.toLowerCase() : '';
    if (!MESSAGE_ID.test(providerMessageId) || !providerTimestamp) continue;
    if (!['sent', 'delivered', 'read', 'failed'].includes(providerStatus)) continue;

    // Signed Meta failures can contain phone numbers in message/details.
    // Retain only the allow-shaped numeric provider code, never the payload.
    const metaCode = status?.errors?.[0]?.code;
    if (providerStatus === 'failed'
        && Number.isInteger(metaCode) && metaCode > 0 && metaCode <= 999999) {
      console.warn('whatsapp delivery status failed', JSON.stringify({ meta_code: metaCode }));
    }
    await supabase.rpc('record_whatsapp_message_status', {
      p_artist_id: route.artistId,
      p_integration_key: route.integrationKey,
      p_provider_message_id: providerMessageId,
      p_status: providerStatus,
      p_provider_timestamp: providerTimestamp,
    });
  }
}

async function processPayload(payload, routes, matchedBindings, supabase) {
  const accounting = newAccounting();
  const summary = { unrouted: 0, accounting };
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload?.entry)) return summary;
  // Counted up front, so a delivery cut short still knows what it was sent.
  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      accounting.received += messagesIn(change);
    }
  }

  // A single failed RPC must not starve independent siblings. Still refuse
  // to acknowledge the delivery; the durable journal is not active yet.
  // Bound extra failed attempts during a database outage.
  const maxFailures = 5;
  let failures = 0;
  let firstFailureCode;
  async function attempt(run) {
    const before = accountedMessages(accounting);
    try {
      await run();
    } catch (error) {
      if (accountedMessages(accounting) > before) accounting.followup_failed += 1;
      failures++;
      firstFailureCode ??= safeFailureCode(error);
    }
    return failures < maxFailures;
  }
  delivery: for (const entry of payload.entry) {
    const wabaId = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!PROVIDER_ID.test(wabaId) || !Array.isArray(entry?.changes)) {
      for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
        countNotStored(accounting, 'route_unreadable', messagesIn(change));
      }
      continue;
    }

    for (const change of entry.changes) {
      if (change?.field !== 'messages' && change?.field !== 'smb_message_echoes') {
        accounting.changes_not_read += 1;
        countNotStored(accounting, 'change_not_read', messagesIn(change));
        continue;
      }
      const value = change?.value;
      const phoneNumberId = typeof value?.metadata?.phone_number_id === 'string'
        ? value.metadata.phone_number_id.trim()
        : '';
      if (!PROVIDER_ID.test(phoneNumberId)) {
        countNotStored(accounting, 'route_unreadable', messagesIn(change));
        continue;
      }

      const route = resolveSignedRoute(routes, matchedBindings, wabaId, phoneNumberId);
      if (!route) {
        // Audit M-4: Meta receives 200 for this event and will not resend it.
        // Count it so a phone-number or WABA drift is visible in Worker logs.
        summary.unrouted += 1;
        countNotStored(accounting, 'unrouted', messagesIn(change));
        continue;
      }

      if (change.field === 'smb_message_echoes') {
        countNotStored(accounting, 'change_not_read', Array.isArray(value?.messages) ? value.messages.length : 0);
        for (const echo of Array.isArray(value?.message_echoes) ? value.message_echoes : []) {
          if (!await attempt(() => ingestEchoes({ ...value, message_echoes: [echo] }, route, supabase, accounting))) break delivery;
        }
        continue;
      }
      countNotStored(accounting, 'change_not_read', Array.isArray(value?.message_echoes) ? value.message_echoes.length : 0);
      for (const message of Array.isArray(value?.messages) ? value.messages : []) {
        if (!await attempt(() => ingestMessages({ ...value, messages: [message] }, route, supabase, accounting))) break delivery;
      }
      for (const status of Array.isArray(value?.statuses) ? value.statuses : []) {
        if (!await attempt(() => ingestStatuses({ ...value, statuses: [status] }, route, supabase))) break delivery;
      }
      // history and smb_app_state_sync are not interpreted; unknown change
      // content is ignored without persistence.
    }
  }
  // Failed, or never attempted after the failure limit. Meta retries these.
  accounting.unfinished = accounting.received - accountedMessages(accounting);
  if (accounting.unfinished || accounting.unconfirmed || accounting.followup_failed
      || accounting.changes_not_read || Object.keys(accounting.not_stored).length) {
    console.warn('whatsapp inbound accounting', JSON.stringify(accounting));
  }
  if (failures) {
    console.warn('whatsapp webhook partial delivery', JSON.stringify({
      failures, unrouted: summary.unrouted,
    }));
    throw receiptFailure(firstFailureCode);
  }
  return summary;
}

// Dormant adapter seam: no production caller supplies a receipt sink yet.
// Capture complete changes so unsupported schemas, history and identity context
// are not silently discarded. A future processor must split/classify each
// change, preserve canonical event idempotency and distinguish historical
// events before this mode can be enabled. No request field can enable it.
function receiptFailure(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function validReceiptId(value) {
  if (Number.isSafeInteger(value)) return value > 0;
  return typeof value === 'string' && (UUID.test(value)
    || (/^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n));
}

async function captureSignedPayload(payload, routes, matchedBindings, sink) {
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)
      || payload.entry.length === 0) {
    throw receiptFailure('whatsapp_receipt_envelope_invalid');
  }
  const batches = new Map();
  // Resolve the entire batch first. Never guess an artist from a WABA alone,
  // even when only one binding has a matching app secret.
  for (const entry of payload.entry) {
    const wabaId = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!PROVIDER_ID.test(wabaId) || !Array.isArray(entry.changes) || entry.changes.length === 0) {
      throw receiptFailure('whatsapp_receipt_envelope_invalid');
    }
    for (const change of entry.changes) {
      const phoneNumberId = typeof change?.value?.metadata?.phone_number_id === 'string'
        ? change.value.metadata.phone_number_id.trim() : '';
      if (!PROVIDER_ID.test(phoneNumberId)) {
        throw receiptFailure('whatsapp_receipt_route_unverified');
      }
      const route = resolveSignedRoute(routes, matchedBindings, wabaId, phoneNumberId);
      if (!route) throw receiptFailure('whatsapp_receipt_route_unverified');
      if (!batches.has(route.bindingName)) {
        // The trusted sink resolves its own scoped credentials and version
        // from this verified route tuple; do not pass the Meta app secret.
        batches.set(route.bindingName, { scope: Object.freeze({
          artistId: route.artistId, integrationKey: route.integrationKey,
          wabaId: route.wabaId, phoneNumberId: route.phoneNumberId,
        }), items: [] });
      }
      batches.get(route.bindingName).items.push({ kind: 'signed_change_v1', change });
    }
  }
  for (const { scope, items } of batches.values()) {
    let result;
    try {
      result = await sink.capture(scope, items);
    } catch {
      // Do not propagate provider payloads or sink exception text/codes.
      throw receiptFailure('whatsapp_receipt_capture_failed');
    }
    if (!Array.isArray(result?.receipt_ids) || result.receipt_ids.length !== items.length
        || !result.receipt_ids.every(validReceiptId)) {
      throw receiptFailure('whatsapp_receipt_ack_invalid');
    }
  }
}

export async function handleWhatsappWebhook(request, env, supabase = null, receiptSink = null) {
  const url = new URL(request.url);
  if (url.pathname !== WHATSAPP_WEBHOOK_PATH) return new Response('Not found', { status: 404 });

  if (request.method === 'GET') {
    const mode = url.searchParams.get('hub.mode') || '';
    const suppliedToken = url.searchParams.get('hub.verify_token') || '';
    const challenge = url.searchParams.get('hub.challenge') || '';
    const expectedToken = typeof env?.WHATSAPP_WEBHOOK_VERIFY_TOKEN === 'string'
      ? env.WHATSAPP_WEBHOOK_VERIFY_TOKEN
      : '';

    if (
      mode !== 'subscribe'
      || !expectedToken
      || !challenge
      || !constantTimeEqual(suppliedToken, expectedToken)
    ) {
      return new Response('Forbidden', { status: 403 });
    }
    return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } });
  }

  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST' } });
  }

  try {
    assertJsonContentType(request);
    if (receiptSink !== null ? typeof receiptSink?.capture !== 'function'
        : (!supabase || typeof supabase.rpc !== 'function')) {
      throw new WhatsappWebhookError('whatsapp_webhook_database_unavailable', 503);
    }

    const routes = readWebhookRoutes(env);
    const rawBytes = await readBoundedBody(request);
    const matchedBindings = await verifyWebhookSignature(
      rawBytes,
      request.headers.get('X-Hub-Signature-256'),
      routes
    );
    if (matchedBindings.size === 0) {
      throw new WhatsappWebhookError('whatsapp_webhook_signature_invalid', 401);
    }

    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(rawBytes));
    } catch {
      throw new WhatsappWebhookError('whatsapp_webhook_json_invalid', 400);
    }

    if (receiptSink !== null) {
      await captureSignedPayload(payload, routes, matchedBindings, receiptSink);
      return new Response('EVENT_RECEIVED', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    const summary = await processPayload(payload, routes, matchedBindings, supabase);
    if (summary.unrouted > 0) {
      console.warn('whatsapp webhook unrouted changes', JSON.stringify({ unrouted: summary.unrouted }));
    }
    return new Response('EVENT_RECEIVED', { status: 200, headers: { 'Content-Type': 'text/plain' } });
  } catch (error) {
    if (error instanceof WhatsappWebhookError) return jsonError(error.status);
    // Meta retries a 503, which is right for an outage. A deterministic
    // database rejection is retried just the same and would otherwise stay
    // invisible, so the bounded failure code is logged. No message content,
    // contact number or provider identifier is ever logged.
    console.error('whatsapp webhook ingest failed', JSON.stringify({ code: safeFailureCode(error) }));
    return jsonError(503);
  }
}

export const __testing = {
  parseProviderTimestamp,
  normaliseMessageType,
  resolveSignedRoute,
  processPayload,
};
