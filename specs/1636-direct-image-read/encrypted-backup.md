# Owner Mac encrypted logical backup, #1636

Free-tier alternative to a managed backup only after owner's explicit
decision. The managed backup route is unchanged. This is a logical database
backup, not physical Supabase backup or PITR. `Vishar-site` is PUBLIC:
no production backup workflow, artifact, customer bytes, key, or receipt
is uploaded to it. No external intermediary or new database role.

## Exact approved direct source

Use same exact reviewed canonical integration SHA for the local backup, restore
and later protected apply. Owner Mac has official PG17 libpq client, pinned
age 1.4.0 (official Darwin arm64 SHA256
`4df1e454ac5385da12332df159e74c1c834cd59aac80dc084d0dcac3a9ce4876`),
FileVault and owner-only age/Ed25519 signing identities stored locally with
0600 permissions. The scripts verify their exact owner-local paths and pinned
age/age-keygen binary digests before asking for the password. Neither key leaves Mac. Use native age classic X25519 public
recipient fingerprint pinned by the owner/operator. Owner enters existing
Postgres database password privately into the actual interactive terminal prompt
from `scripts/private-crm-encrypted-backup.py` (no echo, clipboard, chat,
shell history, password file or reset). Password exists only in process memory
and minimal transient libpq child environment. Direct host exact project,
TLS verification and read-only transaction required. The production database
certificate is issued by Supabase's own CA, not the macOS/system CA set. Use
only the official public [Supabase CA](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt)
linked by the [Supabase verify-full documentation](https://supabase.com/docs/guides/platform/ssl-enforcement)
(and official direct-connection guide). Save it as
`~/Library/Application Support/VisharCRM/EncryptedBackup/supabase-prod-ca-2021.crt`
with owner-only mode 0600. Exact PEM SHA256
`700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7`, X.509
SHA256 fingerprint `807025AD50D4ED219D2C9C7D299C004F824EB00CF7F65AFEF607D07B72E6CAFA`.
The script pins the fixed path/digest before presenting the password, requires
`verify-full` with the exact project hostname, and disables password-file
lookup. A password-free `SELECT 1` must reach the password requirement; only
then is the owner prompted. One read-only `SELECT 1` with the entered password
checks authentication; reject an invalid password without retry or backup.
Report only predefined failure phase and connection category (e.g. TLS,
authentication, migration ledger, dump, receipt), never subprocess text.
Certificate pinning is bound by the existing exact backup-script hash in the
signed receipt; no proof schema or protected gate is relaxed. The synthetic
focused test is `python3 -B scripts/test-private-crm-owner-backup.py`.
Do not use generic VPS CI, public GitHub artifact, or mint a temporary role.

The backup script exports a single consistent PostgreSQL snapshot, verifies
exact 468 ledger head/version hash, reads function manifest and aggregate-only
counts for public, crm_private, auth, storage and migration tables plus
role/extension attributes and memberships from the same snapshot; counts include
all ordinary/partitioned non-system tables, not just selected CRM tables. It streams the complete PG logical custom archive
(no silently excluded schemas/tables) and roles-only SQL without login
passwords into age ciphertext, including the encrypted metadata. Any denied
read aborts, no accepted archive. No raw DB subprocess output or plaintext file.
Signed canonical JSON receipt only after encryption/digest success, with exact
source SHA and reviewed script hashes, restore-signing key never exposed.

Logical DB archive excludes external Storage object bytes, provider settings,
custom role login passwords and the root key that decrypts Supabase Vault
data. Do not retrieve these for this migration. Migration affects only DB
functions; if complete logical archives cannot be restored without relaxing
security, stop. 

## One genuine local restore

Use `scripts/private-crm-local-restore.py` on owner Mac, same clean source
SHA and run directory. Prepare the local Docker runtime and pinned compatible
production PG17.6.1.155 Supabase image
`supabase/postgres@sha256:9c09909e66c4da304b3fa280216670408ed76c7587d6c3887e3ed016cd5993da`
without production credentials. The script checks actual signed receipt,
ciphertext hash/size and source hashes, mounts a dedicated disposable AES-256
encrypted APFS disk image, extracts only inside that volume, checks metadata
and initializes one isolated PostgreSQL instance with Docker network none,
no ports, no application, no providers, no cron/network extensions or logs. Exact pinned
local Docker Desktop Unix socket, verified executable hash and context; never
inherit remote Docker host/context/TLS settings. Read-only container root and
bounded tmpfs, owner-local encrypted data mount only.
The exact local bootstrap role `supabase_admin` is created once; role-only
restore removes only its single duplicate CREATE statement and restores all
other roles/attributes/memberships. Unknown role/extension configuration or
errors fail closed. `pg_restore --exit-on-error --single-transaction` is
required; no --no-owner, --no-acl or blanket error ignoring. Restore must
match actual exact production ledger hash, full function manifest
(owner/ACL/body), aggregate table counts, and role/extension metadata.
Rehash ciphertext after restore; destroy the isolated runtime and temporary
encrypted volume before signing proof. No plaintext or content leaves the
encrypted volume; only durable local ciphertext retained.

Signed receipts and proof use canonical JSON UTF-8 sorted keys without
trailing newline and SSHSIG namespace `vishar-crm-backup-v1`, principal
`vishar-crm-owner`. The owner keeps private signing key on Mac. Pass only
the exact signed metadata payloads/signatures/public key via **protected
environment secrets** for one exact authorized apply; no raw logs,
public repo files or comments. The local-only branch of the gate checks
both signatures, exact script/source identity, project, live ordered ledger,
ciphertext/digest/restore metadata and backup freshness <=36h. No generic
approval flag. If any check fails, stop and keep current production.
No automatic retry or migration application from the backup/restore scripts.
