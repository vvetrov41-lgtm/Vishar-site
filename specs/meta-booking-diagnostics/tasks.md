# Tasks
- [x] T01 Verify initial live browser and direct test API receipt; note limits.
- [x] T02 Identify existing production intake/outbox entry points and analytics-exclusion field; confirm standard finalization enqueues notification.
- [ ] T03 Trace private exact-head Worker/SQL triggers, historical probes, public form and deployment lineage.
- [ ] T04 Implement private owner-only run registry and atomic credential consumption; grant/negative tests.
- [ ] T05 Implement isolated shared intake/finalization and synthetic attachment lifecycle; prove no ordinary business side effects.
- [ ] T06 Implement test-only CAPI outbox and browser Lead dispatch; test code, consent, event ID, retry and fail-closed checks.
- [ ] T07 Implement owner UI with run lifecycle and redacted evidence.
- [ ] T08 Run exact-head CI, pgTAP, browser and isolated staging tests.
- [ ] T09 Obtain separate release approval; verify deployed versions, then perform live Meta Test Events end-to-end test and record dedup evidence.
- [ ] T10 Reconcile issue #1387 separate confirmed tattoo booking metric (not part of diagnostic feature).

## Checkpoint 2026-11-30
- Initial payload + normal-intake rejection and shared validation checks green on `0ffb97669cc639b66d4926ff2312bce53f338e61` (five CI workflows). Registry SQL is a review candidate under specs, not an executed migration; green CI does not prove SQL runtime behavior.
- Added isolated diagnostic handler with injected claim/persistence adapters and failure/consent tests. Evidence candidate records only event ID, schema, attachment count and consent, with no ordinary business writes. It validates images in memory but does not yet exercise real storage/finalization; do not claim full intake E2E. No live route or provider send enabled.
- Next independent work: diagnostic delivery lease/ack and real transport reuse, then authorized RPC wrappers and staging migration/manifest/pgTAP. Check exact-head CI, add retention/cancellation and current authorization rechecks before release. Browser dispatch remains explicitly false until verified test-only path. No production changes.

## Provider checkpoint 2026-11-30 23:33 UTC
- Created fresh dataset `2246231750105085`, named `Vishar CRM Diagnostics - TEST ONLY`, in the authorized Vishar Tattoo Limited portfolio via Events Manager. Global automatic Conversions API enrollment was unchecked; no ad accounts selected, sharing dialog closed. Dataset settings showed no listed ad-account shares; Vladimir ad-account pixel inventory rechecked and still contains only the original two live Pixels. No provider token generated, no events sent, no campaign or live Pixel changes. Verify all portfolio sharing, audience and CRM attribution exclusions before activation.
- Isolated destination is now available but not connected to the diagnostic runtime. Next: provision dedicated credential via a secure server-only path, verify live test context for this exact dataset, implement bounded context handoff and browser fixture, complete exact-head CI and review migration/release. Never enable normal Pixel dispatch. Current SQL candidate passed local CI on d3e33c5a8450a52f54642cca2b164d66423abe06; three workflows failed one common missing explicit false flag in dormant MCP config, now corrected. New CI not yet verified.
