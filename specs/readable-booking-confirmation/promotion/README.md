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
