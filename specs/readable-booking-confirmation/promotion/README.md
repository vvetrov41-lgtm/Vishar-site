# Ready-to-promote integration package

This is the actual migration, Worker wiring and strict access-test patch
tested in an isolated composition, not another standalone prototype.
It is intentionally stored under the existing #1608 claim: do not apply the
shared-path changes before the existing manifest/RPC owners coordinate the
ordered merge. No new PR or infrastructure is required.

- integrated-promotion.patch: exact integration migration (CLI-created),
  dedicated permanent pgTAP test, v5-only resolver evidence call, trusted
  readback scheduler and three explicit backend RPC/ACL entries.
- composed-function-manifest.tsv: generated from the installed ordered
  composition, NOT a drop-in replacement on another base or order.
- evidence.json: exact source heads, migration order and content digests.

The patch passes git apply --check on the source head. The full composition
uses the exact four upstream migration files and eight upstream SQL test
files, plus a union of their explicitly documented ACL additions; it does
not claim that all four full Worker/UI PRs were merged or tested together.
After normal upstream merges and a recorded reservation of shared files,
recheck base/head, apply the patch in the existing PR, regenerate the
manifest from that actual composed DB and compare the hashes. Do not blindly
copy the old combined manifest. Run full exact-head hosted CI and formal
independent review. No migration has been applied to staging or production.

The initially launched disposable stack inherited the default local project
name/ports and demo seed because the CLI migration-new wrapper had not exited.
Its Docker workdir label and migration head confirmed it belonged to this
task; only that stack and its own hanging generator were stopped. The
original direct ACL attempt (6 failures plus an initial time-grid fixture
error) was not a valid suite run: seed rows and missing legacy fixture
preparation. Recreated with unique project ID/ports, seed disabled, verified
zero client/profile rows, then ran the standard ordered pgTAP suite.
312 files / 7905 assertions passed, including the strict ACL inventory and
the permanent 27-assertion v5 test. The 1199-function manifest was identical
before and after the complete suite and across clean installs. SQL lint
reported no errors. Worker modules 81/81, drain 41/41, readback 21/21,
booking-template and scheduler tests passed in the isolated code copy.
The dedicated SQL test covers real claim/record/pin, queue/resolve and
rotation denial. All provider calls mocked. Both disposable stacks removed.

The default-OFF feature is technically integrated in this tested package.
No automatic account/template staging; operator staging and separate Meta
registration/readback and pin-enable are subject to existing release gates.
The private pin/enable function is not granted to API roles. Actual Meta
approval, safe operator lifecycle, final joint Worker composition, formal
independent approval and hosted release/acceptance remain unverified.

## Rollout corrections from Dot review 6306421110

The revised promotion package replaces the earlier tested patch (preserved
in Git history). It now has a separate, default-false enqueue_enabled
switch, independent of the route/template delivery authority. The private
pin operation cannot enroll a booking. The private rollout operation
locks the route, validates the exact generation and epoch, and checks fresh
authority before enabling enrollment. The real creator holds a share lock
on that route through its enqueue transaction. Pause takes the conflicting
exclusive lock, so its count cannot miss a just-created v5 job.

**Authorized release order, after shared migration/CI/review gates:**

1. Deploy and verify the compatible Worker, with both new flags OFF and
   enrollment OFF. Apply the reviewed migrations in the approved order.
2. Separately authorize and register exact templates, stage exact provider
   identities, enable readback, verify actual Meta approval. Pin only the
   reviewed identity and evidence revision. Enrollment remains OFF.
3. Enable the compatible v5 transport Worker and verify its exact active
   version, bindings, both artist boundaries and readiness. The SQL
   primitive cannot attest a Cloudflare deployment; the release operator
   must verify this before the separate owner enrollment operation.
4. Only then enroll v5 with the current generation/epoch and verify the
   authorized end-to-end booking. No retroactive resend.

**Orderly rollback:** pause enrollment first, leave delivery authority,
credentials and compatible transport ON. The owner-only rollout primitive
reports active, dead and unknown v5 job counts and a safe_to_disable_worker
verdict. Existing queued v5 jobs retain their identity and resolve normally;
new bookings use the legacy format. Repeat the pause/readback until active,
dead and unknown counts are all zero. Any dead or uncertain result blocks
automatic disable and requires a separately reviewed owner disposition;
no automatic regeneration, deletion or retry of an ambiguous send. Only
then may the transport flag be disabled or a compatible prior Worker
restored, subject to the release gate. In an emergency revoke authority
without waiting, preserve pending jobs for reviewed disposition, and never
treat an unknown provider result as permission to resend. A plain Worker
flag-off is not a normal rollback: if accidentally disabled, v5 is left
unrecorded under its existing lease, without acknowledgement or consuming
a retry attempt; it can be reclaimed after lease expiry. Do not leave the
feature accidentally paused indefinitely.

Readback now runs after outbound delivery via Cloudflare execution-context
waitUntil, not awaited by the normal response. A single claim per pass
has a 20-second aggregate abort signal, composed with existing per-request
DB timeouts; no execution context means no new readback. This is independent
of normal outbound delivery, not a separate cron or paid resource.

Revised tests: 35/35 permanent pgTAP (including real pre-enrollment v4,
pause/pending, successful completion and unknown-result barrier); 17/17
concurrency fixture setup and 8/8 separate-connection checks, including
actual receipt waiting on pause and choosing v4 after commit, and pause
waiting on an uncommitted v5 receipt. The initial lock-timeout probe was
not sufficient because the receipt handler catches delivery exceptions;
the revised test observes pg_blocking_pids, releases pause, and verifies
the actual template. Full composed SQL 312 files / 7913 assertions passed;
initial run used four old upstream test versions, restored exact previously
tested versions before successful rerun. 1200-function installed manifest
identical before and after suite/concurrency. Worker modules 81/81, drain
41/41, readback 21/21, scheduler and template maintenance passed, including
six nonblocking drain controls and aggregate abort. Test stack stopped
and volumes removed. No provider calls or hosted changes.

Reproduce the additional concurrency proof only on a new disposable
Supabase stack named vishar-1608-rollout with the exact composed migrations,
seed disabled and distinct ports. Run the full pgTAP suite first, then
VISHAR_DISPOSABLE_ROLLOUT_PROOF=yes python3
specs/readable-booking-confirmation/promotion/test-rollout-concurrency-local.py
/path/to/promoted/supabase/tests/407_readable_booking_permanent.sql.
It commits synthetic fixtures in that disposable database; remove the exact
stack and its volumes. Never use a hosted or shared database.

The new package still requires actual shared-file reservation, ordered
merge composition, exact-head CI, independent release review and authorized
Meta registration/activation. The earlier review is not formal approval.

## Current-base promotion candidate (14 December 2026)

This supersedes the earlier **composition evidence**, not the earlier independent
reviews of the historical patch. The protected integration base is
`eaa94d71c8e6a71aaf2feb4a5ca39e93affb7366`. Production read-only migration
ledger: 465 versions, head `20261214090117`. The two unpublished SQL files
were regenerated forward-only using pinned CLI 2.110.0:
`20261214213612` (storage) and `20261214213741` (integration).
They remain proposed slots, not production authorization.

The current base has 1,200 function definitions. Installing the entire current
base plus the two candidate migrations in an isolated local Supabase stack
generated 1,213 definitions: exactly 13 additions, exactly the three intended
replacements (creator, resolver, send admission), no removals. All 1,197 other
hashes matched. In particular the inbound long-text function, manual-confirmation
dispatcher, group anchor, grouped receipt and project schedule/status RPCs
retain their canonical hashes. The full 315-file suite passed 8,049 assertions.
The final focused test, renamed to 411 to avoid #1637's pending 410 prefix,
passed 43/43 (eight additional controls on an actually approved and enrolled
synthetic single v5, no-deposit card rejected with zero WhatsApp payloads).
SQL lint passed; manifest unchanged after testing; no clients remained.
Combined Worker suites passed 81/41/21/62/33 and scheduler controls.
The stack was removed. No provider request or hosted mutation.

The new patch and manifest are for this exact base only. The shared canonical
manifest/RPC/ACL paths remain untouched by the PR until serialized ownership is
confirmed. #1637 is a live claim and its pending migration is earlier than both
proposed slots. If it merges first, regenerate the actual installed manifest
and reconcile the exact composition before promotion. Neither old timestamps,
historical counts, nor the local proof authorize deployment or Meta enrollment.
