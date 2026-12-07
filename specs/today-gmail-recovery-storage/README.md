# Today Gmail recovery evidence (offline SQL candidate)

Follow-up to #1572 / #1578. This is a PostgreSQL fixture for the durable
proof boundary, not a migration, OAuth change, production RPC or Today
implementation. Positive reconnect creates a fresh generation by compare-
and-swap. That generation remains unrecovered until a current-scope
successful provider read and a strictly later committed inbox
reconciliation are both recorded. Late, repeated and other-artist
evidence does not clear it. There are no application or service-role grants.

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
