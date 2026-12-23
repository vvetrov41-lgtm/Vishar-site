# Tasks

- [x] Establish exact repository revision, reproduce missing video caption in code, and inspect existing SQL/queue contracts.
- [x] Check open PR write claims for the affected files and open a draft PR.
- [x] Implement signed video/document caption extraction, receipt gating and echo handling in Worker.
- [x] Add synthetic Worker regression tests.
- [x] Write backend-only SQL candidate with row-level artist/route/type isolation.
- [x] Add candidate SQL regressions for privileges, duplicates and scope.
- [ ] Verify exact-head Worker test run in CI, including existing webhook regressions.
- [ ] Run SQL candidate and pgTAP under a disposable Supabase environment.
- [ ] Obtain independent source/security review on frozen head.
- [ ] Promote SQL through protected migration/manifest + release guard.
- [ ] Independently verify installed RPC, then deploy matching Worker and observe natural inbound acceptance.
- [ ] Investigate recovery of previously missing caption from Theo only if a provider-held source remains accessible.
