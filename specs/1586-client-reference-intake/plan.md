# Technical plan

Baseline: integration branch agent/platform-telegram-self-service, exact ref 096eba1da94eaec95a28ec4e80e8fda60a1b19. Pinned source reads and production catalog checks only, not full checkout.

Confirmed from live catalog: private crm-files 4 MiB and communication-media 8 MiB; both JPEG, PNG, WebP. Current enquiry_files and project_files link to existing parent records; no client_files table observed. Existing files remain untouched.

Source anchors:
- 0008_storage.sql: canonical object paths and manifest-gated policies (historical; trace all later replacements).
- 0048_crm_record_editing_references.sql: prepare/finalize/cancel/remove; 20261009200000_enquiry_reference_six_slots.sql: six slots, 4 MiB, per-enquiry lock, role/artist checks.
- 20261204160000_communication_media.sql and specs/messages-media: stored-message media path and restricted read policy; provider ingestion already exists. Do not build another downloader for already stored images.
- admin/src/components/EnquiryReferenceActions.tsx: current six-slot UI and retry.
- docs/gpt-actions/operator-parity.mjs and current/generated inventories: reconcile new bounded actions and actual plugin transfer support.

1. Verify exact clean checkout and active PR claims, effective storage functions/grants/policies/migrations, client artist-link model, reference display/conversion and file deletion. Coordinate #1588 and #1573; do not change their claimed paths without handoff.
2. Design additive client reference manifest/link and server-owned object paths in existing crm-files. Decide whether reuse or copy of existing object is safe under current storage ownership; ensure provenance, retention and deletion correctness. Do not weaken existing manifest checks.
3. Implement bounded authenticated prepare/promote/finalize/list operations, idempotency, verified source linkage, limits and failure recovery. Reuse existing image validation and storage transport. No direct production DDL.
4. Extend UI and plugin only once server contract is validated; preserve current enquiry/project workflows and operation budgets. Verify attachment bytes transport; use explicit safe upload handoff if unavailable.
5. Extend existing regression suites and validate exact-head CI, independent review, protected rollout and environment readback before claiming production readiness. No real client fixtures.
