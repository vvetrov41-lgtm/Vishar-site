# Implementation plan

## Scope and sequence
1. Native PostgreSQL isolated decision contract, using synthetic event and revision keys; no CRM schema writes. Compare known false-positive legacy behavior with candidate decisions and assert preservation of genuine requests.
2. Inspect current migration chain and callers on fresh integration head. Resolve per-message identity (including unlinked Instagram and Gmail thread/provider binding), completeness, open request and closure evidence. Record provenance; do not treat the model's client-wide timestamp as an event ID.
3. Replace client-wide mark producer and consumer with versioned, artist-scoped evidence. Keep old rows readable but never promote ambiguous legacy closure marks into valid evidence. Backfill only where independently verifiable. Review grants, RLS, job watermark and stale/late-arrival rules. Coordinate migration slot and manifest.
4. Wire shared decision to Today, notification generation and claim, and plugin projection. Existing claim already invokes unanswered_waiting_since; preserve that check and dedupe. Gmail recovery #1582 and intake #1554/#1574 owners must reconcile; #1542 SLA and #1590 check-in logic are separate but verify compatibility.
5. Native installed-schema red-before/green-after tests, parallel sweeps and late inbound/reply races, held-out classification evaluation, independent review on exact composition. Protected migration/Worker/Admin order only after release gate. Production read-only acceptance and rollback readiness.

## Failure policy
Unknown semantic state remains visible for review but does not assert a client is waiting. Actual verified new first contact or explicit request remains reply_required; unread attachment remains review-visible. Scope or revision mismatch cannot suppress another message. Track unresolved review backlog, no silent loss or blanket disablement. The isolated probe does not prove source signal extraction or live integration.
