# T061: filtered activity history parity — candidate contract

Source baseline: `61fbb5d27f1c50af278d78e3884db5a4d3c087fa`. RC1508 makes UI offset pages deterministic for a fixed dataset, but does not add the missing operator filters.

## Observed boundaries

- `admin/src/lib/api.ts:listActivity`: RLS table read, client/enquiry/project/session/event/artist filters, range offset, limit 1–200; order occurred_at DESC, id DESC. Browser can see metadata subject to its existing RLS.
- `workers/lib/gpt-full-actions.js`: GET /v1/activity accepts exactly from,to,limit; dispatches gpt_list_activity. `docs/gpt-actions/unified/openapi.projects.yaml` and production.operations expose the same three keys. Connected crm_list_activity schema confirms 1–50/default 30.
- Live function gpt_list_activity(timestamptz,timestamptz,integer): authenticated execute true, anon false; require_gpt_operational_context('crm'), server-selected artist only, no raw metadata, 366-day max when both endpoints supplied, half-open time interval, occurred_at DESC/id ASC. Existing three-argument contract must stay unchanged. UI id DESC and legacy RPC id ASC differ for equal-time rows.
- Read-only production aggregate: 261 artist/timestamp groups with more than one event. Therefore stable tie ordering and pagination are meaningful, not hypothetical.

## Proposed additive path

SQL promoted after the 43/43 disposable candidate tests to ordered migration `20261205230516_gpt_filtered_activity.sql` (CLI allocated). This draft does not install it in production. Keep old route/operation unchanged. New separately named read-only operation (tentative listFilteredActivity) uses client_id, enquiry_id, project_id, session_id, event_type, from/to, limit and paired before_at/before_id. All filters intersect; no artist argument. Derive artist and capability using existing operational context. No raw metadata, no write. Match UI tuple ordering DESC/DESC; next cursor from last row. Cursor requires both fields. Limit max 50. Do not promise snapshot isolation across edits/deletes.

The candidate passed 43 rollback-only pgTAP assertions, including exact ACL, finance-only denial and cross-artist denial. The same fixture now runs against the installed migration after a disposable canonical reset. Merge only after exact-head checks and guarded release readiness. Only after deployed DB readback, wire strict Worker route, explicit schemas, generated plugin parity and connected schema refresh. Verify actual plugin against same selected artist and existing records read-only. Existing caller and security gates unchanged.

## Acceptance tests

- Old three-argument RPC, old route and connector unchanged.
- Invalid interval, non-finite range/cursor timestamps, half cursor, malformed UUID/event type, limit bounds. Event type uses the canonical two lowercase dot-separated segments and maximum 128 characters. A well-formed unmatched filter returns an empty result, unlike malformed input. Worker/connector must require an explicit offset or Z, including across DST folds.
- Wrong artist entity identifiers return no rows, including separate workspace cards for the same person; existing database guards reject cross-workspace links. Anonymous/non-CRM caller denied. No explicit artist override.
- Every entity filter individually and combined; exact event type; half-open range. No metadata/provider payloads.
- At least 63 synthetic equal-timestamp events across pages; deterministic tuple ordering, no duplicate boundary row, no skipped row in fixed dataset. Inserts newer than cursor do not move the next page. Preserve the original timestamp string including fractional seconds end-to-end; never round-trip a cursor through JavaScript Date.toISOString(), which truncates sub-millisecond precision. The future Worker and connector must test this round-trip explicitly.
- Live read-only check using legitimate operator context, no fake production records.

No Worker, plugin deployment, live grants or production data changes in this database-only candidate.
