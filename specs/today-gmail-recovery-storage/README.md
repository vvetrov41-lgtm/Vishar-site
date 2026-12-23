# Today Gmail recovery evidence (offline SQL candidate)

Follow-up to #1572 / #1578. This is a PostgreSQL fixture for the durable
proof boundary, not a migration, OAuth change, production RPC or Today
implementation. Positive reconnect creates a fresh generation by compare-
and-swap. That generation remains unrecovered until a current-scope
successful provider read and a strictly later committed inbox
reconciliation are both recorded. Late, repeated and other-artist
evidence does not clear it. There are no application or service-role grants.

The offline finalizer pairs a bounded, strictly current-binding snapshot with
its success receipt. The evidence recorder accepts only provider reads; a
standalone `inbox_committed` attempt cannot clear recovery or consume the
finalization slot. The finalizer claims the current unreconciled binding with
a row update and holds that lock through snapshot insertion and commit.
Incomplete scans never mark recovered. A verified complete
empty scan may do so; a rejected row or rolled-back outer transaction leaves
neither the staged rows nor the receipt. A retry after rollback publishes the
rows once. A synthetic ownership constraint rejects a row for another artist.
It uses disposable tables, not the production snapshot. The scan
complete bit is an upstream attestation, not a user input.

At canonical integration reference `096eba1da94e`,
`workers/gmail-metadata-snapshot.js` fills the Today input and performs the
snapshot upsert and prune in separate calls; they are not one reconciliation
receipt. Do not stamp success from the API result in one of those calls alone.

A future trusted writer must derive binding generations, artist/integration
and monotonic sequence from the canonical authorization and inbox ingestion
path. Do not let clients assert these values; do not record reconciliation
from a refresh timestamp, a provider list walk, or before the actual inbox
transaction commits. The Today read must still respect authoritative revocation,
optional disable, artist scope and existing manage/reconnect authorization.
The fixture doesn't prove a client reply was ingested or displayed, or establish
production ACLs. No current provider workflow imports this candidate.

Run in a scratch directory by copying these two files together. Install
`@electric-sql/pglite@0.6.2` with no save in that scratch directory, then
run `node candidate.test.mjs`. No project dependency or real database is used.

### Synthetic trusted handoff review regression

The isolated workflow now uses the corrected #1593 coverage model and a separate offline server-side handoff candidate. The adapter stages observations in memory, validates the exact artist/integration/binding/window, requires an independently reconciled receipt for every observation, derives snapshot rows, and checks current scope before and after reconciliation. No caller supplies a completion boolean. A successful finalizer response is not itself proof of a durable transaction: the composed SQL read verifies rollback and exactly-one committed visibility. Duplicate message IDs across listing pages or in reconciliation receipts are rejected. After validating each message receipt, the handoff emits one row per client: the newest received timestamp wins, with ties retaining the first listing position. The SQL primary key is still a backstop against duplicate client rows. The trusted window resolver is synthetic/injected, not an implemented Gmail or Today runtime adapter. Real durable continuation, stable recovery window and authorization remain separate integration work. Do not activate this fixture in production.
