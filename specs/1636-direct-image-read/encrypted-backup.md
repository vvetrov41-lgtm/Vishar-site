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
exact pinned ledger head/version hash (468 before the image apply, 469 before the check-in apply, 470 at `20261223102841` before the ordered attention/image apply, 473 before the GEO stage, 481 before Day21, 482 at `20261228100000` before the three-file Clef/goals/paid batch, 485 at `20261228180000` before Day30, now 486 at `20261228210000` before private arrival guide install; previous stages remain immutable), reads function manifest and aggregate-only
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

## One-time protected VPS transport (only by separate owner decision)

If the owner cannot authenticate from Mac, do not reset/copy the DB password.
The already existing protected `crm-production` GitHub environment has the DB
credential. With separate approval for the owner's existing private VPS, the
same protected database workflow may be manually dispatched from the exact
`release/private-crm-rc1636-backend-auth-image-backup` ref, `backup_only=true`,
`deploy=false`, `image_snapshot_only=false`, phrase `BACKUP_PRIVATE_CRM_VPS_ONLY`.
Only the owner, first attempt, exact reviewed canonical source/green ordinary CI
and explicit one-use `CRM_PRODUCTION_VPS_BACKUP_ENABLED=true` and
`CRM_PRODUCTION_VPS_BACKUP_APPROVED_SHA=<exact SHA>` admit the backup job. The
production-database job is skipped. Do not broaden the existing environment
branch policy, create a public artifact, or dispatch from a PR or push.
Use only included hosted Linux CI and the existing VPS (zero new costs).

**Before activation:** use the existing owner-authenticated strict SSH host
pin, check available disk/sshd config and actual Ed25519 host key. Confirm the
exact existing Supabase *session* pooler host from the authorized dashboard or
existing linked configuration (project-qualified user, port 5432, not 6543).
The runner uses `scripts/prepare-private-crm-backup-tools.sh` on Ubuntu 24.04
(noble): the official signed PostgreSQL Apt repository (noble-pgdg) supplies
PG17, with exact armored key SHA256
`0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76` and primary
fingerprint `B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8`, repository-scoped
Signed-By and strict signature enforcement. Install only the selected PG17 client
package and dependencies; verify psql/pg_dump/pg_dumpall 17.x executable versions.
The path-filtered `Private CRM backup tools validation` workflow runs the same
script on Ubuntu 24.04 with no protected environment or credentials; its actual
exact-head success is mandatory before the backup-only job. Pinned Linux age
1.4.0 and public Supabase CA are verified by the same public tools script, before
secrets are loaded. The
only secret-bearing step uses the existing DB password for a read-only snapshot;
SSH and age children receive no DB password. The backup ZIP is streamed directly
through age to SSH, no plaintext file, no output/log of database rows, receipts,
addresses or credentials. No public artifact or provider mutation.

**Owner-controlled one-use receiver:** generate a random 32-lowercase-hex nonce
and one ephemeral Ed25519 SSH key (NOT the existing owner signing key). Use a
new unprivileged account `crmback<first 12 nonce chars>` on the already approved
SSH server, password locked, no sudo, no other keys/auth routes. A real system
shell is needed for sshd's forced command; deny interactive use by the key's
`restrict,command="..."` options. Root owns its home/.ssh/authorized_keys, so the
account cannot add keys. Public authorized_keys may be root-owned/readable only
as needed by sshd. Check actual sshd effective config, alternative key providers
and key restrictions; do not edit global SSH config. Add expiry-time option if
supported by the existing sshd. Install the exact source bytes of
`scripts/private-crm-vps-backup-receiver.py` at
`/usr/local/libexec/vishar-crm-vps-backup-receiver.py` root-owned 0755. Root owns
`/srv/vishar-crm-backup` and its nonce child (both 0711), with one `incoming`
child 0700 owned only by the temporary account. The exact forced command is
`/usr/bin/python3 -I /usr/local/libexec/vishar-crm-vps-backup-receiver.py`
with static `--nonce`, `--expires-epoch` (no more than one hour ahead),
`--max-bytes` (at most 2 GiB; size selected within disk and restore scope),
`--upload-key-sha256`, `--host-key-sha256` (SHA256 of decoded OpenSSH Ed25519
public key blobs, hex). Never interpolate a remote command/argument. The receiver
accepts only binary age ciphertext, consumes an exclusive lock before reading,
never overwrites, enforces cap and deadline (at most 30 min), and creates exact
ciphertext and canonical private receiver receipt only on complete EOF. No shell,
PTY, forwarding, read/list/download, public service or persistent daemon.

One-use transfer environment secrets: `CRM_PRODUCTION_VPS_BACKUP_NONCE`,
`CRM_PRODUCTION_VPS_BACKUP_DB_HOST`, `CRM_PRODUCTION_VPS_BACKUP_RECIPIENT`,
`CRM_PRODUCTION_VPS_BACKUP_RECIPIENT_SHA256`, `CRM_PRODUCTION_VPS_BACKUP_SSH_HOST`,
`CRM_PRODUCTION_VPS_BACKUP_SSH_USER`, `CRM_PRODUCTION_VPS_BACKUP_SSH_KEY`,
`CRM_PRODUCTION_VPS_BACKUP_KNOWN_HOSTS`; pinned key selections
`CRM_PRODUCTION_IMAGE_BACKUP_UPLOAD_KEY_SHA256` and
`CRM_PRODUCTION_IMAGE_BACKUP_VPS_HOST_KEY_SHA256`. Only the ephemeral upload
private key is temporarily in the protected environment; never transfer the DB
password, age identity, owner signing key, or existing administrator SSH key.
Do not write values into workflow arguments/logs. The runner receives only the
exact known_hosts Ed25519 line and uses StrictHostKeyChecking, no alternative
host/user/key/password/forwarding. Abort without retry if any stage fails.

**Download, revoke, restore:** once the actual owner dispatch succeeds and the
production job is skipped, the operator uses the already authorized owner SSH
session, strict pinned host, to download only `database.zip.age` and
`receiver-receipt.json` into the owner-private Mac `backups/<nonce>` directory
(0700, files 0600). Compare complete ciphertext bytes/hash to sidecar. Do not
read plaintext or client records. Immediately remove incoming ciphertext,
sidecar, temporary account/key and dedicated nonce directory, verify absence,
and remove temporary protected transfer secrets/disable backup kill switch;
remove the temporary backup release ref after proof/when appropriate. If the
run fails or expires, remove partial output and revoke the key, never reuse it.
Keep only the selected transport fingerprint seals required for the separate
protected apply, never a live upload key. Record receiver deletion readback.
Write owner-local canonical mode0600 `transport-expected.json` only after
verified deletion, exact keys: version=1, transfer_nonce, source_sha,
backup_workflow_run_id (decimal string), upload_key_fingerprint_sha256,
vps_host_key_sha256, vps_deleted=true. No secret or public record.

Invoke the same owner Mac `private-crm-local-restore.py` with `--vps-transfer`
and same exact source/age identity/owner signing key/run directory as the direct
route. It authenticates transport metadata and successful GitHub owner
workflow/attempt/step, skipped mutation and zero artifacts. All database
plaintext is decrypted only inside the disposable encrypted APFS volume; exact
same isolated PG17 restore, ledger/manifest/aggregate/platform checks. Runner
metadata inside ciphertext and receiver receipt are canonical hashes, bound to
nonce/source/workflow/host/upload-key/ciphertext metadata. Both final backup
receipt and restore proof are signed by the existing owner key only after
actual successful restore and cleanup. No remote signing key. The protected
`vps-logical` gate independently rechecks the actual run and exact selected
nonce/workflow ID/host key/upload key, both signatures, script pins and current
production ledger. All proof metadata is delivered only via the existing
protected env secrets; managed/local modes unchanged. No approval of a DB
migration is inferred from successful backup. If any check fails, stop.

### Owner-only read-only connection diagnostic

When the transfer stops at the snapshot stage, the same protected backup ref may
be manually dispatched once with `backup_probe_only=true`, `backup_only=false`,
`deploy=false`, `image_snapshot_only=false`, exact approved canonical SHA and
`PROBE_PRIVATE_CRM_CONNECTION_ONLY`. The production mutation and archive-transfer
steps cannot run. Existing owner/attempt/ref, protected approval and exact CI
checks remain required. Only the existing database password is provided to the
probe; no transfer credentials, VPS destination, archive, or age tooling are
involved. The exact signed PG17 client and pinned official CA are prepared first.
The probe makes one verify-full session-pooler connection using the same startup
options and read-only repeatable-read snapshot checks as transfer; only fixed
categorical phase/result labels can reach logs. No client records, snapshot
identifier, driver errors, role names or connection values are printed. Backend
SSL remains a required independent check, even when the client TLS handshake
has verified the pooler's certificate. Any failure stays closed; it does not
approve a retry, a backup receipt, or a migration.

The pinned Supabase ARM64 PostgreSQL image uses the Nix profile at
`/nix/var/nix/profiles/default/bin/`, not Ubuntu's `/usr/lib/postgresql/17/bin`.
Restore preflight verifies all five exact PG17 binaries and the `postgres` role
in a network-isolated, no-data container before opening the ciphertext. Restore
still uses the same pinned image, exact source-bound receipt, encrypted APFS
volume and post-restore metadata; only fixed failure phase labels are emitted.
A prior source-bound encrypted archive is retained, never relabeled as a newer
source or accepted as a restore proof without its exact reviewed contract.

Docker Desktop cannot reliably bind a nested encrypted APFS volume. The host
archive still decrypts only inside its private encrypted APFS workspace, but
PostgreSQL PGDATA is a bounded 1 GiB RAM tmpfs, not any Docker disk or host bind.
The pinned image generates its local Vault bootstrap key only in a 1 MiB private
RAM tmpfs. The 2 GiB container has equal memory/swap limits, and actual Linux
cgroup swap limit zero plus all four tmpfs mounts are verified before streaming
archive/role SQL via stdin. Root filesystem remains read-only, network disabled,
no persistent volume or container log. Source-bound receipts and verification
criteria remain unchanged; the original provider key is not exported or tested
for secret decryption by this structural logical-restore proof.
