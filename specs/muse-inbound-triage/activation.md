# Gmail activation (#1554), follow-up to released #1573

Owner requested activation on 2026-12-14. Existing production release of the
dormant schema is complete (49102097057). Fresh read-only observation:
465 migrations, continuation column present, zero enrolled bindings. Gmail
read/OAuth enabled for both artists, capture flag absent in the sole serving
Gmail Worker version 6ebbf936-d190-4842-8141-c28b04c4e96f.
Do not reopen or replay the completed release.

## First runtime prerequisite: stable account identity at reconnect

Before saving a new credential, the existing OAuth callback now uses the
already requested openid/email and Gmail scopes and fixed provider endpoints
to prove a verified address, stable subject and lossless profile anchor with
the same access token. Keep the existing wrong-mailbox denial. Store only
the SHA-256 domain-separated subject digest in the existing encrypted
credential envelope; never send it to the legacy integration RPC, response,
or logs. Reject a prior readable established digest mismatch and corrupt
prior envelopes without replacing that envelope. A legacy envelope with no
digest has unknown historical identity; it may obtain a newly verified
digest, but is not proof of prior identity or permission to enroll.
No extra OAuth scopes, routes, provider traffic during tests, schema,
runtime flags or new infrastructure.

This is a narrow prerequisite, NOT safe credential generation authority.
The prior KV read can be stale. The existing mutable key, callback
reservation/claim, failure cleanup and invalid_grant revocation still need
a durable generation fence and immutable generation-specific storage.
Do not represent this change as proof of concurrent callback safety.

## Remaining implementation order and acceptance

1. Reuse the deployed database's private enrollment/recovery contract and
   previously validated lifecycle candidate; implement authoritative
   reservation/claim/publish, reader and version-bound revocation with
   explicit legacy migration and ambiguous receipt recovery. No credentials
   in PostgreSQL or logs. Coordinate shared manifest/ACL and migration
   order with active owners. All Gmail credential consumers must use the
   same authority, including discovery, operator, background and booking.
2. Bind normal capture and recovery lease/commit/gap operations to that
   authority and the verified subject. No fallback to email-only identity
   or a stale shared KV record. Prove stale callback/rotation/revoke races
   and legacy writer invalidation. Provide a backend-only explicit
   enrollment and bounded initial inventory/catchup that never jumps to
   a new provider cursor, including a second recovery after later gaps.
3. Coordinate existing #1582 for Today status; never infer recovery from
   metadata freshness alone. Keep separate artist scope and bounded
   retention, capacity and reconciliation. Do not duplicate its work.
4. Use existing protected release paths, exact current base/CI/independent
   review, single release window, preflight and post-deploy readback.
   First enroll one authorized route in recovery/shadow only after the
   generation/recovery contracts are implemented and reviewed. Verify
   backlog and no customer side effects, then permit capture. No Muse
   transfer or auto-response merely because metadata capture is enabled.
   Keep both capture/UI flags off until prerequisites and acceptance pass.

No production activation or enrollment performed by this patch.
