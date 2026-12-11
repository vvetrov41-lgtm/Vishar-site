# Evidence and release gates

- [x] Reproduce studio export in a failing Worker regression (10 existing cases passed).
- [x] Implement private cleanup, local-only database state, policy-aware
  enqueue, claim, acknowledgement and reconnect.
- [x] Install all 453 migrations in an isolated local PostgreSQL 17 container
  (no external network); confirm seven baseline manifest hashes and regenerate
  exactly seven changed hashes.
- [x] Targeted local pgTAP: 194 (36), 195 (37), 405 (24) passed.
- [x] Targeted Worker tests (14) passed.
- [ ] Full canonical CI, independent review, overlap coordination and exact
  release candidate verification.
- [ ] Protected release and production readback.
