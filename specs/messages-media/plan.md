# Plan

Three PRs, released in order (database, then Worker, then CRM).

## PR A: database

Migration `communication_media`:

- `communication_messages.media_path text` (nullable), with a check that a
  path is `artists/<artist_id>/messages/<id>.<jpg|png|webp>` of its own row and
  is set only with `media_state = 'stored'`.
- Private bucket `communication-media` (8 MB, jpeg/png/webp). `storage.objects`
  SELECT policy: a message row with `media_path = name` that the caller can see
  (`is_service_backend() or can_access_artist(artist_id)`). No browser insert,
  update or delete.
- `crm_private.communication_media_jobs`: one job per message and kind
  (`image` store, `audio` transcribe); source is either a WhatsApp media id
  (digits) or an Instagram CDN URL (https, Meta host); same lease, attempts,
  7-day expiry and wipe-on-finish shape as `whatsapp_audio_transcription_jobs`.
- Service RPCs (service_role only, `is_service_backend()` inside):
  `service_queue_communication_media(artist, channel, provider_message_id,
  kind, media_id, media_url, caption)` sets `media_state = 'pending'` for images;
  `service_claim_communication_media(worker, limit, lease)`;
  `service_complete_communication_media(job, worker, media_path, mime,
  transcript, error_code)` sets `stored` + path, writes a transcript into an
  empty body, or records the error (`unavailable` after the last attempt).
- Captions: the intake RPCs refuse a body on non-text messages, so the queue
  RPC takes `p_caption` for images and writes it into an empty body.
- pgTAP: grants, policy positive/denial (other artist, forged path, anon),
  queue validation (host allow-list, kinds per channel), lease ownership,
  expiry wipe, state transitions.

## PR B: Worker

- `whatsapp-webhook.js`: images (inbound and echoes) queue `image` with the
  media id; captions go to `p_body`; outbound echo audio queues `audio`.
- `instagram-webhook.js`: image and audio attachments (inbound and echoes)
  queue with `payload.url`.
- `lib/communication-media.js` in the drain worker: claim, download (Graph for
  WhatsApp, host-checked fetch for Instagram, size and MIME checks), upload to
  Storage with the service key, or transcribe audio with the existing Whisper
  model; complete. Supabase allow-list gains the three RPCs.
- Worker tests with fixture payloads; no network.

## PR C: CRM

- `ConversationMessage` gains `media_path`, `media_state`.
- Bubble: stored image -> thumbnail from a cached 5-minute signed URL, tap for
  a full-screen viewer; pending -> placeholder; voice transcript label.
- vitest + the layout check gains an image bubble.

## Release

PR A through the database release, PR B through the drain worker release,
PR C through the CRM and app releases. Verify on the first new photo and voice
note in production (read-only SQL on states and job outcomes).
