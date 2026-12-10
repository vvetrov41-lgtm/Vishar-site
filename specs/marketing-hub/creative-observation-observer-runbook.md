# M05: dedicated exact-slot observer (read-only)

## Authorization status

**BLOCKED for live use until a separately authorized observation session is
confirmed.** At review head 6ecaa5e1c08a73eb196d8f1017e7c9b628ced89a,
the existing backend-auth release/observe workflow supplies none of the four
pilot inputs. Its ordinary observe path searches supabase_backend_response and
uses the production release credential. Neither that workflow, the private
production observer nor the marketing release workflows establish a dedicated
read/tail grant. No externally approved equivalent was verified in this review.
A CLI script or a green synthetic test is not authorization to run it live.

This PR adds a dedicated entrypoint, not a new live workflow, permission, token,
schedule or automated trigger. Do not use the release token, add repository
secrets or environment variables, change a permission, or dispatch a release
to make it work. No arming, merge or deploy is implied. A new OAuth login is
not inherently required: reuse a separately authorized read/tail session if
its provenance and scope can be established; otherwise the authorized owner
must establish that access in a separate task. Until then, stop before arming.

## Reproduce offline (no network or real credentials)

From the exact reviewed PR checkout, with Node 22 available:

    node scripts/test-observe-creative-pilot.mjs

This invokes the actual dedicated entrypoint orchestration with synthetic
versions and slot, mock GET responses, a fake subprocess and simulated clock.
No real tail, fetch, Git process, config change or local file write is made.
The test checks the exact Wrangler argument vector, all four pins, token
isolation, allowed metadata GETs, terminal outcome filtering, duplicate and
missing evidence, interruption, participant drift and expiry. It does not
exercise Cloudflare authorization or the live tail service.

The existing offline CI command also includes this test. No existing workflow
definition or trigger is changed by the dedicated entrypoint.

## Future authorized observation session (not an instruction to arm now)

Prerequisites, independently checked and recorded in the private change record:

- approved exact source SHA and clean immutable checkout; actual scheduler
  deployed source SHA and reviewed lineage/import closure; installed pinned
  Node/Wrangler dependencies, isolated session HOME and a local output path;
- account-scoped Cloudflare access to GET the listed Worker metadata and
  establish a transient Workers Tail subscription (the subscription itself
  is a control-plane session, not a Worker/configuration write). Verify actual
  permissions by trusted grant metadata; a variable name is not proof. No
  Worker script/settings/deployment/secret edit permission or release token.
  If the necessary read/tail permissions cannot be separated from deployment
  authority, the session is not approved;
- exact already-armed scheduler slot and 100%-active scheduler version,
  producer version and receiver version, from the authorized configuration
  record. This observer cannot arm the slot or change either Worker. It
  requires the ordinary scheduler history switch to remain false;
- private two-ad provisioning provenance and before-slot scoped database
  readback, as specified in the release runbook.

Only in that approved session, the operator injects the following values into
the process environment, not GitHub repository settings or shell history.
Do not paste any credentials into a chat or file.

| Variable | Value / source |
| --- | --- |
| APPROVED_SHA | reviewed observer source SHA |
| DEPLOYED_SOURCE_SHA | actual verified scheduler source SHA |
| CREATIVE_OBSERVATION_EVIDENCE_SLOT | exact armed UTC epoch milliseconds, divisible by 300000 |
| CREATIVE_OBSERVATION_EVIDENCE_VERSION | exact active scheduler version UUID |
| CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION | exact active Meta producer version UUID |
| CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION | exact active CRM receiver version UUID |
| CREATIVE_OBSERVATION_READ_ACCOUNT_ID | authorized Cloudflare account ID |
| CREATIVE_OBSERVATION_READ_TOKEN | separately approved read/tail credential, injected securely |
| CREATIVE_OBSERVATION_SESSION_HOME | isolated existing absolute session directory |
| WRANGLER_LOG_PATH | absolute .log symlink to /dev/null in session directory |

Start 2–10 minutes before the exact slot. The approved session runner invokes
only this entrypoint with a new absolute local evidence file path:

    node scripts/observe-creative-pilot.mjs /private/session/evidence.json

No Git ref push, release/observe workflow invocation, deploy, dry-run deploy,
configuration API mutation, production SQL write, or provider refresh call is
part of this command. The only child command is Node's pinned Wrangler tail
with the exact scheduler version and --search creative_observation_pilot_v1.
The script also checks its checkout with read-only Git commands, discards raw
logs, checks all participant pins before/after, permits only exact metadata
GETs, and writes a new local mode-0600 sanitized evidence file. The child's
environment is allowlisted; no fallback to the release token or inherited
release switches. The script checks the time window again after metadata
preflight. An interrupted or missing capture is not proof of acceptance.

After capture, reconcile the sanitized evidence with privately obtained
read-only per-ad fact counts using creative-observation-pilot-acceptance.mjs.
Exactly two acknowledgements, unchanged scope and positive fresh facts for
both intended ads are still required. If the dedicated authorization, tail
connectivity, exact version, slot or per-ad provenance is unavailable, leave
acceptance blocked. No retry or permanent activation in this runbook.

## Protected GitHub runner candidate

The metadata-only credential verification succeeded on 2026-12-06
([run 47682103209](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47682103209)).
It did not exercise live tail. The separate
`creative-observation-pilot-capture.yml` candidate uses the existing isolated
environment and secret, not the release credential. Review and register the
identical workflow on main before dispatch; the job runs only from canonical
on the exact reviewed SHA after its required push CI and protected approval.
The default-branch registration supplies workflow discovery, not a second
executable source. The canonical job checks registration parity, deployment
lineage and unchanged scheduler import closure before credential access.

Only dispatch after the independent private scope and zero-before-facts
readback, current dedicated token policy verification, and guarded
configuration-only arming with exact participant version pins. The scope
checkbox is an operator attestation, not proof of these prerequisites.
Never enter account/ad/artist IDs or secret values in workflow inputs.
Allow for runner setup and environment approval before the 2–10 minute
capture window: if the time window is missed the observation fails closed.
Do not rearm/retry automatically. No arming, permanent activation,
campaign mutation or data write is performed by this runner.
The only uploaded file is the sanitized evidence JSON. A completed
capture with limited/ambiguous/missing/error outcome fails the job;
even a successful 2/2 capture is not per-ad fact acceptance.
