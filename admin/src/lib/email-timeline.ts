// One chronological email conversation from two sources.
//
// Live Gmail returns what the mailbox holds: the client's replies and the
// studio's own sent copies. The CRM outbox returns what the CRM queued, with
// its approval and delivery state. A message sent by the CRM therefore shows
// up in both. This module merges them into one timeline without inventing
// links between records:
//
// - A Gmail-sent CRM message carries the Gmail message id as its provider
//   receipt. When the live mailbox copy carries the same id, they are the
//   same message: one entry, with the mailbox body and the CRM status.
// - Without that exact link (the operator history routes do not carry
//   provider ids, and a Resend send has no browser-visible link to its
//   mailbox copy), a CRM message is merged only when exactly one unclaimed outbound mailbox
//   message matches recipient, subject and a narrow time window, and that
//   mailbox message matches no other CRM row. Anything ambiguous stays as two
//   entries: a duplicate is visible and harmless, a wrong merge hides a
//   status.

import type { LiveGmailMessage } from './email-api';
import type { EmailMessage } from './types';

export interface TimelineEntry {
  key: string;
  direction: 'inbound' | 'outbound';
  at: string;
  subject: string;
  from: string | null;
  to: string;
  /** Null when only the CRM row exists and its body was not loaded. */
  body: string | null;
  /** The CRM record, when this message passed through the outbox. */
  crm: (EmailMessage & { body?: string }) | null;
  /** True when the entry came from the live mailbox. */
  live: boolean;
}

const MERGE_WINDOW_MS = 15 * 60 * 1000;

export function normalizeSubject(subject: string | null | undefined): string {
  let value = (subject ?? '').trim().toLowerCase();
  // Strip any number of reply and forward prefixes, in English and Russian.
  for (;;) {
    const next = value.replace(/^(re|fw|fwd|aw|ответ|отв)\s*(\[\d+\])?\s*:\s*/i, '');
    if (next === value) break;
    value = next;
  }
  return value.replace(/\s+/g, ' ');
}

function addressIn(header: string, email: string): boolean {
  const target = email.trim().toLowerCase();
  if (!target) return false;
  return header.toLowerCase().split(/[,;]/).some((part) => {
    const angle = /<([^>]+)>/.exec(part);
    return (angle ? angle[1] : part).trim() === target;
  });
}

/** When a CRM row actually happened, for ordering. */
export function crmMoment(message: Pick<EmailMessage, 'sent_at' | 'failed_at' | 'approved_at' | 'created_at'>): string {
  return message.sent_at ?? message.failed_at ?? message.approved_at ?? message.created_at;
}

export function buildEmailTimeline(
  live: (LiveGmailMessage & { thread_subject?: string })[],
  crm: (EmailMessage & { body?: string })[],
): TimelineEntry[] {
  const gmailById = new Map<string, number>();
  live.forEach((message, index) => {
    if (message.provider_message_id) gmailById.set(message.provider_message_id, index);
  });
  const claimed = new Map<number, EmailMessage & { body?: string }>();
  const unmatched: (EmailMessage & { body?: string })[] = [];

  // Exact links first, so the heuristic never takes a message that has an
  // exact owner.
  const pending: (EmailMessage & { body?: string })[] = [];
  for (const row of crm) {
    const index = row.provider === 'google_gmail' && row.provider_message_id
      ? gmailById.get(row.provider_message_id)
      : undefined;
    if (index !== undefined && !claimed.has(index)) claimed.set(index, row);
    else pending.push(row);
  }

  const candidatesFor = (row: EmailMessage) => {
    if (row.status !== 'sent' || !row.sent_at) return [];
    const at = Date.parse(row.sent_at);
    const subject = normalizeSubject(row.subject);
    const found: number[] = [];
    live.forEach((message, index) => {
      if (claimed.has(index) || message.direction !== 'outbound') return;
      if (!addressIn(message.to, row.to_email)) return;
      if (normalizeSubject(message.subject || message.thread_subject) !== subject) return;
      const when = Date.parse(message.timestamp);
      if (!Number.isFinite(when) || Math.abs(when - at) > MERGE_WINDOW_MS) return;
      found.push(index);
    });
    return found;
  };

  // A mailbox message wanted by two CRM rows is ambiguous for both.
  const wanted = new Map<number, number>();
  const options = pending.map((row) => {
    // Gmail rows reach here only without an exact id match (the operator
    // history does not carry provider ids), so they take the same
    // unambiguous-only match as Resend copies.
    const found = candidatesFor(row);
    for (const index of found) wanted.set(index, (wanted.get(index) ?? 0) + 1);
    return found;
  });
  pending.forEach((row, position) => {
    const found = options[position];
    if (found.length === 1 && wanted.get(found[0]) === 1) claimed.set(found[0], row);
    else unmatched.push(row);
  });

  // Keys follow the letter, not its position: the operator history carries no
  // provider id and returns a capped tail, so an index can point at another
  // letter after a refresh (and take that letter's translation with it).
  const seen = new Map<string, number>();
  const liveKey = (message: LiveGmailMessage) => {
    if (message.provider_message_id) return `gmail-${message.provider_message_id}`;
    const base = `gmail-${contentHash([message.direction, message.timestamp, message.from, message.to, message.subject, message.body ?? ''].join('\u0000'))}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
  const entries: TimelineEntry[] = live.map((message, index) => ({
    key: liveKey(message),
    direction: message.direction,
    at: message.timestamp,
    subject: message.subject || message.thread_subject || '',
    from: message.from,
    to: message.to,
    // The mailbox copy is the fuller record, but when it comes back without
    // text the CRM row that was merged into it still has what was sent.
    body: message.body || claimed.get(index)?.body || null,
    crm: claimed.get(index) ?? null,
    live: true,
  }));
  for (const row of unmatched) {
    entries.push({
      key: `crm-${row.id}`,
      direction: 'outbound',
      at: crmMoment(row),
      subject: row.subject,
      from: null,
      to: row.to_email,
      body: row.body ?? null,
      crm: row,
      live: false,
    });
  }
  return entries.sort((a, b) => {
    const delta = (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0);
    return delta !== 0 ? delta : a.key.localeCompare(b.key);
  });
}

/** A short, stable FNV-1a hash for render keys; not a security boundary. */
function contentHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Long letters start folded; quoted history is the usual bulk. */
export function isLongEmail(body: string | null): boolean {
  if (!body) return false;
  return body.length > 700 || body.split('\n').length > 14;
}
