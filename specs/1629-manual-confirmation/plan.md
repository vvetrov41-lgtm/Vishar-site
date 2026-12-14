# Implementation plan

Base: CRM integration branch 5424b6bf751f32ee407e01fed69f603c497b8ca2. Worktree isolated. #1607/#1608 owns separate WhatsApp paid-copy candidates; do not touch their files/branch.

1. Red regression on existing schema for authenticated priced manual scheduling with no deposit. Reuse standard fixture patterns. Preserve existing tests which intentionally insert confirmed but untrusted rows.
2. Private server-issued manual-confirmation provenance, written only after the existing manage_sessions authorization in the manual schedule/status RPCs. Retain existing session/card locks, RLS and grants. No audit-row heuristic or client flag; no automatic historical migration.
3. Separate no-paid-deposit canonical card type with strict financial shape and no financial mutation. Existing positive-deposit eligibility still wins unless a previously delivered manual confirmation makes a further same-version booking duplicate. Keep group behavior intact and test transitions. Re-evaluate on manual confirmation, price change and cancellation.
4. Extend email renderer, immutable email guard and template classification; existing provider selection, consent, supersede checks, action issuance and outbox route remain. Preserve approved current email layout; no unapproved WhatsApp/Instagram sending. Distinct approved provider template and route work remain explicit follow-ups before full release.
5. Validate locally against ordered actual schema and canonical manifest. Check exact-head overlap/order before proposing migration; CI, independent review, no production until release gate. Existing tools schedule and inspect status cover operator parity (no new public RPC).
6. Separate narrowly scoped correction for misleading overdue reminder wording and an authorized recovery path for existing affected appointment. No bulk resend.

Analysis: R1–R6 mapped to tasks. Existing card kind check and financial shape reject zero deposit; current email renderer and provider templates explicitly say deposit received. The new card must not be routed into a consultation or paid template branch. Current approved email design intentionally removed attendance buttons in 20261108214500; maintain that existing copy contract until an explicit action-copy decision.
