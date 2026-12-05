# Messages: client photos and voice transcripts

## Problem (production data, 30 days to 2026-12-04)

- 2,838 WhatsApp and Instagram messages; about 650 (23%) are media. The CRM
  stores only the attachment type (`attachments = [{"type":"image"}]`,
  `media_state = 'not_ingested'` on every row), so the operator sees a chip
  "Photo" and must open the provider app.
- Photos: WhatsApp 57 inbound and 38 outbound, Instagram 31 inbound and 8
  outbound. Every WhatsApp photo caption is dropped (`body` is kept only for
  text messages), although the caption is the client's own words.
- Voice: WhatsApp inbound notes are already transcribed (29 of 29 jobs done)
  into `body`, but the conversation shows the transcript as if the client
  typed it. Instagram voice notes (5 inbound, 21 outbound) and WhatsApp
  outbound notes (20) are not transcribed.

Vladimir decided on 2026-12-04: photos and voice transcripts; Reels, posts and
story mentions stay chips.

## Behaviour

Photos (images only; no video, sticker, document or Reels):

- A new inbound or outbound WhatsApp or Instagram image is downloaded once by
  the backend and stored in a private bucket `communication-media`, at
  `artists/{artist_id}/messages/{message_id}.{jpg|png|webp}`, at most 8 MB.
- The message moves `media_state` `not_ingested` -> `pending` -> `stored` or
  `unavailable` (expired, too large, wrong type, provider refused).
- The conversation shows a thumbnail for a stored image; tapping opens it full
  screen. Reads use a short-lived signed URL. A pending image shows a quiet
  placeholder; an unavailable one keeps today's chip.
- WhatsApp image captions are saved as the message body.

Voice:

- Instagram inbound and outbound voice notes, and WhatsApp outbound notes, are
  transcribed like WhatsApp inbound notes. Audio is never stored.
- A transcript is labelled "Transcript" / "Расшифровка" under the voice chip,
  so it is never mistaken for typed text, and can be translated like text.

Existing messages are not back-filled: the provider media ids and URLs were
never kept, so nothing can be fetched for them.

## Boundaries

- The bucket is private and never public. Reading an object needs a message
  row that names exactly that path and that the reader may see under the
  existing `can_access_artist(artist_id)` rule. A forged path has no row.
- Only the service backend writes objects and media state, through
  `SECURITY DEFINER` RPCs that check `is_service_backend()`.
- Provider media ids and URLs live only in a private, leased job queue
  (`crm_private`), are wiped when a job ends, and expire after 7 days.
- Instagram downloads accept only `https` URLs on Meta CDN hosts
  (`*.fbcdn.net`, `*.cdninstagram.com`, `lookaside.fbsbx.com`); WhatsApp
  downloads go through the Graph media endpoint with the artist's own binding.
- No message is sent. Webhooks still answer at once; downloads run in the
  existing drain worker.

## Known limits

- Photos sent before the release stay chips.
- Instagram CDN URLs can expire within hours; a delayed job ends `unavailable`.
- Video, stickers and documents stay chips.
