# Tasks: Grouped manual deposit and per-session confirmation

## Phase 0
- [x] T001 Resolve exact CRM trunk and production migration head; identify parallel price PR #1525.
- [x] T002 Trace policy group, solo receipt, group snapshot and effective rendering; no customer data committed.
- [x] T003 Analyze requirements against constitution: no unresolved product ambiguity for email foundation; provider and ledger contract verification remain explicit implementation gates.

## Phase 1: Presentation
- [ ] T010 Add private snapshot breakdown helper and Email per-date details (FR-003/004/005).
- [ ] T011 Add pgTAP coverage for equal/unequal per-session prices and one existing group delivery (AC-002/005).
- [ ] T012 Validate exact-head generated function manifest and CI; keep no live writes.

## Phase 2: Grouped receipt
- [ ] T020 Trace effective constraints, payment-state projection, receipt idempotency, grouped anchor ordering and authorization.
- [ ] T021 Implement dedicated atomic manual receipt contract with explicit allocations and truthful manual source (FR-001/002, SR-001/002/003).
- [ ] T022 Validate equal/unequal allocations, one credit/one delivery, replay, changed replay, existing coverage, invalid scope/amount/currency and rollback (AC-001/003).
- [ ] T023 Verify concurrency, lock order, provider absence and no duplicate sent confirmations.

## Phase 3: Channel and operator parity
- [ ] T030 [P] Verify Instagram compact rendering and channel limits; preserve no-send rules (FR-006).
- [ ] T031 [P] Verify approved WhatsApp variables/limits and propose compliant staged template if needed; no unapproved activation (FR-006).
- [ ] T032 Expose bounded CRM and GPT/MCP manual grouped receipt with exact allocations; update parity and contract tests.
- [ ] T033 Test all channel formats and solo compatibility (AC-004/005).

## Phase 4: Convergence and rollout
- [ ] T040 Full exact-head CI, independent review if available, scope/permission and spec convergence.
- [ ] T041 Reconcile parallel #1525 and ordered release migration lineage; preserve all release gates.
- [ ] T042 Release authorized changes, independently read back production; no synthetic production payment.
- [ ] T043 Record evidence, rollback path and any provider approval blocker.
