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

## Isolated sender candidate

The overlapping open #1207 touches the live Worker sender and drain. Its
2026-12-07 review recommends archive without merge because the canonical
implementation superseded it. Coordination comment is on that PR; no
decision to close or modify another owner's work is assumed.

The sender candidate is intentionally held here, not in either live file.
The harness archives the exact checked-out Worker and existing drain tests
into a disposable directory, applies exact-marker changes, and uses only
the existing synthetic fetch mock. No provider HTTP request or credentials.
It deletes the temporary checkout on exit.

    bash specs/readable-booking-confirmation/run-candidate.sh > /tmp/readable-booking-previews.jsonl
    bash specs/readable-booking-confirmation/run-transport-candidate.sh /tmp/readable-booking-previews.jsonl

Admission is restricted to the exact 12 v5 identities, each with its own
arity (5–16), en_GB, Vladimir, valid single-line parameters and the
conservative rendered-byte budget. Unknown variants fail closed. Other
booking/lifecycle identities retain their existing limit and serialization.
The drain validates new payloads before durable send intent and respects the
existing database-provided delivery decision. The mocked allowed flag is
not proof of a provider approval or an installed-schema gate.

Provider references checked 2026-12-11:
- https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components
- https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review
- https://www.twilio.com/docs/content/using-variables-with-content-api

Meta requires ordered positional parameters, examples, non-dangling fixed
text, and rejects excessive variables relative to message length. Twilio
documents a heuristic of at least 2n+1 fixed words. This does not prove
acceptance of 16 parameters in the actual WABA or availability of 12 new
template slots. Submit only through reviewed registration and confirm each
exact definition/status independently. Rejected/unapproved candidates must
not be selected. No bulk live send to test the arity.

## Integration constraint discovered

The current database resolver
`public.service_resolve_whatsapp_booking_card_payload` admits a fixed list
of templates and compares the payload's name with the single
`settings.whatsapp_tattoo_template_name`. Simply registering twelve
templates or extending Worker arities cannot activate this feature safely.
A forward-only migration must retain the existing v4 path and introduce an
artist-scoped opt-in with a cardinality-specific exact-name mapping; select
v5 only on fresh approval for that identity, matching language, provider
template ID, valid current booking snapshot and a bounded exact payload.
Use the same predicate at enqueue and send-time, preserve previously queued
v4 eligibility and revalidate v5 approval/opt-in without changing old
payloads. Do not silently reroute or regenerate an already queued v5 send.
All other card kinds and artists stay on their current routes. Coordinate
the shared manifest and migration ordering before touching them.

## Isolated enqueue and send-time approval integration

    bash specs/readable-booking-confirmation/run-candidate.sh --integration > /tmp/readable-booking-previews.jsonl

The optional integration run uses the exact canonical creator, resolver,
group summary and compact-money function bodies. An exact-marker generator
patches only those functions in an ephemeral synthetic PostgreSQL database.
The temporary opt-in is keyed by artist, exact template identity, integration
key and verified provider ID. It defaults to off. Existing v4 settings stay
unchanged. Fresh approval (strictly less than 24 hours old, not future-dated,
no failed readback) and an unambiguous current route are required at both
enqueue and send resolution. Stored v5 body and parameters must match the
canonical snapshot; the comparison never rewrites them. Opt-out or revocation
holds an existing v5 payload, rather than silently rerouting it as v4.

Coverage: 47 scenarios, including all 12 arities, idempotent creator replay,
queued v4 compatibility after opt-in, approval/identity/route/lease failures
and immutable stored payload checks. The existing 39 parameter scenarios run
in the same harness. The test constructs synthetic outbox leases manually;
it does not exercise the complete installed-schema queue/trigger pipeline.
Fixture tables and dependency functions are deliberately minimal stand-ins,
not production RLS or grants evidence.

Before integration, resolve sender overlap #1207 and migration/manifest
ownership. The real activation design must bind approved provider identity
to the actual WABA and integration credential generation (route key alone
does not establish that a credential rotation preserves the WABA). Confirm
provider readback freshness and claim scheduling for each version. Use
private durable opt-in state with explicit activation, reviewed grants and
a rollback path; no temporary objects in the real migration. No registration,
provider calls, active runtime edits, or production mutations in this slice.

## Provider account and credential generation evidence (isolated)

    node specs/readable-booking-confirmation/test-binding-evidence.mjs

The existing provider binding resolver chooses an encrypted Worker binding
by route key. That key alone does not prove that a rotated binding still
targets the approved WABA and sender. The isolated binding-evidence candidate
reads the binding's WABA ID, phone-number ID and explicit non-secret UUIDv4
credentialGeneration, validates phone membership through the WABA phone
numbers edge, and confirms the unique exact approved template through the
WABA template edge. It returns only identity metadata, never the token or
raw provider response. Incomplete pagination is rejected rather than
following a provider-supplied URL or treating a partial list as absence.
The provider's own documented edges:
- https://www.postman.com/meta/whatsapp-business-platform/request/e9ady51/get-phone-numbers
- https://developers.facebook.com/docs/graph-api/reference/whats-app-business-hsm/

The pre-send comparison requires both persisted opt-in and fresh approval
to agree with the actual selected binding, artist, route, template name,
language, WABA, sender, credential generation and provider template ID.
Invalid, stale, future-dated, failed or revoked evidence fails closed.
47 synthetic scenarios, including wrong WABA/phone/generation, wrong
artist and route, duplicate provider components, partial pages, and
revocation. No Meta account was queried.

Remaining integration work is substantive: provide an authoritative private
evidence store and a compatible backend-only resolver/RPC for the evidence;
record readback with generation/lease ownership, not a second unguarded
write; include the pre-send comparison before durable send intent, and
reuse the same selected binding for serialization. An operator-controlled
credential rotation must create a new generation in every relevant
deployment; merely replacing a token while retaining its generation is
not a proven rotation guard. Prove installed-schema ACL, outbox trigger,
and concurrent revocation/rotation behavior. Do not expose WABA metadata
in CRM-readable configuration. No production credentials or flags changed.

## Focused independent findings and fixes

Dot's scoped reviews on PR #1608 identified incomplete provider inventory
and ambiguous repeated local hours. The v5 proposal maintenance now reads
a bounded complete inventory (up to ten pages, reconstructing the same
Graph endpoint from an opaque cursor, never following the next URL); missing,
repeated or over-limit pagination is an error, never a create permit.
Readback after a successful create must match the returned provider ID and
exactly one BODY and BUTTONS component. The existing legacy inventory path
is unchanged. All requests in the new ten-case test are mocked.

Date formatting now includes both numeric UTC offsets if the endpoint
offsets differ. Autumn repeated-hour, equal-clock-reading and spring-forward
regressions pass; the ordinary single-line dates remain unchanged. The
candidate still rejects an oversized rendered body rather than truncating.
The known absence of v5 approval before enqueue retains an eligible v4 path;
an already queued v5 is never regenerated as v4.
