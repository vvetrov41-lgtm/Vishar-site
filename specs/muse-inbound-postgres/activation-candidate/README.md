# Gmail activation candidates (not runtime implementation)
These private SQL experiments consolidate #1573 evidence from comments
7633051388, 7633276482 and 7633659464, plus the OAuth lifecycle experiment.
They are executed only on disposable local PostgreSQL against the installed
canonical schema. Each test creates synthetic fixtures and rolls back ALL
objects and rows. Nothing in this directory is a production migration or
a release/activation permission. No credentials, provider traffic or grants.

* Capture health: lease/revision transitions, ambiguity, rollback, artist scope.
* Recovery generations: preserve initial enrollment and per-gap history, stale
  generation rejection, canonical dedup and separate catch-up audit.
* Recovery identity: synthetic authoritative publisher seam; subject and
  version fencing of recovery operations, experimental 256 continuation and
  8 generation limits. These are NOT approved retention settings.
* OAuth lifecycle: existing-route reservation, one-time claim, promotion CAS
  and version-bound revocation under integration lock. Older callback cannot
  replace a later reservation or revoke a newer active generation. Promotion
  replay is safe only while that exact generation remains current.

These are separate experiments, NOT a combined production lifecycle. The
OAuth authority candidate is not yet connected to the identity publisher seam,
actual encrypted KV custody, normal capture, legacy integration writers,
first connection or an authorized operator surface. Its revocation changes
candidate authority only, not the live integration. The SQL does not verify
Google responses. Production requires verified subject with the same token,
immutable version-specific KV keys, durable stage/readback/publish protocol,
a version-authoritative reader for EVERY Gmail path (including booking
fallback), atomic disable/cleanup, explicit bounded reconciliation and
retention, durable health escalation, reviewed rollback/release gates.
A synthetic later-gap update does not authorize cursor reset.
Never execute against a hosted database. No fixture changes are included in
the migration manifest. Passing these tests does not qualify activation.
