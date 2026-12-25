# Reply actionability (#1639)

## Goal
Only interrupt the artist for actual response debt. Closing courtesies, confirmations, and answers to studio check-ins must not automatically become new requests. Genuine new enquiries and new substantive questions remain visible and actionable.

## Observed defects (2026-12-14)
Production read-only inspection: `conversation_awaiting_reply_since` ignored a matching no_reply_needed classifier mark; two other closure examples were marked reply_required. `unanswered_waiting_since` handles Gmail via inbound metadata, not semantic actionability. `unanswered_reminder_is_current` already re-evaluates that same predicate at claim time, so the defect is the predicate, not absence of rechecking. `service_record_client_reply_state` validates the job watermark but persists only artist, client and inbound timestamp; `attention_comm_facts` accepts marks at or after the inbound time and has no deterministic equal-time source tie-break. A timestamp alone cannot safely identify a thread or message. No private customer data in fixtures.

## Requirements
- R1: Bind a decision to artist, provider/account scope, conversation/thread, stable inbound identity and context revision. Never use ambiguous timestamp-only matches as closure evidence.
- R2: Represent reply_required, no_reply_needed, and needs_review separately; keep reason and decision provenance. Human explicit acknowledgement or later successful human reply resolves only the intended scope and revision.
- R3: Verified first contact, new question, appointment change/cancellation, unresolved request and unseen attachments remain actionable even if a classifier incorrectly proposes closure. Strong closure evidence must establish that no request remains, not simply detect a polite phrase. Contradictory or incomplete evidence becomes needs_review, not definitive closure. Do not send a definitive overdue alert on needs_review; keep a visible review queue and monitor its age and volume.
- R4: Today and reminder generation/claim consume the same canonical decision; plugin projection uses that decision without stale cached authority. Preserve existing 6h/24h SLA, quiet hours, dedupe, scoped operator acknowledgements, unrelated notifications.
- R5: Gmail requires actual thread/message identity and current provider context. Do not treat a subject line or a client-wide latest timestamp as semantic evidence. Instagram first contacts remain covered even when not yet linked.
- R6: Re-evaluate on new message, edit/revoke, scope change, context change and claim. A newer genuine request reopens without carrying the old closure mark. Preserve unresolved debt across later unrelated acknowledgements and concurrent channels.
- R7: No new paid provider, real-client sends during tests, broad alert disablement, production mutations during development, or historical delivered notification deletion.

## Acceptance
Native SQL synthetic red-before/green-after, first contact, real question appended to thanks, cash confirmation, wellbeing response days later, cancellation, cross-channel and equal-time collisions, stale decision, changed message, earlier open request, unknown attachments, verified human reply, generate/claim race, repeated sweep, artist isolation, and Gmail scope/freshness. Validate classifier quality separately from decision plumbing. Exact-head CI, independent review, protected release and read-only production acceptance required. Unknown handling is a product decision derived from the owner's request: preserve visibility without asserting a reply is overdue until evidence supports that assertion.
