import { describe, expect, it } from 'vitest';
import {
  attachmentChips,
  avatarInitials,
  emailDisplayState,
  emailStateLabel,
  isEmailDeliveryProblem,
  matchesSearch,
  messageDelivery,
  shortActivityTime,
} from '../lib/messenger';
import { buildEmailTimeline, isLongEmail, normalizeSubject } from '../lib/email-timeline';
import { clearInboxCache, readInboxCache, recallInboxScroll, rememberInboxScroll, writeInboxCache } from '../lib/inbox-session';
import type { EmailMessage } from '../lib/types';
import { hasPendingDraft, mergeInbox, type InboxItem } from '../lib/inbox-items';
import { translationPieces } from '../lib/message-translate-api';
import { compareMessages } from '../lib/communications-api';
import { nextMicrosecond } from '../pages/InboxPage';
import type { LiveGmailMessage } from '../lib/email-api';

const crm = (overrides: Partial<EmailMessage> = {}): EmailMessage => ({
  id: 'e1', artist_id: 'a', status: 'sent', to_email: 'diana@example.com', subject: 'Your deposit',
  created_by_kind: 'human', created_at: '2026-08-31T09:58:00Z', client_id: 'c', enquiry_id: 'q', project_id: null,
  approved_at: '2026-08-31T09:59:00Z', sent_at: '2026-08-31T10:00:00Z', failed_at: null, error_code: null,
  provider_delivery_status: null, provider: 'resend', provider_message_id: 'r-uuid', ...overrides,
});
const live = (overrides: Partial<LiveGmailMessage> = {}): LiveGmailMessage => ({
  from: 'studio@example.test', to: 'Diana <diana@example.com>', subject: 'Your deposit',
  timestamp: '2026-08-31T10:01:00Z', body: 'Here is the link.', direction: 'outbound', untrusted_content: true, ...overrides,
});

describe('delivery labels never claim more than the provider reported', () => {
  it('shows sent as accepted, not delivered', () => {
    expect(emailDisplayState(crm())).toBe('accepted');
    expect(emailStateLabel('accepted', 'ru', 'resend')).toBe('Принято Resend');
    expect(emailDisplayState(crm({ provider_delivery_status: 'delivered' }))).toBe('delivered');
  });
  it('lets a webhook event outrank the outbox status', () => {
    expect(emailDisplayState(crm({ provider_delivery_status: 'bounced' }))).toBe('bounced');
    expect(isEmailDeliveryProblem('bounced')).toBe(true);
    expect(isEmailDeliveryProblem('delayed')).toBe(true);
    expect(isEmailDeliveryProblem('accepted')).toBe(false);
  });
  it('separates a human draft awaiting approval from a machine draft', () => {
    expect(emailDisplayState(crm({ status: 'draft', provider: null, sent_at: null }))).toBe('awaiting_approval');
    expect(emailDisplayState(crm({ status: 'draft', created_by_kind: 'ai', provider: null, sent_at: null }))).toBe('draft');
  });
  it('gives inbound messages no delivery tick and read only when reported', () => {
    expect(messageDelivery({ direction: 'inbound', status: 'received' })).toBeNull();
    expect(messageDelivery({ direction: 'outbound', status: 'sent' })).toBe('sent');
    expect(messageDelivery({ direction: 'outbound', status: 'read' })).toBe('read');
  });
});

describe('list presentation', () => {
  it('builds initials from names and handles', () => {
    expect(avatarInitials('Diana Prince')).toBe('DP');
    expect(avatarInitials('@raven.ink')).toBe('RI');
    expect(avatarInitials('')).toBe('?');
  });
  it('matches phone numbers across formats and text without accents', () => {
    expect(matchesSearch('07700 900123', ['+44 7700 900123'])).toBe(true);
    expect(matchesSearch('ёлка', ['Елка'])).toBe(true);
    expect(matchesSearch('friday', ['Can we move Friday?'])).toBe(true);
    expect(matchesSearch('monday', ['Can we move Friday?'])).toBe(false);
  });
  it('labels attachments it cannot display', () => {
    expect(attachmentChips({ message_type: 'image', attachments: [{ type: 'image' }, { type: 'image' }] }, 'ru')).toEqual(['Фото ×2']);
    expect(attachmentChips({ message_type: 'audio', attachments: [] }, 'en')).toEqual(['Voice message']);
    expect(attachmentChips({ message_type: 'text', attachments: [] }, 'en')).toEqual([]);
  });
  it('shows clock time today and a weekday within the week', () => {
    const now = new Date('2026-09-03T15:00:00');
    expect(shortActivityTime('2026-09-03T09:05:00', 'en', now)).toBe('09:05');
    expect(shortActivityTime('2026-09-02T09:05:00', 'ru', now)).toBe('Вчера');
  });
});

describe('email timeline', () => {
  it('merges a Gmail-sent CRM letter with its mailbox copy by provider id only', () => {
    const entries = buildEmailTimeline(
      [live({ provider_message_id: 'g-1' }), live({ provider_message_id: 'g-2', direction: 'inbound', from: 'diana@example.com', to: 'studio@example.test', body: 'Thanks', timestamp: '2026-08-31T11:00:00Z' })],
      [crm({ provider: 'google_gmail', provider_message_id: 'g-1' })],
    );
    expect(entries).toHaveLength(2);
    expect(entries[0].crm?.id).toBe('e1');
    expect(entries[0].body).toBe('Here is the link.');
    expect(entries[1].direction).toBe('inbound');
  });
  it('merges a Gmail-sent letter without a mailbox id on one unambiguous match', () => {
    // The operator history routes do not carry provider ids.
    const merged = buildEmailTimeline([live()], [crm({ provider: 'google_gmail', provider_message_id: 'g-1' })]);
    expect(merged).toHaveLength(1);
    expect(merged[0].crm?.id).toBe('e1');
    expect(buildEmailTimeline([live(), live({ timestamp: '2026-08-31T10:02:00Z' })], [crm({ provider: 'google_gmail' })])).toHaveLength(3);
  });
  it('keeps the sent text when the merged mailbox copy came back empty', () => {
    const merged = buildEmailTimeline([live({ body: '' })], [{ ...crm(), body: 'What the CRM sent.' }]);
    expect(merged).toHaveLength(1);
    expect(merged[0].body).toBe('What the CRM sent.');
    expect(buildEmailTimeline([live({ body: '', direction: 'inbound', from: 'diana@example.com', to: 'studio@example.test' })], [])[0].body).toBeNull();
  });
  it('merges a Resend letter only on one unambiguous mailbox match', () => {
    const merged = buildEmailTimeline([live()], [crm()]);
    expect(merged).toHaveLength(1);
    expect(merged[0].crm?.id).toBe('e1');
  });
  it('keeps both entries when the match is ambiguous or outside the window', () => {
    expect(buildEmailTimeline([live(), live({ timestamp: '2026-08-31T10:02:00Z' })], [crm()])).toHaveLength(3);
    expect(buildEmailTimeline([live({ timestamp: '2026-08-31T12:00:00Z' })], [crm()])).toHaveLength(2);
    expect(buildEmailTimeline([live({ to: 'someone@else.com' })], [crm()])).toHaveLength(2);
    // Two CRM letters wanting the same mailbox copy: neither takes it.
    expect(buildEmailTimeline([live()], [crm(), crm({ id: 'e2' })])).toHaveLength(3);
  });
  it('keys a mailbox letter by its content, not its position', () => {
    const letter = live({ direction: 'inbound', from: 'diana@example.com', body: 'Can we do Friday?', timestamp: '2026-08-31T11:00:00Z' });
    const before = buildEmailTimeline([letter], []).find((entry) => entry.body === 'Can we do Friday?')!;
    const after = buildEmailTimeline([live({ body: 'Earlier', timestamp: '2026-08-30T09:00:00Z' }), letter], [])
      .find((entry) => entry.body === 'Can we do Friday?')!;
    expect(after.key).toBe(before.key);
  });
  it('treats reply prefixes as the same subject', () => {
    expect(normalizeSubject('Re: RE: Fwd: Your deposit')).toBe('your deposit');
    expect(normalizeSubject('Ответ: Тема')).toBe('тема');
  });
  it('folds long letters', () => {
    expect(isLongEmail('short')).toBe(false);
    expect(isLongEmail('x'.repeat(800))).toBe(true);
  });
});

describe('list memory', () => {
  it('expires, clears and restores per scope', () => {
    clearInboxCache();
    writeInboxCache('k', { rows: 1 }, 1000);
    expect(readInboxCache('k', 2000)).toEqual({ rows: 1 });
    expect(readInboxCache('k', 1000 + 11 * 60 * 1000)).toBeNull();
    rememberInboxScroll('scope', 420, 3);
    expect(recallInboxScroll('scope')).toEqual({ key: 'scope', y: 420, pages: 3 });
    expect(recallInboxScroll('other')).toBeNull();
    clearInboxCache();
    expect(recallInboxScroll('scope')).toBeNull();
  });
});

describe('stored email threads of one client', () => {
  const item = (overrides: Partial<InboxItem>): InboxItem => ({
    href: '#/inbox/email/x', key: 'email-x', channel: 'email', artist_id: 'a1', client_id: 'c1',
    enquiry_id: 'q1', project_id: null, title: 'Diana', preview: 'Subject', timestamp: '2026-08-31T10:00:00Z',
    reason: 'none', unread: false, latest_from: 'studio', email_state: null, delivery_problem: null,
    last_outbound_at: null, link_state: 'linked', search_text: [], ...overrides,
  } as InboxItem);
  it('keeps a pending draft when a sent thread of the same client merges into it', () => {
    const [merged] = mergeInbox([
      item({ key: 'email-q1', reason: 'draft_awaiting_approval' }),
      item({ key: 'email-q2', enquiry_id: 'q2', last_outbound_at: '2026-08-30T09:00:00Z' }),
    ]);
    expect(merged.reason).toBe('draft_awaiting_approval');
    expect(merged.last_outbound_at).toBe('2026-08-30T09:00:00Z');
  });
  it('still counts a pending draft when the client has also written back', () => {
    const [merged] = mergeInbox([
      item({ key: 'email-q1', reason: 'draft_awaiting_approval' }),
      item({
        key: 'gmail-c1', enquiry_id: null, reason: 'client_replied', latest_from: 'client',
        timestamp: '2026-09-01T10:00:00Z',
      }),
    ]);
    expect(merged.reason).toBe('client_replied');
    expect(hasPendingDraft(merged)).toBe(true);
  });
});

describe('translation pieces', () => {
  it('splits a long letter at paragraph boundaries and refuses one that needs too many requests', () => {
    const paragraph = 'word '.repeat(300).trim();
    const pieces = translationPieces([paragraph, paragraph, paragraph, paragraph].join('\n\n'), 4000);
    expect(pieces).not.toBeNull();
    expect(pieces!.every((piece) => piece.length <= 4000)).toBe(true);
    expect(pieces!.join(' ').split(/\s+/).length).toBe(1200);
    expect(translationPieces('x'.repeat(17000), 4000)).toBeNull();
    expect(translationPieces('short')).toEqual(['short']);
  });
});

describe('message order', () => {
  it('orders by microseconds within one millisecond, then by id', () => {
    const rows = [
      { id: 'a', created_at: '2026-12-03T06:00:00.123999+00:00' },
      { id: 'b', created_at: '2026-12-03T06:00:00.123001+00:00' },
      { id: 'c', created_at: '2026-12-03T06:00:00.123001+00:00' },
      { id: 'd', created_at: '2026-12-03T05:59:59.9+00:00' },
    ];
    expect([...rows].sort(compareMessages).map((row) => row.id)).toEqual(['d', 'b', 'c', 'a']);
  });
});

describe('conversation paging cursor', () => {
  it('moves one microsecond past the boundary so ties are re-read, not skipped', () => {
    expect(nextMicrosecond('2026-12-03T06:00:00.123456+00:00')).toBe('2026-12-03T06:00:00.123457+00:00');
    expect(nextMicrosecond('2026-12-03T06:00:00+00:00')).toBe('2026-12-03T06:00:00.000001+00:00');
    expect(nextMicrosecond('2026-12-03T06:00:00.999999Z')).toBe('2026-12-03T06:00:01.000000Z');
    expect(nextMicrosecond('not a time')).toBeNull();
  });
});
