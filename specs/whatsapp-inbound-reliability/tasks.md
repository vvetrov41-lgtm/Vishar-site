# Tasks

- [x] T01 Verify base, active Worker version, production database absence and legacy/canonical parity; reproduce 13 signed synthetic observations.
- [ ] T02 Obtain provider-side delivery evidence for individual incident; investigate supported recovery without device access or provider mutation.
- [x] T03 Add failing then passing Unicode and ordinary inbound RPC acknowledgement regressions; preserve security and legacy tests.
- [ ] T04 Design private receipt/quarantine and retry contract; prove concurrent claims, dedupe, crash/replay, mixed batches, safe retention and ACL in isolated PostgreSQL.
- [ ] T05 Coordinate ordered migrations and identity/alias mapping, coexistence/history handling, unknown fields and payload sizes.
- [ ] T06 Coordinate Today alert and Inbox/MCP readback with #1554 and #1572; test no false alerts or cross-artist disclosure.
- [ ] T07 Full exact-head CI, independent Antigravity review, integration and release gates. Production unchanged until authorized.

T03 local evidence: baseline 43/43; red regression run 2/46 failures (Unicode drop and ambiguous ACK), then green 46/46 plus unrouted change test; Node v22.23.5, syntax checks passed. Ordinary inbound RPC receipt shape matches installed production definition. This is not full CI, durable capture, or independent review.

T03 follow-up: all seven active hosted checks passed at 22a10df. Independent advisory review identified mixed-batch/media and receipt shape gaps. Added synthetic replay and queue ordering tests, undefined/array receipt cases, 4097-character known-defect observation. Additional red case (1/50 failed): null booking action result returns HTTP 200. Installed SQL contract inspected read-only; valid action outcomes attendance_confirmed/reschedule_requested, explicit provider_event_replayed or action_unavailable. Candidate now rejects ambiguous booking acknowledgements. 50/50 local + route visibility check pass. Batch mock demonstrates Worker sequencing; not independent proof of database idempotency.

T04 partial proof: cached isolated PostgreSQL 17.6, 27/27 (23 sequential, 2 concurrent, 2 synthetic transaction). No real data or production connectivity; container removed. Candidate SQL/harness in spec directory only. Remaining T04 production gates documented in receipt-candidate-design.md; do not mark T04 complete. Full CI on f810a93 was 7/7 before adding this proof.

T04 follow-up: red test demonstrated direct backend finish privilege; fenced wrapper removes it, validates locked route and receipt before synthetic canonical write, and raises on failed finish. PostgreSQL 17.6 41/41 local assertions, including 14 new tests: stale fence, disabled route, provider-ID replay with changed metadata, conflicting identity, injected post-write failure and rollback. This is still a synthetic adapter, not the installed CRM RPC or a migration. Next: test the real installed composition and revocation race, coordinate shared migration ownership, then quota/privacy/retention gates.
