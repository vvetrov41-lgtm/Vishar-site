// Phase 1: pure reviewer policy, not mounted by any Worker or Pages handler.
// No credential storage, network request, production route or account creation.
// Phase 2 must authenticate the reviewer server-side and perform each state
// transition using an atomic conditional write in an isolated expiring store.
import { verifyWebhookSignature } from './instagram-webhook.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID = /^[0-9]{5,40}$/;
const MID = /^[A-Za-z0-9_=+./-]{8,255}$/;
const STATE = /^[0-9a-f]{64}$/;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const result = (ok, code, fields = {}) => Object.freeze({ ok, code, ...fields });
const time = x => Number.isSafeInteger(x) && x > 0;
const positiveId = x => typeof x === 'string' && ID.test(x);

// These inputs are trusted server facts, never browser assertions. Both live
// production professional accounts must be positively excluded by Phase 2.
export function admitReviewer(config, auth, now) {
  const { enabled, reviewerId, expiresAt, professionalId, peerId, excludedIds } = config ?? {};
  if (enabled !== true || !time(now) || !time(expiresAt) || expiresAt <= now
      || typeof reviewerId !== 'string' || !UUID.test(reviewerId)
      || !positiveId(professionalId) || !positiveId(peerId) || professionalId === peerId
      || !Array.isArray(excludedIds) || excludedIds.length < 2
      || new Set(excludedIds).size !== excludedIds.length || !excludedIds.every(positiveId)
      || excludedIds.includes(professionalId) || excludedIds.includes(peerId)) {
    return result(false, 'review_disabled_or_invalid');
  }
  if (auth?.verified !== true || auth.userId !== reviewerId
      || typeof auth.sessionId !== 'string' || !UUID.test(auth.sessionId)
      || auth.profileCount !== 0 || auth.membershipCount !== 0) return result(false, 'reviewer_denied');
  return result(true, 'reviewer_admitted');
}

// No random state generated here. Phase 2 generates 32 secure random bytes,
// stores the associated exact server-verified Auth session and identity and expires it in <=10 minutes.
export function claimReviewState(config, auth, saved, suppliedState, now) {
  if (!admitReviewer(config, auth, now).ok) return result(false, 'reviewer_denied');
  if (typeof suppliedState !== 'string' || !STATE.test(suppliedState)
      || saved?.state !== suppliedState || saved.consumed !== false
      || saved.reviewerId !== config.reviewerId || saved.sessionId !== auth.sessionId
      || saved.professionalId !== config.professionalId
      || saved.peerId !== config.peerId || !time(saved.createdAt) || !time(saved.expiresAt)
      || saved.createdAt > now || now >= saved.expiresAt || saved.expiresAt > config.expiresAt
      || saved.expiresAt - saved.createdAt > 10 * MINUTE) return result(false, 'state_denied');
  return result(true, 'state_claim_allowed', { next: Object.freeze({ ...saved, consumed: true }) });
}

export function admitConnectedAccount(config, auth, account, now) {
  if (!admitReviewer(config, auth, now).ok) return result(false, 'reviewer_denied');
  // account is the token-bound professional identity returned by trusted /me,
  // not the different app-scoped ID from code exchange.
  if (account?.professionalId !== config.professionalId
      || account?.verifiedByToken !== true || !Array.isArray(account.permissions)
      || account.permissions.length !== 2 || new Set(account.permissions).size !== 2
      || !account.permissions.includes('instagram_business_basic')
      || !account.permissions.includes('instagram_business_manage_messages')) return result(false, 'account_denied');
  return result(true, 'account_admitted');
}

// Verify original bytes before parsing; never return or log message content.
// Strict one-entry one-message subset; phase 2 isolates only an exact review
// event, otherwise invokes normal production routing unchanged.
export async function inspectReviewInbound(config, auth, raw, signature, syntheticOrServerSecret, now) {
  if (!admitReviewer(config, auth, now).ok) return result(false, 'reviewer_denied');
  if (!(raw instanceof Uint8Array) || raw.length < 1 || raw.length > 16_384
      || !await verifyWebhookSignature(raw, signature, syntheticOrServerSecret)) return result(false, 'signature_denied');
  let event;
  try { event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
  catch { return result(false, 'event_denied'); }
  if (event?.object !== 'instagram' || !Array.isArray(event.entry) || event.entry.length !== 1) {
    return result(false, 'event_denied');
  }
  const entry = event.entry[0];
  if (entry?.id !== config.professionalId || !Array.isArray(entry.messaging) || entry.messaging.length !== 1) {
    return result(false, 'event_denied');
  }
  const item = entry.messaging[0], message = item?.message;
  if (item?.sender?.id !== config.peerId || item?.recipient?.id !== config.professionalId
      || item.reaction != null || item.read != null
      || !time(item.timestamp) || item.timestamp < now - DAY || item.timestamp > now
      || !message || typeof message.mid !== 'string' || !MID.test(message.mid)
      || ['is_echo','is_deleted','is_unsupported'].some(flag => Object.hasOwn(message, flag) && typeof message[flag] !== 'boolean')
      || message.is_echo === true || message.is_deleted === true || message.is_unsupported === true
      || typeof message.text !== 'string' || message.text.trim().length < 1
      || message.text.length > 1000 || (Object.hasOwn(message,'attachments') && (!Array.isArray(message.attachments) || message.attachments.length !== 0))) {
    return result(false, 'event_denied');
  }
  return result(true, 'inbound_admitted', { evidence: Object.freeze({
    professionalId: config.professionalId, peerId: config.peerId,
    messageId: message.mid, receivedAt: now, eventAt: item.timestamp,
    signatureVerified: true, reviewerId: config.reviewerId, sessionId: auth.sessionId,
  }) });
}

// Atomic reservation before any provider send; a consumed/ambiguous attempt
// never retries. Phase 1 only returns the next state, never sends.
export function reserveReviewReply(config, auth, evidence, ledger, now) {
  if (!admitReviewer(config, auth, now).ok) return result(false, 'reviewer_denied');
  if (evidence?.signatureVerified !== true || evidence.reviewerId !== config.reviewerId || evidence.sessionId !== auth.sessionId
      || evidence.professionalId !== config.professionalId || evidence.peerId !== config.peerId
      || typeof evidence.messageId !== 'string' || !MID.test(evidence.messageId)
      || !time(evidence.eventAt) || !time(evidence.receivedAt)
      || evidence.eventAt > evidence.receivedAt || evidence.receivedAt > now || now - evidence.eventAt >= DAY
      || ledger?.reviewerId !== config.reviewerId || ledger.sessionId !== auth.sessionId || ledger.professionalId !== config.professionalId
      || ledger.peerId !== config.peerId || ledger.messageId !== evidence.messageId
      || ledger.attempt !== 'unclaimed') return result(false, 'reply_denied');
  return result(true, 'reply_reservation_allowed', { next: Object.freeze({
    ...ledger, attempt: 'consumed', reservedAt: now,
  }) });
}
