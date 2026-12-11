# Tasks

- [x] T01 Verify base, active Worker version, production database absence and legacy/canonical parity; reproduce 13 signed synthetic observations.
- [ ] T02 Obtain provider-side delivery evidence for individual incident; investigate supported recovery without device access or provider mutation.
- [x] T03 Add failing then passing Unicode and ordinary inbound RPC acknowledgement regressions; preserve security and legacy tests.
- [ ] T04 Design private receipt/quarantine and retry contract; prove concurrent claims, dedupe, crash/replay, mixed batches, safe retention and ACL in isolated PostgreSQL.
- [ ] T05 Coordinate ordered migrations and identity/alias mapping, coexistence/history handling, unknown fields and payload sizes.
- [ ] T06 Coordinate Today alert and Inbox/MCP readback with #1554 and #1572; test no false alerts or cross-artist disclosure.
- [ ] T07 Full exact-head CI, independent Antigravity review, integration and release gates. Production unchanged until authorized.

T03 local evidence: baseline 43/43; red regression run 2/46 failures (Unicode drop and ambiguous ACK), then green 46/46 plus unrouted change test; Node v22.23.5, syntax checks passed. Ordinary inbound RPC receipt shape matches installed production definition. This is not full CI, durable capture, or independent review.
