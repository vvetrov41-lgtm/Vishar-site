# CRM #1607: offline booking confirmation parameter candidate

Existing grouped booking snapshots support 2–12 members. New dormant
Vladimir-only v5 identities have one fixed date line per session and three
financial fields. For 1–2 sessions use full dates; for 3–12 use abbreviated
month names and numbered lines. Equal dues are stated once; differing dues
appear next to the corresponding date. Reject invalid/oversize candidates
rather than truncate dates or amounts.

Provider template parameters cannot contain newline, tab or excessive
consecutive spaces; the candidate applies a conservative rendered UTF-8
1024-byte limit. References:
- https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/
- https://docs.cm.com/messaging/whatsapp/whatsapp-templates
- https://www.twilio.com/docs/content/using-variables-with-content-api

The existing sender limits booking body parameters to 10 and uses an exact
reviewed arity map. Candidates with 7–12 sessions are not currently sendable;
review provider support and add only identity-specific arity admission, never
raise the generic limit. Actual Meta approval is not inferred from previews.

## Reproduce offline

Run from this repository with the existing local Supabase PostgreSQL 17.6
image. The temporary container has no network, published ports or persistent
volumes. The harness extracts the exact canonical money and group-validity
functions from checked-in migrations and executes the candidate against a
minimal synthetic catalogue (not the complete installed CRM schema).

    bash specs/readable-booking-confirmation/run-candidate.sh > /tmp/readable-booking-previews.jsonl
    node specs/readable-booking-confirmation/verify-previews.mjs /tmp/readable-booking-previews.jsonl
    node scripts/test-whatsapp-reviewed-proposals.mjs

The SQL helper is session-temporary and invoker-scoped. No migration, RPC,
provider proposal registration, sender routing, credentials or live delivery
is changed. The fixture does not replace full installed-schema pgTAP.

## Remaining gates

Coordinate shared manifest/migration claims; add forward-only integration
with canonical cards and exact provider proposal/dispatch gates. Prove
installed schema and existing v4 fallback, one-channel and idempotent
delivery, and exact allowlisted send payloads. Review and register dormant
provider candidates only through authorized release order. Maintain existing
active template until approved readback and controlled activation. If a
candidate is invalid or not approved, preserve the existing eligible path
without truncation, duplication, or historical resend.
