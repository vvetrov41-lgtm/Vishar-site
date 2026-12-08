# Implementation plan
Issue #1589. Planning base inspected: agent/platform-telegram-self-service at 096eba1da94eaec95a28ec4e80e8fdaef60a1b19 (2026-12-08). Branch-drift report #1549 makes default-branch code search insufficient for CRM implementation. Refresh exact base and coordinate overlapping PRs before code writes.

## Observed anchors
- At the inspected CRM base, supabase/tests/346_lifecycle_actual_end.sql references public.automation_jobs, public.email_messages, public.service_run_automation_tick, crm_private.enrol_booked_session_in_lifecycle, crm_private.session_lifecycle_block and post_session_checkin / post_session_aftercare. This is test evidence, not proof of effective SQL or live state.
- #1143 tracks historical consecutive-day regression; #1572 tracks stale/disconnected inbox visibility. Reuse their established semantics; verify current status before implementation.
- CRM lifecycle rule/history reads returned permission_denied despite advertised automation capabilities. No alternate privileged write or role change is authorized as a workaround.

## Phase 1: trace
Resolve effective ordered migrations, job identity, status transitions, materialization/reconciliation, downstream channel queues, claims/leases, provider submission and retry boundaries. Inspect authorization/grants plus active artist context. Locate existing Today/client UI and plugin contract. Record exact paths, SHA and relevant existing owners. Identify canonical idempotency key and safe cancellation cutoff. Do not assume a job status alone prevents send.

## Phase 2: manual control
Use existing durable state and dispatch machinery, adding the smallest additive migration/contract needed. If cancellation needs a persistent occurrence decision, key it by server-resolved logical occurrence rather than unstable queue-row identity. Serialize with dispatch authorization; queued downstream work must obey the decision. Do not delete historical rows or revoke globally. Add scoped list/cancel operation using established auth rules; preserve any existing status consumers. UI and plugin render returned facts; distinguish pending, terminal cancelled, skipped, sent, too late/unknown. Include audit actor/time/reason and minimal identifiers under existing data retention policy.

## Phase 3: reply-aware suppression
Reuse trusted linked inbound evidence from existing channels, with a conservative explicit update classifier and versioned evidence/reason. Only last relevant completed session and post_session_checkin qualify. Prefer existing attention handling for concerns; never discard messages. Missing freshness/identity/semantic certainty means no automatic suppression. Recheck before existing dispatch boundary. Separate disabled-by-default feature gate; no new paid dependencies or services.

## Phase 4: verification and rollout
Rollback-only pgTAP fixtures, deterministic concurrency tests, mocked provider adapter and no real delivery. Test scheduler recreation, retries, process restart, claim/cancel interleavings, channel and artist scope, stale data, UI accessibility/mobile and plugin backward compatibility. Exact-head CI and independent review, then authorized staging and production release through existing gates, with readback and safe acceptance. Rollback disables new automatic policy while preserving durable cancellation/audit state; rollback must never resend cancelled items.

## Open evidence gaps
Effective migrations, current Worker delivery boundary, actual production state and authorization failure root cause not yet verified. No schema, route, status enum or permission changes selected before trace. No live queue change implied.
