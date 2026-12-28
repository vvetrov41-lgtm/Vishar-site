# Private arrival guides

Clients with a confirmed booking get a personal link to arrival instructions. Bookings
that existed before a managed cutover keep the shared link until a finite date. Everything
is off until the owner completes `release.md`.

This repository is public. It holds the contract and synthetic tests only: no guide, photo,
address, path, token, client or venue identifier.

## Before this change

`booking_card_artist_settings.arrival_guide_url` is one static address per artist, printed by:

| Route | Where |
| --- | --- |
| Booking card, Email | `render_booking_card_email` |
| Booking card, Instagram | `create_booking_card_instagram` |
| Booking card, WhatsApp | approved templates with the address inside |
| 24h, Email | the stored template and `render_approved_lifecycle_email_html` |
| 72h, 24h and in-person consultation, Instagram | `queue_lifecycle_instagram_job` |
| 24h, WhatsApp | approved templates with the address inside |
| In-person consultation, Email | `decorate_consultation_reminder_email`, `consultation_email_location` |

The 72h Email and the 72h WhatsApp template carry no arrival link. One artist's consultations
link to a public map, which is not a private guide. Neither changes.

## Requirements

- **R1 Off by default.** No settings row, no cutover, or a cutover still ahead: every message
  is as before.
- **R2 Cohort by creation.** A booking inserted at or after the cutover is admitted by a
  trigger on that insert. The appointment date never counts and there is no backfill.
- **R3 One decision for all channels** (`private_arrival_cohort`):

  | Bookings in the message | Result |
  | --- | --- |
  | at least one admitted | personal link, or the message is held |
  | all earlier, each with a booking card or reminder snapshot from before the cutover, each ending with its grace before the cutoff | shared link |
  | anything else | held |

- **R4 Separate capability.** 32 random bytes, only the SHA-256 stored. Issued only inside the
  database for 1 to 12 visits of one client and one artist, all current, at least one confirmed
  and not ended. The visits are locked in id order before the check and until the link is stored,
  and the group, block or card is derived again under that lock. At most 12 live links per visit;
  at the bound nothing is issued and links already sent stay open. The confirm, reschedule and
  cancel tokens are not used or changed.
- **R5 Reading only.** GET and HEAD, any number of times, no state change. A link names no
  person, artist, visit or file.
- **R6 Expiry and revocation.** A link ends at the last visit's end plus the grace (default 120
  minutes, at most 360). It also closes on cancellation, a new time, another artist or client, a
  venue change, an archived client, or the switch. Losing any visit it was issued for, including
  by deletion, closes it for the whole group. Switching off is final for links issued until then:
  switching on again does not reopen them. The resolver checks the live rows and the number of
  visits, not only the revocation mark.
- **R7 Content under the same check.** The page and each numbered image are authorised
  separately. Storage keys are built by the server. There is no public fallback, caching,
  indexing, referrer, analytics or logging. Every refusal is the same page.
- **R8 WhatsApp.** An approved template cannot change its link. For the new cohort 24h reminders
  take the existing Email fallback, and booking cards end as `delivery_unavailable`: there is no
  approved second channel for a card. 72h is unchanged. See `whatsapp-proposal.md`.
- **R9 No duplicates.** One message per card or job, as before. A retry reuses the stored message
  and issues nothing.

## Accepted limits

- The shared link cannot tell who opens it. Until the cutoff anyone holding it can read the old
  page. That is the price of not re-sending links to earlier clients, and it is temporary. The
  public page is closed by a separate change to the website.
- A venue change closes links already sent. Clients need a new message, sent by a person.
- The sent message is stored in the CRM as it was sent, with its link, like the action links today.
  Only the capability record is hash-only.
- A link a person types or pastes into a message is not checked.
- Older migrations in this public repository's history already contain shared addresses. Treat
  the old pages as public until they are removed.
