# Today integration health: offline acceptance candidate

Refs #1572. Baseline `agent/platform-telegram-self-service` at
`096eba1da94eaec95a28ec4e80e8fdaef60a1b19`. No runtime import, OAuth,
schema change, permission change or provider call.

**Observed source gap.** `IntegrationsPage.tsx` recognizes disabled Gmail
with `permission_revoked`. The Today summary only checks for a stale
`gmail_snapshot`. The effective `crm_private.pulse_summary` at this base
(`20261103150000_today_gmail_activity_and_cancelled_jobs.sql`) computes
freshness from cached refresh / checked timestamps, not authorization. A
recent timestamp alone is therefore no evidence that the connection works.

**Proposed acceptance boundary.** Use separate connection-health and data-
coverage fields. Intentional disable / unconfigured optional sources produce
no warning. Required action outranks cached freshness. Reconnect alone must
not clear the warning: successful provider read and a durable, subsequent
reconciliation must belong to the current connection generation. In the
disposable storage proposal #1582, that binding is an opaque PostgreSQL UUID
and the sequences are non-negative signed BIGINTs. A future authorized SQL
projection must serialize UUIDs in canonical lowercase text and cast sequence
columns to canonical decimal text (not JSON numbers). Compare only exactly
matching generation values and compare sequences losslessly. The older
synthetic fixtures keep their safe integer representations; unsafe numbers,
malformed text, and stale bindings do not clear a warning. Use the recovery checkpoint, not a moving “latest provider read” timestamp: a later
ordinary read should not reopen a resolved incident. Production
implementation must derive them from authoritative server-side evidence and
must not count unrelated client-history activity or a previous generation as
recovery. Where no inbox exists, a current-generation provider read still
applies, but inbox reconciliation does not. Coverage preserves the provider's
fresh/stale status, with missing or unrecognized freshness reported as unknown.

**Next implementation.** Authorize the requested artist on the server before
projection. Do not widen Integrations permissions or reuse a full provider
object. Return only the minimal authorized provider/artist label, health,
coverage and verified last-success time. Route people with permission to the
existing manage flow; repeat the server authorization there. Deduplicate on
authoritative integration/artist keys; don't use an error string as an identity;
keep failed-delivery notices separate. Add actual server denial, cross-artist,
duplicate/out-of-order observation, UI and delayed inbox-history tests before
considering this ready. The offline model proves neither routing/ACL nor
recovery of a real reply. No real incident data is in the fixtures.

Run `node --test specs/today-integration-health/health-candidate.test.mjs`.
