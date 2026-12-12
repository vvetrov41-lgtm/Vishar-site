# Technical plan

Baseline: integration branch agent/platform-telegram-self-service, exact ref 096eba1da94eaec95a28ec4e80e8fdaef60a1b19. Pinned source reads and production catalog checks only, not full checkout.

Confirmed from live catalog: private crm-files 4 MiB and communication-media 8 MiB; both JPEG, PNG, WebP. Current enquiry_files and project_files link to existing parent records; no client_files table observed. Existing files remain untouched.

Source anchors:
- 0008_storage.sql: canonical object paths and manifest-gated policies (historical; trace all later replacements).
- 0048_crm_record_editing_references.sql: prepare/finalize/cancel/remove; 20261009200000_enquiry_reference_six_slots.sql: six slots, 4 MiB, per-enquiry lock, role/artist checks.
- 20261204160000_communication_media.sql and specs/messages-media: stored-message media path and restricted read policy; provider ingestion already exists. Do not build another downloader for already stored images.
- admin/src/components/EnquiryReferenceActions.tsx: current six-slot UI and retry.
- docs/gpt-actions/operator-parity.mjs and current/generated inventories: reconcile new bounded actions and actual plugin transfer support.

1. Verify exact clean checkout and active PR claims, effective storage functions/grants/policies/migrations, client artist-link model, reference display/conversion and file deletion. Coordinate #1588 and #1573; do not change their claimed paths without handoff.
2. Design additive client reference manifest/link and server-owned object paths in existing crm-files. Use target-owned copies in crm-files; do not link a durable reference directly to a message or another target's physical object. Separate provenance from ownership and ensure retention/deletion correctness. Do not weaken existing manifest checks.
3. Implement bounded authenticated prepare/promote/finalize/list operations, idempotency, verified source linkage, limits and failure recovery. Reuse existing image validation and storage transport. No direct production DDL.
4. Extend UI and plugin only once server contract is validated; preserve current enquiry/project workflows and operation budgets. Verify attachment bytes transport; use explicit safe upload handoff if unavailable.
5. Extend existing regression suites and validate exact-head CI, independent review, protected rollout and environment readback before claiming production readiness. No real client fixtures.

## T04 design decision — address Antigravity review of f7007df

- Initial route: stored message -> verified target-owned object in crm-files, with stable source message ID as provenance. No direct physical-object sharing between buckets or targets, no provider re-download, no generic URL fetch. Read source only after message is stored, actual object exists, source conversation is linked to the exact target client and artist, and caller has the required source and target scope. Recheck target ownership before finalization. Validate actual image bytes, MIME and size (destination <=4 MiB); reject oversize or invalid source, retain original unchanged. No derivative route in first release. Later derivative work must explicitly validate decoded image, resource limits, output type/size, provenance and original retention before enablement.
- Each client/enquiry/project target owns a separate canonical manifest/object. One logical target/source reference with stable idempotency key and uniqueness plus transaction/lease protection. Retry returns existing result without another copy. Client-to-enquiry/project promotion creates target-owned copy; source remains. Remove only the authorized target's own object through existing owner deletion protocol; surviving targets and source messages do not depend on that physical key. No cross-target alias or shared object deletion. If ownership/links change during transfer, fail safely without exposing bytes. Retention or retirement of source message must not break previously finalized target.
- Feature gate: new prepare/promote/upload issuance disabled by default, enforced server-side for both UI and plugin; enable only through approved release. Disable rejects new work but permits authorized reconciliation of existing in-flight operations, retains ready manifests and reads, and leaves old enquiry/project workflows unaffected. Rollback is gate-off with additive schema retained; never drop data or restore older code that cannot read ready references without compatibility proof.
- Cleanup: bounded reconciliation queue keyed by manifest ID, expiring leases and retry cap. Before deleting anything, re-read durable manifest state and storage object metadata; only an explicitly cancelled/expired pending item with no active lease, no ready acknowledgement and no surviving ownership/link may enter cleanup. Serialize cancellation/finalization with a lock or equivalent CAS; record terminal cancellation before cleanup and make deletion idempotent. Ambiguous commit, timeout, unknown state or failed read means retain and surface for operator review, never delete. No automatic deletion of source or existing ready target. Exact timeout, lease and retry values belong to T04 after existing contract trace, with tests before rollout.

This is a design resolution, not proof of implementation; full checkout, migration trace and transport validation still open.
