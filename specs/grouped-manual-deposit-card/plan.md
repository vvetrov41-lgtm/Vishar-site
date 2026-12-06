# Implementation Plan: Grouped manual deposit and per-session confirmation

- Spec: `specs/grouped-manual-deposit-card/spec.md`
- Target branch: `fix/crm-grouped-manual-deposit-card`
- Verified base: `3d653ffbb90b3bac5805c9d67fd4267b025cb99f` (CRM trunk).
- Production migration head at preflight: `20261205230516`. #1525 is separate; do not race its deployment or function manifest.

## Current-state evidence
- `0065_monzo_multiple_session_deposits.sql`: policy-backed request/group members require policy version and derive amount from tiers; request depends on a payment route.
- `20261015140000_grouped_booking_card_foundation.sql`: valid group snapshot preserves member card IDs, dates, versions; one anchor delivery, totals currently aggregated.
- `20261015140200_grouped_booking_card_transports.sql` and subsequent replacements: grouped copy lists dates but only aggregate amounts. Actual email renderer hash matches committed manifest at base. WhatsApp currently has an approved variant with variable balance label; do not assume provider acceptance for new copy.
- `20261203003023_manual_deposit_booking_card_fast_path.sql`: one-session receipt; rejects an existing group. This must not be repurposed by writing three separate credits.
- `supabase/tests/338_grouped_booking_cards.sql`: existing synthetic coverage proves one delivery and grouped actions for policy requests.
- Operator parity: `docs/gpt-actions/operator-parity.mjs` marks grouped request gap, manual payment available; manual grouped receipt is a distinct planned operation, must become bounded UI and GPT/MCP parity.

## Design and sequencing
1. Presentation foundation (FR-003/004/005): add private snapshot breakdown helper; add Email text/HTML per-date detail while retaining aggregate labels and all existing location/action/cash copy. No financial mutation or dispatch change.
2. Ledger contract (FR-001/002, SR-001/002/003): inspect effective payment request and ledger constraints/triggers, implement dedicated atomic grouped receipt with explicit member amounts, exact total, method, receipt UUID and occurrence time. Distinguish manual allocation from policy-derived coverage without lying about policy evidence. Preserve existing group validity/anchor behaviour and immutable ledger; no provider link. Never loosen RLS or authorization. Verify lock order against current finance/booking paths.
3. Other channels (FR-006, AC-004): Instagram compact complete per-date due details; preserve single-channel routing and length limit. WhatsApp actual approved template/body variable constraints and provider acceptance; stage a new approval-gated candidate if necessary. Do not activate unapproved copies.
4. CRM and GPT/MCP operation: bounded explicit allocation editor, readback, no duplicate confirmation button; exact authority check, no generic RPC. Update parity and generated contracts using existing generation procedures.
5. Validate synthetic fixtures (equal and unequal shares, one credit and delivery, idempotency, invalid inputs, cross-scope, existing coverage, concurrent writes and channel bounds). Full exact-head CI and review. Release in ordered migrations only after #1525 lineage is resolved; independently read back production function/ledger head and delivery facts, no fictitious live transaction.
6. Rollback: no rewriting historical ledger/receipts; stop new manual grouped entry/transport activation with existing gates or corrective migration; preserve already delivered cards and group member history.

## Risks
- Payment duplication or forged policy evidence: separate manual source, atomic validation and one canonical credit.
- Misleading total due on first date: explicitly distinguish per-date amount from total.
- Provider rejection or too-long message: fail closed with durable reason; stage approval where needed.
- Parallel migration conflict: re-check trunk/production and reconcile exact manifest/transition after #1525.
- Older renderer regression: copy current effective definition, verify committed fingerprint, preserve existing copy and safety conditions; full tests.
