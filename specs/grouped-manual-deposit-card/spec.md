# Feature Specification: One received deposit, one booking card

## Status
- Feature: `grouped-manual-deposit-card`
- State: Planned
- Workstream: CRM finance and booking confirmations; independent of #1525 until release sequencing is reconciled.

## Problem
A customer may transfer one agreed deposit for several booked tattoo dates and pay each outstanding session separately. Recording the transfer as multiple solo receipts produces several booking confirmations. The existing grouped request derives its amount from policy and is not a general receipt for a negotiated amount. The current grouped card shows aggregate money without individual amounts.

## Goals
- FR-001: An authorized operator can record a single actual received deposit with explicit positive allocations for 2–12 distinct tattoo sessions belonging to one artist, client and project. Example: one £300 transfer allocated £100 to each of three dates.
- FR-002: One successful group receipt produces one durable payment credit and one grouped confirmation, with individual session allocations and no solo duplicate confirmations.
- FR-003: Every booked date lists its own session price, deposit received and remaining amount payable at that session; totals are separate and explicitly labelled as totals. Example: three £980 sessions, £100 each allocated, £880 due on each date; total deposit £300, total remaining £2,640.
- FR-004: Different session prices and unequal allocations must be supported without averaging or assuming equal rates.
- FR-005: Existing provider-generated policy groups, free consultations, solo receipts, delivered cards, existing ledger and appointment actions retain their behaviour. Future eligible group messages may use the new copy.
- FR-006: Use the client's existing eligible communication channel, not simultaneous channel sends. Provider constraints must never turn the aggregate remaining balance into an apparent per-day amount or send incomplete financial information.

## Non-goals
No historical regrouping, resending confirmations already delivered, speculative payment links, changes to standard deposit amounts, or modification of provider settings without the existing approval path.

## Actors and scope
Authorized finance operator in CRM or ChatGPT; server resolves one artist/workspace, client and project from existing sessions. CI uses synthetic rollback-only fixtures. Production acceptance is read-only unless a genuine user-authorized transaction occurs.

## Security and trust
- SR-001: Enforce existing finance capability and active artist, matching project/client/workspace and currency, sorted row locks; reject duplicate members, mismatched totals, excessive allocations, unknown prices, unrelated or terminal sessions and existing active deposit coverage.
- SR-002: Exact request-id replay returns the same receipt; changed amount, members, method or occurrence details under the same key fail closed.
- SR-003: Never generate a provider charge/link for funds already received. Reuse canonical ledger/audit and grouped coverage semantics; preserve immutable receipts.
- SR-004: Render from validated immutable card snapshots, not current artist rates. Preserve ACLs, existing provider-window checks, dispatch dedupe, and sent history.

## Failure and recovery
Reject invalid input before credit or queue creation. Atomic write and durable queue; provider failure does not erase payment evidence. Preserve deduplicated retry behaviour. If channel limits or approved template contract cannot represent each session's payable amount, report/block incomplete delivery until a compliant route is implemented; no silent fallback or duplicate send.

## Acceptance criteria
- AC-001: A synthetic one-transfer three-date receipt yields one credit, one valid group, exact shares, one delivery, £880 due per day and £2,640 total.
- AC-002: Unequal prices/shares produce exact per-date amounts and correct totals in text and HTML.
- AC-003: Duplicate replay, changed replay, competing solo/group deposit, foreign artist/project, invalid totals, missing price and invalid currency are covered by tests; rejected operations leave no partial state.
- AC-004: Email, Instagram and approved WhatsApp contract each display the individual amount payable without implying the total is due at a single appointment. Channel-length boundaries and no-send failure are tested.
- AC-005: Existing solo and policy-generated groups remain compatible; no old cards or ledger rows are mutated; exact-head CI and live release lineage/readback required.

## Dependencies and constraints
Existing normalized session-deposit group/member schema, canonical receipt ledger, booking-card group snapshot/delivery and provider gates. #1525 is a separate automatic-price workstream. New operator operation must be reflected in CRM/GPT/MCP parity.

## Open questions
Provider acceptance for compact grouped WhatsApp copy and maximum Instagram payload: verify actual approved parameter shape and length before activation; if not compatible, stage a provider-approved candidate rather than silently changing the contract.
