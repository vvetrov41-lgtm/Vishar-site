# Minimal contract for the #1643 owner (Gmail OAuth callback)

Status: proposal only. Nothing here changes #1643 or the production database.

## Why the consumer alone cannot close the gap

- The callback writes the token envelope (one KV key per artist) before
  `service_set_gmail_integration`. The database cannot see an envelope write.
- If the RPC fails after the write, the database does not change. A scan that began
  before the write still commits (`generation.test.mjs`, case 1: KNOWN GAP).
- On RPC failure the callback deletes the envelope (`deleteRefreshToken`). The
  previous working credential is lost, the connection stays enabled, and nothing
  raises an alert (case 2).
- A clock comparison between `connected_at` and `identity_verified_at` is not
  reliable: Worker and Postgres clocks, and KV propagation, are not one clock.

## Contract (what the owner of #1643 changes)

1. Callback generates `connect_id` (uuid) per successful exchange and writes it into the
   envelope together with the existing fields.
2. `service_set_gmail_integration` takes `p_connect_id uuid` and stores it in
   `artist_integrations.configuration.connect_id` in the same statement that sets
   `identity_verified_at`.
3. On RPC failure the callback restores the previous envelope value (it keeps it in
   memory before the write). It does not delete. If the restore fails, raise an
   alert instead of continuing silently.
4. Consumer (#1572, after #1643 ships): before a scan, the worker reads `connect_id`
   from the database and from the envelope. Scan only when they are equal; otherwise
   skip the mailbox run and report `connect_pending`. The database rotation already
   fences commits from the previous connection.

## Recovery order (for the owner and the operator)

1. Ship (2) and (3) in #1643, and the consumer check (4) in #1572 in that order.
2. Before enabling, verify on an isolated database that a retried callback with a
   failed RPC leaves `envelope.connect_id == configuration.connect_id` after restore.
3. A connection already in `connect_pending` or with a missing envelope is repaired by
   one reconnect (new `connect_id`). The operator restart (`service_restart_gmail_scan`)
   does not repair a missing credential; it only rebinds an enabled connection.
4. Recovery is marked only by a complete scan of the current generation. Neither the
   callback nor a restart marks it.

## Not in scope here

- Google revocation handling is unchanged (existing disable path).
- No second journal: `connect_id` is one field on the existing configuration.
