# Next-action authority: audit and specification

Status: proposed, documentation only. Decision: `docs/crm/adr/0008-deterministic-next-action-authority.md`.

Source revision: `f2f12b328dd4c13f2b9c464d9302c103ceb86fbd`. Migrations are cited
by version: `20261116113000:298-324` means that file in `supabase/migrations/`
and those lines. This was a source read. Production data, flags and deployed
versions were not checked.

## Goal

For each active enquiry or project, show one next action, whose turn it is, and
the event that proves it. Add no reminders and no automation.

## Audit

### What decides today

- The server pulse is the primary source. `20260924055000` turns `today_pulse`
  on; `admin/src/pages/DashboardPage.tsx:277-301` uses it when available and
  falls back to `summariseToday` otherwise.
- Order comes from `pulse_rank` (`20261116113000:13-38`), then consequence tier,
  time and key (`:374`).
- Rows for one client are gathered visually by `today-groups.ts:103-136`. That
  groups rows; it does not choose an action.

### Findings

| # | Finding | Anchor |
|---|---|---|
| F1 | Silence is one row per client. Any open follow-up for the client, any proposed appointment, or any project with a paid deposit suppresses it, so one project can mask another. | `20261116113000:298-323` |
| F2 | "Next session missing" is suppressed by an open follow-up on the project **or** on the client, so a follow-up about project A hides project B. | `20261116113000:281-283` |
| F3 | Stage facts read only the most recently updated enquiry and collapse deposits over all projects; one `paid` wins. | `20260924035000:159-165`, `:181-186` |
| F4 | A conversation stores one `enquiry_id`, and auto-link picks the most recently updated enquiry. With several open projects the message's subject is unknown. | `0069:124-125`, `20261004180000:393-404` |
| F5 | `reviewing` means "someone contacted this client". Any outbound moves all of the client's `new` enquiries for that artist. | `20260928160000:61-101` |
| F6 | The enquiry page turns `waiting_for_client` into "chase" and `new`/`reviewing` into "reply" or "check reply", without looking at messages after the first reply. | `admin/src/lib/enquiry-next-action.ts:17-78` |
| F7 | An acknowledgement is one row per `(artist, kind, entity)`, overwritten in place and deleted on clear. `activity_log` keeps the event without the observed time or the entity id. | `20260912084230:7-21`, `20261017090000:581-696`, `:774` |
| F8 | The browser fallback ignores `resurface_at`, uses the browser's timezone, omits several server kinds, and treats any later thread with the client as engagement with the enquiry. | `today-workspace.ts:174-176`, `:491-511`, `:513-525` |
| F9 | Unknown senders are one row with a count. No individual contact or question is visible in Today. | `20261116113000:225-239` |
| F10 | Gmail has one snapshot per client and no message identity, so nothing can be bound to an exact email. | `20261227100000:109-115` |
| F11 | `not_required` has two meanings: no amount is "not requested yet", zero is "waived". `attention_allowed_actions` treats both as waived and never allows `request_deposit` for the first. | `0117:5-11`, `20260924080000:102` |
| F12 | No proposed date can currently carry an authoritative client acceptance, so `confirm_booking` is withheld by design. | `20260924080000:27-32` |
| F13 | No column stores which message an outbound message quotes or answers. Only reactions have an exact target. | `20261227150000:22-31`; no `reply_to` column in the migrations |

| F14 | "ok", "great" or "perfect" within 24 hours of a studio message counts as a closing, even when the studio had just offered a date or price. The newer `is_closing_message` leaves these words out for that reason. | `20261113230000:18-32`, `20261119090000:28-35`, `20261017140000:40-46` |

| F15 | A studio reply is judged by time alone: any sent message, including one typed in the provider app, answers everything dated before it. Nothing records what its author had seen. | `20261017090000:114-128`, `20261227100000:28-50` |
| F16 | A `not_crm` mark hides every later message in that unlinked chat, including a new tattoo question. Marking again keeps the first date. | `20261004180000:123-207`, `20261227100000:24-27` |

F1, F2, F4, F11 and F14 to F16 are the ones that can hide real work.

### What is reused

Existing functions are called, never changed. The resolver may accept less than
they do; the limits are in "Reading a message" and "Closing a turn".

| Need | Existing source |
|---|---|
| Latest inbound of a conversation, its time and unread content | `resolve_conversation_attention`, `20261227100000:17-78`; its `handled` and `classifier` answers are not proof |
| Earlier unanswered message under a short closing | `admitted_reply_since`, `20261227120000:48-100` |
| Same answer in Inbox and Today | dialogue parity, `20261227140000` |
| Studio reaction on an exact message | `studio_reaction_acknowledged_at`, `20261227150000:187-240` |
| Someone wrote after an enquiry | `enquiry_first_artist_reply`, `20261004090000:150-286`; contact, not proof of an answer |
| Message settled by a booking | `inbound_message_handled_by_booking`, `20261204234500:3-70` |
| Accepted date | `attention_confirm_booking_ready`, `20260924080000:37-70` |
| SLA thresholds | `attention_sla`, `20260924030000:256-300` |
| Personal chat | `set_conversation_not_crm`, `20261004180000:123-207` |

Clef (`20261227160000`, `20261227170000`, `20261228120000`) records evidence that
nothing reads. PR #1755 is still an open draft, although its migration files are
on this revision.

## Model

### Unit

| Order | Unit | Key |
|---|---|---|
| 1 | Enquiry, with its project if converted | `(artist_id, enquiry_id)` |
| 2 | Project without an enquiry | `(artist_id, project_id)` |
| 3 | Conversation not assignable to exactly one of the above | `(artist_id, conversation_id)` |
| 4 | Gmail snapshot of a client | `(artist_id, client_id, 'gmail')` |

A project has at most one enquiry and an enquiry at most one project
(`0004:54-55`), so conversion does not change the key, and an override survives it.

A message belongs to an enquiry or project only when:

- the client has exactly one active unit with that artist, or
- an operator bound the conversation to that unit with `bind_unit`. The binding
  ends when another unit becomes active for the same client and artist.

With several active units, the stored `enquiry_id` is only a suggestion.
`auto_linked_at` proves an automatic link, but its absence proves nothing: it is
empty for operator links and for older rows (`20261004180000:364-404`). The
message then stays on its conversation unit, which lists the candidates.

### States

| State | Meaning | Leaves it when |
|---|---|---|
| `artist_turn` | The studio owes an evidenced action | that exact obligation is met |
| `client_turn` | A record or an operator shows that the client owes the next step | new actionable inbound, wait date reached, relevant booking or payment fact |
| `ready:booking` | Current authoritative evidence allows a session to be booked or confirmed | session booked or confirmed, evidence changes |
| `ready:deposit` | Exact scope agreed, deposit neither requested nor waived | deposit requested, paid or waived, evidence changes |
| `snoozed` | The studio postponed its own turn to a date | date reached or superseding event |
| `closed` | Terminal status, or operator closed the conversation | new actionable inbound, which opens a **conversation** unit |
| `needs_review` | The facts do not support any other state | evidence arrives or an operator decides |

`client_turn` and `snoozed` differ: a wait says the client owes the next step, a
snooze says the studio does but not yet.

### Basis

Every obligation returns:

- `artist_id`, unit key, `client_id` if known;
- `state`, `rule_code`, `action`, `rank`, `due_at`;
- `basis_kind` (`message`, `reaction`, `session`, `project`, `payment`, `status`,
  `follow_up`, `override`), `basis_id`, `basis_at`, `basis_version` where the
  record has one, and `integration_key` for messages;
- `evidence` (`provider`, `crm_record`, `operator`, `none`);
- `rule_set_version`, `computed_at`, and `valid_until`: the next moment when the
  answer can change without new data;
- `decision_version`: a hash of the sorted obligations and rule set version,
  excluding `computed_at`.

Message text, contact details and amounts are not returned.

## Decision table

Rules run in three steps:

1. Every matching rule adds an obligation.
2. An active override replaces only the obligation it was made against. Snoozing
   a deposit does not snooze a new question.
3. The lowest rank is primary; ties follow the order in "Display".

Rules that match a Today kind keep its `pulse_rank`, and new codes take the gaps.
One rank changes on purpose: an unknown contact is a reply (20 or 22), not the
grouped row at 65.

A rule states what a record proves. Where proof is missing, a separate
`needs_review` rule says what is unproven.

| Rank | Rule | Condition | State | Displayed action | Closed by |
|---|---|---|---|---|---|
| 10 | `reschedule_requested` | client asked to move a future session | `artist_turn` | Offer a new time | session moved, cancelled or response changed |
| 20 | `reply_required` | an actionable inbound with no later human reply: a first contact, or a text with a question mark | `artist_turn` | Reply | see "Closing a turn" |
| 22 | `message_unclear` | any other open inbound; one received after the latest reply was sent; or an ambiguous unit | `needs_review` | Check message | see "Closing a turn", or bind |
| 23 | `personal_new_signal` | non-routine message received after a `not_crm` mark | `needs_review` | Possible new request | operator decision on that message |
| 30 / 35 | `email_failed` / `email_draft` | failed send / draft awaiting approval | `artist_turn` | Resend / approve | sent, discarded |
| 40 | `visit_outcome` | past visit without an outcome | `artist_turn` | Record outcome | outcome recorded or deferred |
| 45 | `payment_unconfirmed` | bank match awaiting agreement | `artist_turn` | Check payment | match confirmed or rejected |
| 48 | `booking_accepted` | client accepted this exact proposed version | `ready:booking` | Confirm booking | session confirmed or version changed |
| 50 | `date_unconfirmed` | future session `draft` or `proposed`, no acceptance | `client_turn` if a send record names this session version, else `artist_turn` | Await answer / send date | acceptance, move, cancellation |
| 55 | `deposit_due_soon` | deposit unpaid, session within 8 days | `artist_turn` | Check deposit | paid, waived, session moved |
| 56 | `deposit_reversed` | refunded or forfeited, project still active | `needs_review` | Check project | project closed, or new deposit decision |
| 57 | `deposit_paid_unbooked` | succeeded deposit receipt for **this** project, no live tattoo session | `ready:booking` | Book session | session booked, receipt reversed |
| 58 | `deposit_not_requested` | current agreement, `not_required` with no amount | `ready:deposit` | Request or waive deposit | requested, paid or waived |
| 59 | `deposit_waived_unbooked` | current agreement, amount is zero, no live session | `ready:booking` | Book session | session booked |
| 60 | `first_reply` | complete `new` enquiry, no human reply after it | `artist_turn` | Reply to enquiry | see "Closing a turn" |
| 61 | `agreement_unproven` | active project or `accepted` enquiry, no live session, no current agreement; or `paid` without a receipt | `needs_review` | Confirm what is agreed | agreement recorded, session booked, receipt linked |
| 62 | `facts_conflict` | contradictory records for this unit, except the paid-but-unbooked case, which is rule 57 | `needs_review` | Check record | facts agree |
| 65 | `answer_unproven` | a human reply was sent after the inbound, but nothing proves it answered that message | `needs_review` | Confirm it was answered | attestation or exact evidence |
| 68 | `next_session_missing` | confirmed outcome says another session or touch-up is needed, nothing booked on this project | `ready:booking` | Book next session | booked, on hold, or follow-up **on this project** |
| 69 | `rebooking_unclear` | last visit missed, cancelled or without a known result, nothing booked | `needs_review` | Decide on rebooking | booked, on hold, closed, or outcome recorded |
| 70 | `follow_up_due` | follow-up on this unit is due | `artist_turn` | Do follow-up | completed, cancelled, moved |
| 72 | `studio_owes` | operator recorded that the studio owes the next step | `artist_turn` | Do promised step | operator marks it done, or a new turn decision |
| 75 | `wait_elapsed` | explicit wait date reached | `artist_turn` | Decide: follow up, wait or close | one operator decision |
| 78 | `follow_up_planned` | open follow-up on this unit, not due yet | `artist_turn` | Follow-up on its date | due, completed, cancelled |
| 80 | `deposit_requested` | live request, unpaid, no session within 8 days | `client_turn` | Await deposit | paid, cancelled, waived |
| 81 | `awaiting_intake` | intake form not complete | `client_turn` | Await form | intake completed |
| 82 | `awaiting_client` | operator recorded that the client owes the next step: at send, by `set_turn`, or by moving the enquiry to `waiting_for_client`, with no newer message | `client_turn` | Await client | new inbound or explicit decision |
| 83 | `next_step_unknown` | no other rule gives this unit a next step, the last message is the studio's, and nobody recorded whose turn it is | `needs_review` | Who is next? | turn recorded, new inbound |
| 85 | `visit_booked` | future session confirmed, nothing else owed | `client_turn` | Await visit | visit ends, or moved or cancelled |
| 88 | `on_hold` | project on hold | `snoozed`, no date | None until resumed | project resumed |
| 90 | `snoozed` / `waiting` | active override | `snoozed` / `client_turn` | Until date | date, supersession, revoke |
| 98 | `closed` | declined, closed, completed or cancelled, no open obligation | `closed` | None | see states |
| 99 | `no_rule` | active unit and nothing above matched | `needs_review` | Check record | any rule matches |

`no_rule` guarantees that an active unit always has an answer and that a missing
rule is visible in shadow counts.

Integration failures (rank 95 today) belong to no client. They stay a separate
system row.

### Reading a message

Each open inbound is judged on its own, not only the latest one. Fixed rules:

- a question mark in a text makes it `reply_required`;
- a recognised thanks or goodbye (`is_closing_message`) needs no reply. It closes
  only itself;
- a bare agreement word ("ok", "perfect") is `message_unclear` when the studio's
  previous message had a question mark or the unit has a proposed session.
  Otherwise the existing short-acknowledgement rule applies;
- anything else, including attachments, is `message_unclear`;
- a stored classifier verdict is not an input in either direction.

### Agreement

A project, an `accepted` status or a chat message does not prove that work is
agreed. `ready:deposit` and `deposit_waived_unbooked` need one of these, for this
exact project:

- the client accepted the current version of a proposed session
  (`attention_confirm_booking_ready` checks this and its deposit);
- an owner recorded `confirm_agreement` against the current scope and price.

The record is current while the scope, price, deposit and session version it
names are unchanged. After a change the unit is `agreement_unproven` again.
"Not requested yet" (no amount) and "waived" (zero) stay different facts, and
neither one is evidence of agreement.

A succeeded deposit receipt is its own evidence for booking. The `paid` flag
without a receipt is not.

### Client silence

Silence is an age on `awaiting_client`, not an action. The existing thresholds
(due 7 days, cold 21 days) set `silence_stage`. Passing one does not create a new
obligation, notification or state change. An operator may follow up, set a wait
or close. `next_step_unknown` shows its age too, but never says the client is
silent.

### Closing a turn

An inbound message closes only on evidence about that message:

| Event | Effect |
|---|---|
| Studio reaction on the exact message, same account, not removed | closes it if it is a recognised closing message or an operator marked it. Never closes a question |
| CRM reply that recorded the messages its author had on screen | closes those messages in that conversation, once provider-accepted |
| `attest_answered` by an operator | closes the listed messages |
| Existing Today acknowledgement by an operator | closes messages of that conversation dated and received up to its `observed_at` |
| Message settled by an exact booking button | closes it |
| Provider-app reply, or a CRM reply without that record | closes nothing. Earlier messages become `answer_unproven` |
| Message received by the CRM after the latest reply was sent, whatever its provider time | stays `reply_required` or `message_unclear` |
| Reply in another channel, or in a chat not bound to one unit | closes nothing. The original becomes `answer_unproven` |
| Client reaction on a studio message | signal only; not consent to a date or price |
| Removed, unbound or other-account reaction; automatic, failed or queued send; model verdict | nothing |

A reply to an enquiry form follows the same rows: `answer_unproven` replaces
`first_reply` until an operator attests it or the CRM reply recorded that enquiry
as seen.

Gmail keeps only the latest message of a client. When that is outbound, the
snapshot cannot show whether an earlier question was answered, so the result is
`answer_unproven` with an unknown message count.

`answer_unproven` is one obligation per conversation or enquiry, with the number
of messages and the oldest date. It is not overdue and not urgent. One
attestation can close all listed messages, and the same action can record whose
turn is next. Old conversations are not backfilled or cut off by date: they are
counted and stay reachable.

### Promises: "I will contact you", "I will send a sketch"

Text is not parsed for promises, whoever wrote it.

- **Client wrote it:** `message_unclear`, offering "wait until" with a date. After
  the operator confirms, the unit is `client_turn` until that date or the next
  actionable inbound.
- **Studio wrote it:** the studio owes the next step only if the operator records
  it, by choosing "we owe the next step" at send, by `set_turn`, or by a follow-up.
  That gives `studio_owes`, `follow_up_planned` or `follow_up_due`. Without a
  record the unit is `next_step_unknown`, never `awaiting_client`.

### Supersession

A wait, snooze or turn decision ends when, after its basis, there is:

1. an actionable inbound on the unit that is not a recognised short
   acknowledgement or closing message under "Reading a message". Any question
   mark always supersedes;
2. a session, deposit or payment change on the same unit;
3. a status change of the enquiry or project;
4. its own date, or a revoke.

Reactions, edits, title changes, other units and model output do not end it. An
inbound that cannot be read (attachment, voice, unsupported) supersedes to
`needs_review`.

### Enquiry or casual chat

- An unlinked first contact, including a bare greeting, is `reply_required` as
  now (`first_contact`). It is a conversation unit and never a new enquiry.
- A known client's "hi" in a conversation the studio has already answered is
  `message_unclear`; it does not create or reopen an enquiry.
- Only an operator marks a conversation personal, using the existing reversible
  `not_crm` control. It works only while the conversation is unlinked.
- The mark covers messages received up to that moment, and later routine ones: a
  recognised closing message, short acknowledgement or reaction. Any other later
  message, including an unreadable one, gives `personal_new_signal`, shown as
  "Possible new request".
- That is one row per conversation. The mark itself stays. The operator either
  attests the listed messages as personal, or clears the mark. Nothing creates a
  lead, links a client or reopens existing work.
- Clef's `enquiry_state` is compared in shadow and never decides.

## Display

- One row per `(artist_id, client_id)`, showing the primary obligation of its
  top-ranked unit, plus `+N` for every other obligation. Expanding lists all of
  them by unit, including `client_turn` and `snoozed`.
- `answer_unproven` and `next_step_unknown` go to a "To confirm" group
  with a count when primary, and to `+N` otherwise. They are never urgent and
  never left out.
- Sort: rank, consequence tier, `due_at` (nulls last), `basis_at`, unit key. The
  last field is unique, so ties cannot reorder between reads.
- An unknown contact is its own row, keyed by conversation. Two unknown contacts
  are never merged, even with the same display name.
- A client with only `client_turn` or `snoozed` units appears in the folded
  waiting block, not in the urgent list.
- In an all-artists view the same person appears once per artist. Rows, counts
  and overrides never cross artists.
- If the caller lacks finance access, finance obligations are omitted and the
  response sets `restricted: true`, without a count or amount.

## Time and staleness

- Ages and SLA use elapsed UTC time.
- Wait and snooze dates mean the start of that day in `artists.timezone`
  (`0015:26`), stored as an instant together with the timezone used. The browser
  timezone is never used.
- Order by provider time, then id. If provider time is missing or later than
  receipt by more than a small tolerance, the result is `needs_review`.
- Receipt time is kept beside provider time. A message received after a reply was
  sent is open, even if its provider time is older.
- A stale or failed source sets `source_state` on the row. Silence is not
  calculated from a stale source: the unit is `needs_review` with
  `source_stale`.

## Overrides

| Kind | Effect | Required |
|---|---|---|
| `wait_until` | `client_turn` until the date | reason, date up to 366 days |
| `no_contact` | `client_turn`, no date, silence age hidden | reason |
| `snooze` | `snoozed` until the date | reason, date |
| `attest_answered` | closes the listed messages as answered, needing no reply, or personal | message ids, reason |
| `set_turn` | records who owes the next step: studio, client or nobody | exact last message, reason |
| `confirm_agreement` | records that scope and price are agreed for one project | owner; current scope and price version |
| `bind_unit` | assigns a conversation to one unit | target unit |
| `revoke` | ends a previous override | its sequence number |

An override never changes an enquiry status, project, session, payment or
message. Closing or reopening work uses the existing transitions, including
owner-only reopen (`0001:140-200`). `no_contact` does not block sending; it is
not a consent or opt-out record.

Each row stores artist, unit, kind, reason code, optional short note, basis
(kind, id, time, hash), effective date and timezone, author, creation time,
sequence number and request key. Rows are never updated or deleted by the
application. Lawful client deletion must still remove them.

`set_turn: nobody` closes the current exchange only. The unit's booking, deposit
and other obligations remain.

**Races and retries**

- The writer sends the `decision_version` it saw. Under a lock on the unit, the
  server recomputes it; a mismatch writes nothing and returns the current answer.
- `(artist, unit, sequence)` is unique, so two operators cannot both win.
- `(author, request key)` is unique. The same key and payload returns the first
  result; the same key with another payload is refused.
- If a message arrives between display and save, the version differs and the
  save is refused. If it arrives just after, supersession ends the override at
  the next read.
- Resolution is a pure read. Repeating it writes nothing and sends nothing.

## Acceptance matrix

Fixtures are synthetic. "Row" means the client's displayed row.

| # | Given | Expected |
|---|---|---|
| A1 | Unknown sender writes "Hi" | conversation unit, `artist_turn / reply_required`; own row; no enquiry created |
| A2 | Two unknown senders with the same display name | two rows |
| A3 | Known client, one active project, writes "hi" after a closed exchange | `needs_review / message_unclear` on that project |
| A4 | `not_crm` chat, then "how much is a sleeve?" | `personal_new_signal`, "Possible new request"; mark kept; no lead, link or reopening |
| A5 | `not_crm` chat, then "thanks" or a reaction | stays personal, no row |
| A6 | `not_crm` chat, then ambiguous text or a voice note | `personal_new_signal` |
| A7 | A6 attested as personal, then another question | row closes, then a new one for the new message |
| B1 | Client writes "thanks", studio reacts to that exact message | that turn closed; next obligation becomes primary |
| B2 | Client asks a question with "?", studio reacts with a thumbs-up | still `reply_required` |
| B3 | Two unanswered questions, reaction on the second | the first remains open |
| B4 | Reaction removed, unbound, or from another account | nothing closed |
| B5 | Client reacts to the studio's price message | turn unchanged; not an acceptance |
| B6 | Thumbs-up sent as text | `needs_review`, not a reaction |
| C1 | New question with "?" received after the latest reply | `artist_turn`, basis is the new message |
| C2 | New question during `wait_until` | wait superseded; `artist_turn`; history kept |
| C3 | "thanks" during `wait_until` | wait continues |
| C4 | Voice note or image during `wait_until` | `needs_review` |
| C5 | Question, then "thanks" in a second message | the earlier question remains open |
| C6 | Message arrives while a CRM reply is being sent | only messages recorded as seen close; the newer one stays open |
| C7 | Message with an older provider time received after a reply | stays open as `reply_required` or `message_unclear` |
| C8 | Studio asks "is the 10th fine?", client answers "perfect" | `needs_review`; not closed, not an accepted booking |
| C9 | Deposit check snoozed, then a new question | reply is primary; the deposit stays snoozed |
| C10 | Question, then a later provider-app reply | `answer_unproven`; not closed, not overdue |
| C11 | C10 attested by the operator with "client next" | question closed; `awaiting_client` |
| C12 | Two questions, later provider-app reply, operator attests one | the other stays `answer_unproven` |
| C13 | CRM reply without a record of seen messages | same as C10 |
| C14 | Old chat, reply evidence never recorded | counted in "To confirm", oldest date shown |
| C15 | Question in one channel, reply in another | question is `answer_unproven` |
| C16 | Message arrives while the operator is attesting | attestation refused or does not cover it; message stays open |
| C17 | Gmail snapshot whose latest message is outbound | `answer_unproven`, count unknown |
| D1 | Deposit requested, no session soon | `client_turn / deposit_requested` |
| D2 | Client writes "I paid", no payment record | `reply_required` or `needs_review`; deposit unchanged |
| D3 | Bank match awaiting agreement | `artist_turn / payment_unconfirmed`; not "paid" |
| D4 | Succeeded deposit receipt, nothing booked | `ready:booking / deposit_paid_unbooked` |
| D5 | `not_required`, no amount, current owner agreement | `ready:deposit` |
| D6 | `not_required`, amount zero, current owner agreement | `ready:booking`; never asks for a deposit |
| D7 | Deposit refunded or forfeited | `needs_review` unless the project is closed |
| D8 | Caller without finance access and D3 | no finance row, `restricted: true` |
| D9 | Future session confirmed, deposit paid, no open message | `client_turn / visit_booked` |
| D10 | Project exists, or enquiry `accepted`, no agreement record | `agreement_unproven`, for both no amount and zero |
| D11 | Agreement recorded, then price or scope changes | `agreement_unproven` until confirmed again |
| D12 | `paid` flag, no receipt | `agreement_unproven`, not ready |
| D13 | Agreement on project A, project B has none | only A is ready |
| D14 | Client writes "yes, let's do it" | message rules apply; no agreement |
| E1 | Client writes "I will contact you" | `needs_review`, wait offered; no automatic wait |
| E2 | Operator accepts E1 with a date | `client_turn` until that date |
| E3 | Studio writes "I will send a sketch", nothing recorded | `next_step_unknown`; not `awaiting_client`, no claim of a promise |
| E4 | Client asks not to be contacted, operator sets `no_contact` | `client_turn`, no date, no silence age; next inbound reopens |
| E5 | E3 with "we owe the next step" chosen at send | `artist_turn / studio_owes` |
| E6 | E3 with a follow-up on a date | `follow_up_planned`, then `follow_up_due` |
| F1 | Client owes the next step by record, no answer for 7, then 21 days | same row and basis, age changes; no new item or notification |
| F2 | Wait date reached | one `wait_elapsed`; it stays one row until decided |
| F3 | Gmail snapshot stale | `needs_review / source_stale`, not silence |
| G1 | Project A has a deposit receipt, project B an open question | two units; row shows the reply, `+1` lists A |
| G2 | Follow-up on A, B has an outcome needing another session | B still has `next_session_missing` |
| G3 | Client-level follow-up, two projects | its own obligation; masks neither |
| G4 | Two active projects, message in an auto-linked chat | conversation unit, `needs_review`, both candidates listed |
| G5 | Enquiry converted to a project | same unit key; override and history kept |
| G6 | Message after the enquiry was closed | conversation unit; enquiry stays closed |
| H1 | Same person with artists X and Y | independent rows and overrides |
| H2 | User with access to X only requests Y | same refusal as an unknown artist |
| H3 | Artists in different timezones, same snooze date | each resurfaces at its own local midnight, including DST days |
| I1 | Two operators override the same version | one succeeds, the other gets the current answer |
| I2 | Same request sent twice | one row, same result |
| I3 | Same request key, different payload | refused |
| I4 | Override, then revoke | computed answer returns; both rows remain |
| I5 | Unrelated title edit after an override | override still active |
| J1 | Clef disagrees with the resolver | answer unchanged; difference counted |
| J2 | Clef off or empty | identical answer |
| J3 | Two reads, no data change, before `valid_until` | identical `decision_version` and order |
| J4 | Active unit no rule covers | `needs_review / no_rule` |
| J5 | All flags off | Today, Telegram, Inbox and reminders identical to now |

## Out of scope

Reminders, sending, notifications, automatic status changes, automatic enquiry
creation, hiding rows, provider calls, backfilling old verdicts, and fixing
F1-F16 in current code.
