# WhatsApp media caption retention

## Problem

Meta WhatsApp video and document messages can include a `caption` in their signed webhook payload. The existing Worker records those messages with a null `body`, and only image captions reach the current media queue. An observed inbound video had a null stored body even though the sender entered a video description in WhatsApp. The historical caption itself was not available in the CRM record.

The canonical inbound and outbound-echo SQL ingestion functions deliberately reject non-text bodies; sending `p_body` directly is unsafe without a database change.

## Required behavior

1. Preserve nonempty WhatsApp `video.caption` and `document.caption` in the corresponding message's `body`, for both signed inbound messages and Business-app outbound echoes that CRM records.
2. Preserve the existing photo caption queue, audio transcription, unknown-contact echo handling, signature checks, artist isolation, idempotent provider-message identity, and WhatsApp send window behavior.
3. Record the video/document caption independently of media download; this change does not ingest video or document binaries.
4. Do not acknowledge an inbound caption when its database persistence fails or the receipt is ambiguous. A retry must not create a second message or overwrite a different caption.
5. Allow an intentionally ignored unknown-contact outbound echo to remain ignored, with no new conversation or leaked content.
6. Refuse oversized captions rather than truncate or report a successful delivery.
7. Keep provider content out of GitHub, application logs, and tests. Use synthetic fixtures only.

## Scope and exclusions

Worker webhook processing, a narrowly scoped backend-only SQL candidate, synthetic Worker and database regressions. No outbound messages, client data updates, CRM UI, new credentials, provider account changes, video download, database migration installation, or production deployment in this PR.

## Release boundary

The database RPC must first be independently validated and promoted through the protected migration/manifest/release workflow; only then may the matching Worker be considered for deployment. A draft PR is not release authorization. Prior historical events cannot be recovered from these changes without a separate provider-backed reconciliation.
