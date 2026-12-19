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

The Worker now supports the exact twelve v5 arities behind a default-OFF
deployment flag and mandatory account-bound resolver evidence. The generic
limit of 10 is unchanged. The existing database cannot activate v5.
Actual Meta approval is not inferred from previews.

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
provider proposal registration, credentials or live delivery is changed.
The fixture does not replace full installed-schema pgTAP.

## Remaining gates

Coordinate shared manifest/migration claims; add forward-only integration
with canonical cards and exact provider proposal/dispatch gates. Prove
installed schema and existing v4 fallback, one-channel and idempotent
delivery, and exact allowlisted send payloads. Review and register dormant
provider candidates only through authorized release order. Maintain existing
active template until approved readback and controlled activation. If a
candidate is invalid or not approved, preserve the existing eligible path
without truncation, duplication, or historical resend.

## Permanent Worker transport (default OFF)

On 2026-12-11 the owner explicitly authorized archival of #1207 without
merge. GitHub readback confirms closed/unmerged; its original branch is
preserved and the fresh scope inventory found no other sender overlap.
The reviewed transport candidate is now integrated into the actual Worker
sender and drain, with the normal Worker test suite exercising it.
The previous isolated patch generator has been retired.

    bash specs/readable-booking-confirmation/run-candidate.sh > /tmp/readable-booking-previews.jsonl
    bash specs/readable-booking-confirmation/run-transport-candidate.sh /tmp/readable-booking-previews.jsonl

The exact 12 identities require en_GB, Vladimir, valid one-line parameters,
5–16 identity-specific parameters, and a rendered UTF-8 byte bound.
The environment flag WHATSAPP_READABLE_BOOKING_V5_ENABLED must equal the
string true (absent by default), and both private resolver approval and
opt-in must match the route, WABA, sender phone ID, credential generation,
exact template identity/language, provider ID, and fresh successful status.
The drain rejects before durable send intent, and the sender checks again.
A lifecycle route cannot dispatch a v5 booking card. Existing legacy
booking and lifecycle serialization remains unchanged. All Graph/RPC calls
in the normal Worker tests are mocked: 24 valid and 264 malformed payloads,
18 drain scenarios, two lifecycle bypass denials, 37 prior test cases.

No current DB resolver returns the required evidence, and no flag is set
in deployment configuration. The permanent SQL migration, trusted evidence
store, and transactionally fenced intent/revocation/credential rotation
are still required. Never enable the flag merely because the Worker tests
pass. Failure before intent follows the existing obsolete-card result;
ensure the future enqueue gate cannot select v5 while its Worker rollout
or evidence path is unavailable.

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
and immutable stored payload checks. The 42 parameter scenarios run
in the same harness. The test constructs synthetic outbox leases manually;
it does not exercise the complete installed-schema queue/trigger pipeline.
Fixture tables and dependency functions are deliberately minimal stand-ins,
not production RLS or grants evidence.

Before SQL integration, resolve migration/manifest
ownership. The sender overlap #1207 has been resolved. The real activation design must bind approved provider identity
to the actual WABA and integration credential generation (route key alone
does not establish that a credential rotation preserves the WABA). Confirm
provider readback freshness and claim scheduling for each version. Use
private durable opt-in state with explicit activation, reviewed grants and
a rollback path; no temporary objects in the real migration. No registration,
provider calls, active runtime edits, or production mutations in this slice.

## Provider account and credential generation evidence

    node specs/readable-booking-confirmation/test-binding-evidence.mjs

The existing provider binding resolver chooses an encrypted Worker binding
by route key. That key alone does not prove that a rotated binding still
targets the approved WABA and sender. The isolated binding-evidence reader
reads the binding's WABA ID, phone-number ID and explicit non-secret UUIDv4
credentialGeneration, validates phone membership through the WABA phone
numbers edge, and confirms the unique exact approved template through the
WABA template edge. It returns only identity metadata, never the token or
raw provider response. Incomplete pagination is rejected rather than
following a provider-supplied URL or treating a partial list as absence.
The provider's own documented edges:
- https://www.postman.com/meta/whatsapp-business-platform/request/e9ady51/get-phone-numbers
- https://developers.facebook.com/docs/graph-api/reference/whats-app-business-hsm/

The integrated pre-send comparison requires both persisted opt-in and fresh approval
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

## Installed-schema formatter and queue proof (2026-12-11)

On exact Worker head 7100055ee2497d90f8e29b28221bac8c1e3c7850,
a disposable local Supabase 2.110.0 stack installed every canonical migration
through 20261206190040. The observed function manifest matched the committed
manifest byte-for-byte. No seed, hosted project link, provider or client data.

    python3 specs/readable-booking-confirmation/build-installed-formatter-proof.py > /tmp/readable-installed-proof.sql

Run the generated SQL ONLY in an isolated, freshly migrated local test DB.
It extends the existing rollback-only 3383 grouped receipt pgTAP fixture
with the actual v5 formatter; the fixture calls the real receipt RPC, real
card generation and trigger, real claim/resolver, and creator replay.
16/16 assertions passed, including existing v4, exact v5 totals/per-date dues,
one actual queue job, lease ownership, and idempotent replay. The fixture
advances only its synthetic job's due time because transaction-stable now()
precedes the trigger's wall-clock next_attempt_at. The original two failed
claim assertions were due to that fixture timing, not a production defect.

An additional blocker is now proven against the actual installed constraint:
booking_card_whatsapp_payloads_body_parameters_check accepts 1–10 parameters,
rejects 11 and 16 (23514). The test copies its expression to a temporary table
without modifying the real payload table. The future forward migration must
replace this check with exact v5 identity-specific arities (5–16), preserving
1–10 for the legacy family, rejecting unknown v5 names, and retaining JSON
array validation. Do not broaden the global limit.

This proves the real canonical formatter/v4 queue and constraint behavior,
not v5 enqueue or provider acceptance. The v5 creator/resolver, authoritative
private approval store, transaction fence, manifest and RPC allow-list are
still pending coordinated migration. Disposable stack stopped and its
volumes removed; no production change.

## Actual-schema v5 receipt, arity and intent proof

The complete rollback-only v5 candidate was tested against a new local
Supabase 2.110.0 stack, canonical migration head 20261206190040. Unlike the
minimal fixture, the actual outbox has no integration_key column. The route
belongs to the linked conversation. Corrected the candidate and its fixture
to require that conversation's open state, artist, client, channel and route
for v5; leave the v4 resolver branch unchanged.

    python3 specs/readable-booking-confirmation/build-installed-v5-proof.py 3 > /tmp/readable-v5-3.sql
    python3 specs/readable-booking-confirmation/build-installed-v5-proof.py 12 > /tmp/readable-v5-12.sql

Execute generated SQL only in an isolated freshly migrated local DB. The
candidate installs its functions and exact arity constraint inside the
existing rollback-only synthetic receipt fixture. Both groups passed 22/22
pgTAP assertions, using real grouped receipt, canonical cards, one triggered
outbox job, real lease and resolver, exact copy, idempotent replay, opt-out,
and deadline-bound intent. Group 12 carries 16 parameters and £11,760 total,
£3,000 deposit, £8,760 outstanding (£730 per session). The first attempt
failed on the nonexistent outbox route column; both passed after the
conversation-route fix. The minimal integration suite now passes 50 cases.

The exact arity CHECK candidate passed 304 isolated PostgreSQL cases:
all lengths 0–17 for all 12 v5 names and four legacy names, wrong language,
unknown v5 identities and non-array JSON. It preserves legacy 1–10 and
does not allow an unknown v5 identity. No shared manifest edited.

Dot's expiry-during-intent finding is addressed at the Worker boundary:
the sender requires the authoritative intent response's exact
readable_approval_deadline, checks approval freshness again before Graph,
and reports whatsapp_readable_preflight_refused for a definite local
denial. A legacy bare proceed=true cannot permit v5. The 41-case normal
Worker drain suite includes clock crossing, absent/mismatched deadline,
and lost acknowledgement. No Graph requests in those denied cases.
The SQL proof rechecks current approval before writing intent, checks
wall-clock expiry, returns the deadline, and refuses repeated intent.
The temporary opt-in cannot establish cross-connection revocation/rotation
locking. A permanent private, generation-bound authority, version/lease
fencing, and concurrent tests remain necessary. A lost acknowledgement
still uses conservative unknown-send handling rather than risking a duplicate;
the new error code is distinct when the acknowledgement is recorded.
No claim of actual provider approval, deployment or production acceptance.

After both rollback-only executions the installed canonical function manifest
matched the committed baseline byte-for-byte. The disposable stack was
stopped and its volumes removed.

## Dormant private authority storage and concurrent readback

Migration 20261211195532 (CLI-created) adds only two empty private tables,
with RLS and explicit denial of all API-role table privileges. No function
manifest change, no active settings, no grants, no provider registration.
Route authority defaults off, is scoped to Vladimir and the existing exact
WhatsApp route; template authority records a snapshot of route, account,
phone, generation, epoch, pinned/observed template IDs and readback lease.
Removing the owning integration cascades only this private metadata; it does
not block the existing account-deletion lifecycle. New rows and expiry
constraints passed 17/17 pgTAP assertions in the networkless exact-table
fixture and again on the complete local Supabase 2.110.0 migration chain.

Corrected build-intent-candidate.py to patch the *installed* function rather
than replace the old November 6 body, preserving the November 25 review
request guard. Both actual-schema v5 grouped proof variants passed 22/22
after the patch, with the original guard present and baseline ACL/definitions
unchanged after rollback. The first generated patch had a parentheses error;
corrected before the successful test, no production impact.

authority-readback-candidate.sql contains three private, invoker-scoped,
non-granted candidate writers. These are not yet in the migration chain.
Every writer locks route then template; exact account identity, generation,
epoch and unexpired one-time claim fence the record operation. Revocation
advances epoch and disables authority; rotation cannot silently refresh old
evidence. A successful provider readback cannot enable or pin a template.
A failed readback clears approval evidence. No credential or token is stored.

The 21-case test-authority-readback-local.py proof used the complete local
schema with committed synthetic rows and two independent DB connections.
Actual lock-timeout probes showed competing claim and stale readback cannot
bypass the locked route. After commit, stale claim/epoch/generation rejected;
fresh readback succeeds once, expiry/replacement and failure reject stale
results. To reproduce, use ONLY a newly created disposable stack named
vishar-1608-storage-installed, install the candidate SQL in its local DB, then
run VISHAR_DISPOSABLE_AUTHORITY_PROOF=yes python3
specs/readable-booking-confirmation/test-authority-readback-local.py.
Never run on a shared or hosted database. Stop that exact disposable stack
with volume cleanup after the proof.

The observed manifest differed from canonical only by the three disposable
candidate functions, not any existing function. No shared manifest edited.
Remaining: coordinate migration order and manifest/allow-list claims,
promote the private writers, provide gated trusted readback RPC/envelope,
pin and enable through separate authorized lifecycle, connect permanent
authority to enqueue/resolver/intent with real concurrent intent versus
revocation and account rotation proof. Provider approval and deployment
remain outstanding. All new functionality remains disabled.

## Authority revision fence (Dot recheck)

The independent scoped recheck of d2374f8 confirmed expiry handling but
identified same-deadline authority changes. The Worker now requires the
intent receipt's exact artist/route/template/language/WABA/phone/generation/
provider-ID/epoch/evidence-revision identity as well as the exact deadline.
Epoch is a decimal string (no JS integer precision loss). Each successful
approved readback stores its consumed one-time claim UUID as evidence
revision; failed or superseded evidence has no revision. Missing or changed
authority receipt is a definite local refusal, with no Graph call.

The unmerged dormant storage DDL now requires evidence_revision on APPROVED.
No additional table access or runtime grants. The existing storage migration
has not been released; shared function manifest and RPC allow-list remain
unchanged.

authority-snapshot-candidate.sql and build-permanent-v5-proof.py connect the
real persistent private tables to the existing receipt, creator, queue,
lease, resolver candidate and installed send-intent function in a disposable
local schema. The actual intent locks route then template and returns the
snapshot it checked; the existing review guard remains. The candidate
resolver wrapper is private and not yet wired as a production API. Real
enablement and its authorized writer remain unimplemented.

Local setup passed 14/14 pgTAP assertions for three sessions. Separate
connections then passed 14 revision/intent checks: revocation lock blocks
actual intent without a durable marker; a new valid readback with the exact
same timestamp carries a new claim/revision; real SQL receipt matches the
new resolver snapshot and not the old one in the exact Worker contract;
one durable intent, repeated intent remains unknown, one queue job. The
synthetic timestamp was aligned only to reproduce the reviewer's boundary.
No Graph call. No claim of physical provider-call serialization after the
intent transaction commits.

Reproduction ONLY in a new isolated Supabase stack named
vishar-1608-revision, with all canonical migrations and the unmerged storage
migration, never a hosted DB. Generate with VISHAR_DISPOSABLE_REVISION_PROOF=yes
python3 specs/readable-booking-confirmation/build-permanent-v5-proof.py 3.
The generated SQL commits synthetic data and requires the session setting
vishar.disposable_revision_proof=yes; missing setting was tested and refused.
Apply the generated SQL only to that disposable DB, install
authority-readback-candidate.sql, then run with
VISHAR_DISPOSABLE_REVISION_PROOF=yes python3
specs/readable-booking-confirmation/test-permanent-v5-revision-local.py.
Destroy only that stack and its volumes. The tested stack was stopped and
removed. Guard was added after the successful proof and its negative path
checked separately.

Permanent production migration, resolver evidence API, trusted readback
wiring, pin/enable lifecycle, ordered shared manifest/RPC integration,
qualified independent review and Meta approval remain gated.

## Fenced Worker readback path

The Worker module now exposes a separate default-OFF
maintainReadableBookingEvidence function. It uses the intended new
service_claim_readable_booking_evidence and service_record_readable_booking_evidence
RPC contract through the existing strict Supabase client, not a bypass.
These RPC names are deliberately NOT yet allowed or installed; no scheduler
calls this function. The pre-existing proposal maintenance refuses all
readable v5 identities before any Graph or old record operation.
Legacy proposal maintenance and existing templates retain their old behavior.

The new readback uses the exact claimed artist, environment route, WABA,
phone number, generation, epoch, one-time claim and expiry. It checks phone
membership and template contract with bounded cursor pagination (10 pages
of at most 100 each per edge, never follow provider URLs). It does not
submit a template or enable delivery. Only metadata and a bounded safe
failure code are returned once to the authority record RPC. The DB must
perform the final claim/epoch/expiry check under its existing lock protocol;
a lost acknowledgement is not retried, and a false result is stale.
Separate authorized template creation and activation remain necessary.

21 mocked readback scenarios plus legacy v5 exclusion passed, including
later pages, duplicate/malformed/incomplete inventories, missing template,
wrong phone/generation/artist, expired claim, stale or lost record, and
disabled flag. Earlier legacy-path v5 create mocks were intentionally
replaced: that path is now forbidden. No real Meta calls and no claim of
provider approval.
