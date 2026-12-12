# Feature Specification: Unified CRM Interface 1.0

## Status
- Feature: unified-crm-interface
- State: Planned; implementation and release evidence pending
- Owner/workstream: Vishar CRM engineering
- Approved product direction: 2026-12-03

## Problem
Enquiry and client views use different information hierarchies, action semantics, and message summaries. An operator can see contradictory next actions on linked records. Mobile work requires repeated navigation and scrolling. Production read-only observation reproduced a converted enquiry waiting for confirmation while its client card said nothing pending; a reviewing enquiry showed first reply required despite an email conversation; an enquiry list showed unassigned while the record had an artist. These are display discrepancies, not proof that stored finance or routing data is wrong.

## Goals and non-goals
Unify record presentation, navigation, action semantics and mobile ergonomics; preserve separate enquiry, client, project and booking lifecycles. Incremental release, not a wholesale rewrite. No unrelated provider, marketing or data changes; no speculative finance backfills.

## Actors and scope
Authorized CRM artists and operators, including shared clients with multiple artist relationships. Existing workspace/artist capabilities govern all reads and writes. Private CRM deployment surface only; public site unchanged.

## Requirements
- FR-001: Common record identity, artist context, status vocabulary, action placement and section hierarchy across client/enquiry detail; existing actions remain reachable.
- FR-002: Consistent evidence-based next action across linked records and Today, Projects, Inbox; distinguish actor awaiting artist/client, appointment business status and client confirmation. A failed/unavailable read must not become a false empty/settled state. Multiple independent projects must not overwrite one another.
- FR-003: Separate actual deposit/payment evidence from requested, waived, estimated and unknown values. Never infer settlement from message text. Distinguish artist ownership from optional staff assignment.
- FR-004: Consistent list rows, search, artist and workflow filters; active enquiries default with All/archive access, board retained. Preserve query and back navigation. No N+1 list reads.
- FR-005: Channel-aware messages and history from email, WhatsApp, Instagram, with shared reply evidence and accurate loading/error states. Preserve provider-specific routing and delivery semantics; no duplicate sends.
- FR-006: Shared project/placement/brief/reference presentation; preserve originals and access after conversion, distinguish calculator guidance from agreed finance. Avoid duplicated descriptions. Do not copy image blobs to new storage merely for display.
- FR-007: Unified notes, follow-ups and chronological history; technical events available separately; preserve audit and authorization.
- FR-008: Apply shared primitives incrementally to Projects, Calendar, Inbox, Today, Follow-ups, Money, Marketing, Settings.
- FR-009: Mobile-first design, 44 CSS px targets, widths 375/390/430/440, no ordinary card overflow, safe areas, keyboard, back/scroll preservation; English/Russian, accessible focus and contrast, existing theme preserved and light/dark checked where supported.

## Security and failure behavior
SR-001: Keep current route capability guards and server-side artist/workspace checks, RLS and grants; no new cross-artist visibility. SR-002: Keep provider/booking/payment routing server-authoritative; UI values are not authorization. SR-003: No credentials, private client details or images in repository/test fixtures. Preserve durable messages, idempotency and existing confirmation mechanisms. Render permission denial, partial failure, unknown and stale results explicitly. No real production test records or sends.

## Acceptance
- AC-001: Linked enquiry/client share identity/actions, use same next-action facts at equal scope; test distinct project scopes and multiple artists.
- AC-002: Synthetic fixtures cover new, answered email, waiting, proposed/confirmed/client confirmation, cancelled, converted, deposit requested/paid/waived/unknown and provider failure; no invented payment status.
- AC-003: List and board maintain correct artist/assignee meaning, active/all filtering and back navigation; batched queries.
- AC-004: Email-only, WhatsApp, Instagram, mixed and denied/failed reads show accurate previews; no new sends.
- AC-005: Converted work retains reference access, original brief, placement and estimate; finance stays authoritative.
- AC-006: Actual browser screenshots/interaction at mobile sizes and desktop, keyboard, focus, EN/RU, all reachable actions; no horizontal overflow.
- AC-007: Exact-head required CI, regression suite, staging, approved release and independent production readback/acceptance with existing records read-only.
- AC-008: Operator parity inventory reconciled for any changed meaningful action.

## Dependencies and open questions
Current private CRM trunk, release lineage, in-flight UI/messaging/marketing/coverage work; source and migration evidence required before finance corrections. Actual production deployment SHA and visual screenshots not yet verified. Theme implementation and precise cross-surface data source to confirm in preflight; no new product decision blocks initial diagnostics.
