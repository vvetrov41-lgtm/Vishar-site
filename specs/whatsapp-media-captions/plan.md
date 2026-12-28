# Implementation plan

1. Reproduce the dropped captions against the exact integration branch. The canonical inbound and echo RPCs reject non-text `body`; the existing media queue only handles image/audio.
2. Preserve the canonical message insertion and its provider-id idempotency. On signed inbound video/document events, extract the bounded caption and call a separate service-only caption RPC after the committed receipt.
3. For Business-app outbound echoes, attempt caption persistence only on video/document; unknown-contact echoes remain ignored. Image and audio queue flows remain unchanged. The video/document binary is not downloaded.
4. The SQL candidate updates `body` on a locked, already-recorded WhatsApp row, requiring the exact artist, active integration, provider id, message type, direction and origin. Same caption is idempotent; conflicting content is rejected.
5. Add synthetic tests for inbound video/document, missing caption, ambiguous receipt, same-id retry, oversize, outbound echoes, unknown contacts, privilege grants and cross-artist isolation.
6. Exact-head CI and independent review are required before promotion. First promote and verify the SQL candidate as a canonical migration through the protected DB/manifest/release process, then deploy the matching Worker using existing gates.

## Release note

This PR contains **no executable canonical migration**. Its Worker code must not deploy until the candidate RPC has been installed and verified under the protected release process. No production data writes or client messages are part of this task. Historical captions require separate provider evidence to recover. Operator parity: no new user-facing CRM action, so no GPT Action addition.
