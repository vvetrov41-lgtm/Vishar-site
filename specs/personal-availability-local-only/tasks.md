# Evidence and release gates

- [x] Reproduce studio export in a failing Worker regression (10 existing cases passed).
- [x] Implement private cleanup, local-only database state, policy-aware
  enqueue, claim, acknowledgement and reconnect.
- [x] Install all 453 migrations in an isolated local PostgreSQL 17 container
  (no external network); confirm seven baseline manifest hashes and regenerate
  exactly seven changed hashes.
- [x] Targeted local pgTAP: 194 (36), 195 (37), 405 (24) passed.
- [x] Targeted Worker tests (14) passed on initial candidate.
- [x] Dot P1: distinguish inaccessible studio from absent event after GET/DELETE 404/410. Require complete empty identity-filtered listing and writer/owner access with the same credential; 17 Worker tests including 40 response combinations passed.
- [ ] Independent re-review and CI on the corrected head.
- [ ] Full canonical CI, independent review, overlap coordination and exact
  release candidate verification.
- [ ] Protected release and production readback.
