# Messages: a mobile messenger instead of an admin queue

## Problem (audit, 2026-12-03)

The artists answer clients on an iPhone. "Messages" behaved like an admin
queue, not a messenger:

- A conversation loaded its **oldest** 100 messages (`listMessages` ordered
  ascending, limit 100). Production threads reach about 2,000 messages, so the
  newest messages, the ones being answered, were often not on screen at all.
- The list loaded conversations, email, Gmail snapshots and client names
  one after another, had no search, no paging beyond the first page, and lost
  filters and scroll position on every return from a conversation.
- No delivery state was visible in the list; an email bounce, complaint or
  block was visible only inside the email screen.
- Email was split into "Live Gmail", "CRM history" and an approval card; a
  CRM-sent letter appeared twice (outbox row and mailbox copy).
- Unknown senders had no place at all: the list excluded them and nothing
  offered the decision (link, create client or enquiry, personal, handled
  outside the CRM) without opening a URL by hand.
- No translation in Messages; the reply draft could not be put into English.

## Behaviour

List (`/inbox`):

- Search by name, phone (any format, last ten digits), email, handle, subject
  and loaded preview text; the client directory is searched as well from two
  characters, and matching clients without a loaded conversation are offered.
- Views: All, Needs reply, Unread, New senders, Drafts, with counts. Channel
  segment: All channels, WhatsApp, Instagram, Email. View, channel and search
  live in the URL.
- Compact rows: avatar initials, name, channel icon, newest message with
  "You:" for the studio, time, unread dot or waiting ring, the provider tick
  for the newest outbound message, and email flags (draft to approve, send
  failed, delivery problem).
- Paging 50 at a time with a sentinel and a button; a return restores the
  pages, scroll position and filters from memory (per user, artist and
  channel; ten minutes; cleared on sign-out).
- Loads run in parallel; a quiet refresh every 30 s and on tab focus. Gmail is
  never scanned on open: the list reads the stored metadata snapshot.

Conversation (`/inbox/:id`):

- Bubbles: client left, studio right, date separators, time, ticks that show
  only what the provider reported (queued, sent, delivered, read, failed).
- Opens on the first unread message, otherwise on the newest. Earlier pages
  load on request with the viewport kept on the same message. New messages
  and ticks arrive through a 12 s refresh of the newest page; a button jumps
  to the newest message when the operator has scrolled up.
- Reactions, edits and deletions are small notes, not bubbles. Media the CRM
  does not store is a labelled chip ("Photo", "Voice message").
- Header: back, avatar, name, channel, client card, menu (client, enquiry,
  archive). The app bar steps aside on phones; the composer sticks above the
  tab bar and the tab bar steps aside while typing.
- Composer: Suggest reply (existing draft route), To English (new), the
  existing two-step check-then-send; nothing is sent automatically.
- Translate under any client message into Russian; the original stays.
- New senders keep the existing decision panel (link, create client, create
  enquiry) and the existing personal / handled-outside-CRM controls.

Email (`/inbox/email/:key`):

- One chronological timeline of mailbox messages and CRM letters.
- Dedupe: exact for Gmail sends (provider message id); for Resend sends only
  one unambiguous mailbox match (recipient, subject without reply prefixes,
  ±15 minutes) that no other CRM row also matches. Otherwise both stay.
- States: Draft, Awaiting approval, Queued, Accepted by Resend / Sent via
  Gmail, Delivered, Delivery delayed, Delivery failed, Rejected by server,
  Spam complaint, Delivery blocked. "Sent" is never shown as delivered; read
  is never shown.
- Long letters fold. The approval card (review, confirm, approve) and dismiss
  are unchanged. A composer creates a human draft through `create_email_draft`
  only for a thread linked to an enquiry or project, then the existing
  approval sends it.

## Boundaries (unchanged)

RLS and artist isolation, the outbox and its WhatsApp / Instagram window
rules, email draft approval, the signed Resend webhook, automations and
client / enquiry / project sync. No migration. No message is sent by any new
code path.

## Known limits

- No realtime subscription: polling (12 s conversation, 30 s list).
- Media bodies are not ingested, so photos show as chips.
- Resend mailbox copies have no browser-visible link; ambiguous matches stay
  as two entries.
- A list tick reflects the newest outbound message read in one bounded query;
  a conversation outside it shows no tick, never an invented one.
- The CRM has one (dark) theme; colours come only from CSS variables.
