# Implementation plan

Planning baseline: integration branch agent/platform-telegram-self-service at 096eba1da94eaec95a28ec4e80e8fdaef60a1b19 as resolved by GitHub on 2026-12-08. Full checkout unavailable in planning session; no source-level conclusions or implementation claimed. Re-resolve current target and verify checkout before implementation.

1. Trace public intake separately from operator intake: current UI validation, Worker routes, server contracts, DB constraints, final effective RPCs, ordered migrations, grants, RLS, identity matching and notifications. Inspect both public producers where applicable. Record exact file/line evidence and affected scope; do not assume DB schema is the source of the observed requirement.
2. Implement the smallest compatible authenticated intake contract. Preserve public validation and trusted source resolution; derive artist scope server-side. Where DB evolution is required, use a new ordered migration, not edits to applied migrations. Handle null/blank normalization, supplied-email validation, match conflicts and idempotency.
3. Update manual CRM UI and plugin schemas/handlers (including crm_create_manual_enquiry and crm_create_enquiry_from_communication); reconcile docs/gpt-actions/operator-parity.mjs and generated schema operation limits. Retain optional field at entry and later edit. Coordinate with #1554 and #1586 without editing unrelated branches.
4. Trace downstream email assumptions, conversion and delivery; explicitly handle absent recipient. Preserve existing consent and provider routing; no automatic fallback send.
5. Run synthetic positive/negative SQL, API, UI and plugin tests, public intake regression, exact-head CI and independent review; follow existing release gates. Staging/production changes need separate approval and exact-environment readback.

Security checkpoints: public Origin/source checks and privileged RPC allow-list; server-derived artist and identity; grants/RLS/role checks; no fake addresses; no PII in fixtures/logs. Rollout order to be chosen after verified migration/schema compatibility analysis.

## T04 compatibility and replay acceptance

These are required synthetic tests, not findings of current product behavior.

| Case | Required outcome |
| --- | --- |
| Public form or public API omits email | Reject at the server. The caller cannot choose the authenticated intake rules. |
| New authenticated request omits email or submits only whitespace | Treat as no new email; neither clears a stored address. A nonblank invalid address is rejected, not treated as absent. |
| Request uses Instagram or a linked conversation instead of email | Resolve a usable contact through server-verified, currently authorised artist/workspace data. An arbitrary conversation ID or unverified handle alone does not establish identity or bypass matching. A conflicting or ambiguous link fails without mutation. Trace the supported Instagram identity source before allowing an Instagram-only route. |
| Existing valid-email request was completed before rollout and is replayed unchanged with the same key | Return the original result without changing saved contact data. Test against a receipt created before the change; avoid a migration that changes legacy fingerprints in place. |
| Linked no-email intake commits but its response is lost; another authorised operator adds an address before retry | Recheck current grant and original linkage, then return the original enquiry when the request is unchanged. Keep the later address and do not repeat matching or create another enquiry. The stable request fingerprint must not include contact fields read from the current client record. |
| Grant or authorised linkage is absent on retry | Do not return a receipt or write anything. A replay key alone does not authorise disclosure. |

Before UI/plugin callers accept omission, prove the exact target server handles both legacy valid-email requests and the new optional-email contract with the cases above. Keep existing required-email clients usable throughout rollout. If the target server is not compatible, leave the UI/plugin contract unchanged; do not bypass the gate with a placeholder address.
