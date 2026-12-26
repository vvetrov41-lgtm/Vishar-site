# Owner-only encrypted logical backup, #1636

This is the supported free-tier alternative to a managed backup only after the
owner's explicit decision, with the managed backup route unchanged. A backup
run never applies a migration. It is not a Supabase physical backup or PITR.

## Exact protected source and delivery

Use the existing dispatchable `deploy-private-production-database.yml` from
the immutable reviewed canonical SHA on
`release/private-crm-rc1636-backend-auth-encrypted-backup`. The owner first
attempt sets `backup_only=true`, `deploy=false`,
`image_snapshot_only=false`, the exact approved SHA, phrase `ENCRYPTED_PRIVATE_CRM_BACKUP_ONLY`.
The protected environment must independently hold the exact backup approved
SHA, native age public recipient and its SHA256, and maximum ciphertext bytes established
from current free artifact storage and minute limits. No paid capacity.
Production mutation job is skipped for backup-only, without exception.

The protected runner uses only its existing database password/token, verified
primary session-pooler identity, TLS verification, fixed project and read-only
PG17 connection. All DB archive bytes from a single exported snapshot are
streamed into the encrypted output without plaintext file, log, Docker
logging, or artifact. The archive contains complete PG logical dump (no
silently excluded schemas/tables), roles-only without login passwords,
encrypted function manifest, exact ledger prefix and table-count/role/extension
metadata from the same snapshot; any permission error aborts. Role metadata
dump is separate; exact restored role inventory is required. Only
`database.zip.age` is uploaded to the existing private repository artifact
service, with 1-day retention and a byte cap. A safe metadata receipt (recipient fingerprint only, no raw public key) is
recorded in the exact job log after upload. Download the one artifact directly
to the owner Mac, compare archive and ciphertext digest, and delete the
artifact immediately. If any step fails, delete any uploaded artifact; do not
re-run automatically. Never copy a private decryption identity or database
credential off Mac/its existing custody.

Logical archive covers DB objects/data only. A database backup does not
contain external Storage object bytes, provider settings, custom role login
passwords, or the root key that decrypts Supabase Vault data. Do not retrieve
those keys or storage objects for this migration. The proposed migration
changes only database functions, not those services. If a complete logical
archive cannot be restored without weakening this rule, stop.

## One actual restore on owner Mac

- Verify the public age recipient is the owner Mac identity, check the
  immutable receipt and exact SHA256 of downloaded ciphertext. Verify absence
  of the temporary artifact after deletion. Store the encrypted archive in the
  owner-only local folder; preserve it, not the extracted plaintext.
- Create and mount one dedicated encrypted APFS disk image on FileVault-enabled
  Mac, no network share or sync folder. Decrypt/unzip only into that volume:
  DB files and any error output are encrypted at rest; never print customer
  data or SQL errors into chat, terminal, workflow or application logs.
- Read platform metadata from the encrypted archive locally to preflight
  required roles and extensions before starting PostgreSQL. Use the official
  corresponding production Supabase PG17.6.1.155 runtime pinned to ARM64 image
  `supabase/postgres@sha256:9c09909e66c4da304b3fa280216670408ed76c7587d6c3887e3ed016cd5993da`.
  Do not start the application, expose ports, or give it production credentials.
  One fresh isolated database with Docker networking disabled, container logs
  disabled and data directory bind-mounted inside the encrypted volume.
  Keep cron and any background delivery disabled before import; no provider
  calls or existing database connections. If required extensions cannot be
  initialized safely, stop before actual restore.
- Use role-only SQL with no login passwords, preserving original owners and
  grants. The initial local bootstrap role may already exist: account for its
  single exact CREATE ROLE only after verifying it is the intended local
  bootstrap role, never blanket-ignore errors or drop existing user databases.
  Restore the complete PG custom archive with PG17 `pg_restore --exit-on-error`
  and exact success exit status. Never use --no-owner/--no-acl, schema exclusions
  or ignore-errors to manufacture a manifest match. Any unknown error means
  no proof; freeze rather than repeated attempts.
- Compare restored exact 468 ledger head/version hash, full public/crm_private
  function manifest (body+owner+ACL), all table aggregate counts for public,
  crm_private, auth, storage and supabase_migrations, and role/extension
  metadata with the archive receipt. This is real restore, not just checksum
  or listing; no customer row values leave the encrypted volume. Stop the
  isolated runtime and destroy/detach its disposable encrypted volume, keeping
  only the encrypted backup, machine-readable receipt/proof and signature.

The signed proof is canonical JSON sorted keys, UTF-8 bytes without trailing
newline (UTC timestamps in seconds or milliseconds). It repeats every exact
receipt project/source/run/ciphertext/ledger/schema/aggregate/platform digest,
adds receipt SHA256, completed_at, restore_exit_code=0, isolated=true,
artifact_deleted=true, actual pg_restore_version and exact restore_image.
Sign the exact bytes on Mac with the owner-only Ed25519 signing identity via
OpenSSH SSHSIG namespace `vishar-crm-backup-v1`; public key has no comment and
principal `vishar-crm-owner`. The protected release gate verifies source/run
receipt and signed proof, not a flag or self-reported filename. Only the
same canonical SHA may be used for backup and apply; if changed, stop.
The backup receipt is valid for 36 hours. No subsequent application decision
or activation is implied by backup success.

## Failure

If the job/transfer/restore fails or artifact deletion is not confirmed,
remove the exact backup approval ref/variable, keep migration frozen, report
only the blocker, and preserve safe existing service. No paid fallback,
automatic mutation or migration re-run.
