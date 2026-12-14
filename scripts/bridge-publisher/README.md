# Bridge artifact publisher: dormant route contract

This is a candidate for the isolated publisher, not route admission. No production operation, no candidate execution, no private repository material or secrets are included here.

The ARM authority must independently verify the exact canonical source commit/tree, CI workflow/run/job/attempt and current independent review; verify the exact archive bytes and its contents; pin the trusted publisher workflow identity and the independently enrolled Ed25519 public key fingerprint; verify the private recipient, retention lock and budget. It signs the compact JSON.stringify serialization without duplicate keys of a short-lived permit only after those checks. The candidate cannot choose the trust context or sign its own permit. The caller must get the context from authenticated provider/ARM evidence, not workflow input or repository variables alone. The code deliberately has no CLI entrypoint which could assert those facts itself.

The existing isolated environment and R2 bucket are prerequisites, not proof of independent authorization. The dedicated publisher ref must be protected and approved before secrets are inserted. The route must use a separately scoped bucket-item identity, never CRM credentials. No private source, archive, raw logs or bearer URLs may be placed in public Actions artifacts or output. The storage lock must be verified by the trusted authority before issuing permits; the publisher must not be granted bucket administration. A separate private build/transfer mechanism is still required; the historical archive is not canonical evidence.

A permit binds source repository ID, commit, tree, workflow SHA, CI run/job/attempt, publisher repository ID, ref, workflow SHA, run/job/attempt, recipient account/bucket, archive byte count/hash and a <=10 minute validity window (epoch milliseconds). The deterministic reservation key uses the source CI tuple, not a user-supplied nonce; an atomic conditional PUT creates it before publication. All failures/ambiguous writes stop without automatic retry. The archive is read back and checked for exact SHA-256. The R2 lock protects the two objects for 30 days; no automatic cleanup is configured. An operator must reconcile expired reservations before any new attempt. A successful publication is not deployment authorization.

The actual S3 adapter requires a separately provisioned bucket-scoped credential (short-lived session credentials supported) and a pinned trusted AWS CLI. Live conditional-write concurrency, independent issuer, private transfer, current provider proof adapter, protected ref and scoped credential enrollment remain outstanding. No live workflow uses this code. The workflow stays hard-disabled for publication until independent review and ARM admission; do not flip the lock solely to exercise it.

Run offline synthetic tests with Node 22: `node --test scripts/bridge-publisher/*.test.mjs`. The tests do not use networks or real credentials.


The read-only provider adapter observe-source.mjs compares exact private repository, current main, merged PR and reviewed tree, CI workflow/blob/run/attempt/job and review records, then re-reads main and attempt. It returns observations only: a GitHub review record does not prove independent actor identity, artifact count does not prove the producer, and expectedWorkerSha256 is the input expectation (not a digest extracted by this adapter). Source records matching never authorizes a write. A trusted caller must supply authenticated GET transport and independently verify native review identity and artifact bytes/producer. No private data is committed; the public CI uses fixtures only.

The dormant `github-evidence.mjs` port connects this observer to GitHub REST metadata only. Its trusted caller supplies the configured repository and an installation access token already scoped to that repository; the port restricts reads to the exact planned records, does not follow redirects, and does not retrieve an archive or turn evidence into authority. No token-minting job, secret enrollment, or production caller is enabled by this port.

The dormant `verify-proof-archive.mjs` verifies the canonical source CI proof format without extracting or executing files. It bounds compressed and decompressed bytes to 256 KiB, requires exactly the three regular flat members, checks tar framing/checksums/padding, compares the outer and two inner byte digests/sizes to independently pinned evidence, and binds the exact proof JSON bytes to source head, run and attempt. It rejects extra, linked or extended members, wrong metadata and ambiguous archives. The source proof JSON does not carry job, tree, workflow, recipient or producer identity: the independent authority must authenticate those through separate provider records. The function returns only `archive_bytes_match`, `authorized:false`, `producerVerified:false`. Neither the caller's expected digests nor a matching archive establishes that the archive was built by protected CI. There is no signer, trusted-context constructor, CLI entrypoint or live caller. Tests use synthetic data, including a GNU tar fixture generated with the current canonical proof command; no private source or credential is embedded.

## Synthetic issuer boundary model (test-only)

`arm-authority-boundary.test.mjs` is a fixed-fixture model, not an issuer implementation. It has no exported signer, environment inputs, network transport, live account ID, or persistent key. Tests generate nonextractable ephemeral Ed25519 keys and compare signed bytes with the existing consumer. An on-disk disposable SQLite primary key reserves the canonical source tuple before signing; revocation before or during asynchronous signing suppresses a response and burns the reservation, including across rotation/reopen. Lost responses cannot issue again. Separate fixture keys fail the pinned-key check. The modeled observations and identities are deliberately synthetic and cannot attest to an independent provider, Cloudflare Durable Object execution, or a real controller. The model does not claim to revoke permits already delivered: a real consumer must independently obtain current route/key/revocation state before publication, and the deployed route needs a tested in-flight revocation policy. No production signer or trusted-context constructor is introduced.

Before any live signer enrollment: prove owner-only management (including OAuth and dashboard access), authenticate source CI/artifact and reviewer identity independently, bind actual publisher OIDC and registry state, define key lifecycle and audit, verify zero-cost isolated hosting and rollback, and obtain applicable independent review and one-time resource/route approval. Keep the publisher hard lock.

### Optional local workerd experiment

`manual/run-arm-workerd.mjs` uses the pinned Miniflare 5.20261201.0-beta and workerd 1.20261201.1 from the existing Bridge lock, installed separately in an isolated directory. The runner checks the expected lock entries and installed versions; it does not install packages. Invoke with Node 22 and the absolute directory containing those dependencies and their lock file, from an environment without provider credentials. The worker binds loopback only, disables telemetry and dev registry, uses fixed synthetic RPC inputs, and removes its disposable persistence directory. It is **never deployable as an authority**: the fixture endpoints are deliberately unauthenticated, and all observations/keys are synthetic. No default CI, production route, network provider, or credential is wired. Miniflare 5 requires explicit `resourcePersistencePath`; the V4 conversion alone did not preserve reservations between instances. The experiment tests workerd SQLite transaction semantics, runtime disposal/reopen, concurrent reservation, lost responses and modeled revoke/rotation, not hosted Cloudflare behavior, genuine key rotation, actual crash recovery, or revocation of already delivered permits.

The bounded `verify-proof-zip.mjs` verifies an independently pinned GitHub artifact ZIP digest and byte length, then checks a single exact canonical TAR member using `verify-proof-archive.mjs`. It accepts a narrow stored/deflate profile with optional signed data descriptor, no ZIP64/extra fields/comments, no paths/links and strict local/central metadata, CRC and bounded decompression. Unsupported provider formats fail closed. This is synthetic offline evidence only; the actual private Actions ZIP format, authoritative artifact ID, producer, access and transfer remain unverified. It does not extract, download, authorize or publish. The historical `bridge6.tar.gz` is deliberately not accepted.

The publication entrypoint requires the frozen adapter returned by its own module's `r2Store` factory. The module-private destination registration must match the account and bucket taken from the verified signed permit before any claim PUT, archive PUT or readback. Arbitrary adapter objects, clones and proxies are refused. This binds configured endpoint/bucket and immutable adapter methods; it does not independently authenticate the AWS executable, credential issuance or actual provider destination, which remain runner enrollment prerequisites. Publication tests use a local file-backed synthetic CLI executable; mismatched destination and unregistered adapters make zero subprocess calls. No live workflow is enabled.

Publication checks the clock before admission and again after a confirmed create-only claim. An unavailable, non-integer or regressing clock fails closed; a spent claim is not retried. This checks the local observed time before the next write, not an independent time service or provider-side enforcement of expiry during transport.

### Owner-controlled writer composition (dormant)
The temporary-session module is a trusted-process dependency, not an issuer or
an HTTP service. Once the separate authority has independently admitted the
exact source, producer, review and durable one-use reservation, the trusted
writer can invoke `publishWithSession` with its enrolled bucket-scoped parent,
pinned AWS CLI and authenticated current-authority reader. Only the two exact
artifact keys receive PutObject/GetObject session credentials (no list/delete);
the lease is at most 180 seconds and ends no later than the signed permit. The
parent stays in the independently controlled process; the S3 subprocess sees
only the derived session. The existing create-only claim and archive readback
remain unchanged. The wrapper refuses absent authority, invalid configuration
and expired or regressing clocks. It never returns credentials. Neither the
wrapper nor the offline fixture establishes a live authority, enrollment,
provider-side lock or deployment admission. No new release workflow is enabled.

The new independently owned R2 account uses a different recipient from historical
provider experiments. Use only its enrolled configuration and current lock
evidence. Do not infer protection or successful temporary sessions from an
ordinary read-only probe. No permanent parent credential belongs on the shared
Mac, in GitHub variables or in agent conversations.

### Native R2 binding transport for the owner-managed Worker
An owner-managed Cloudflare Worker with a SQLite Durable Object can host the
same authority and writer without any S3 parent or temporary keys. The
`r2BindingStore` adapter reuses the existing signed-permit/current-authority
publication core, enforces the same object-name bounds and uses the binding's
conditional PutObject and bounded readback. It does not expose delete/list.
Cloudflare injects a bucket-wide capability, so code deployment and the actual
binding/account must be independently controlled and verified before use; a
binding is not an object-scoped credential. The previous S3 transport remains
available for a separately admitted Node runner, not a second live route.
Cloudflare Workers cannot execute the AWS CLI via child_process. This adapter
is not an HTTP entrypoint, issuer, authenticated producer or Durable Object
deployment. Existing hard locks remain; no public endpoint or resource created.

### Durable owner writer host (not admitted)
`authority-worker.mjs` and `authority-writer.mjs` compose the existing
publication core with the native bucket binding and a single named SQLite DO.
The host denies HTTP requests and refuses all writes unless the owner-controlled
deployment, exact singleton, account, issuer key and epoch have been enrolled
and the authenticated `ARM_EVIDENCE.observePublication` port is available.
The latter is an integration prerequisite, NOT an implemented provider or a
claim that an independent issuer exists. No candidate supplies its own trust
flags. The ledger durably spends the exact source and permit before any R2
write, then records verified storage only after exact readback. Unknown results
and revocation after reservation remain spent across process restarts.
The phase-specific current-authority check cannot cancel an already in-flight
provider PUT. `authority-deployment-plan.json` is a disabled resource plan,
not a deploy command. Do not deploy it or activate a public/agent-facing caller
until the evidence port, owner-controlled singleton access, actual provider
binding and first-registration route have been independently admitted.

### Independent review gate in the owner writer
`authority-evidence.mjs` wires the exact verification-only Engineering #53
attestation implementation (commit 655194ec80dc73a84ea0481da92a723567f88c1f,
blob 3382e0091619dbe6fc418fc0aee183a942918162) into the dormant Worker.
It requires a separately enrolled registry digest and exact repository,
validates the independent signed review against the trusted session snapshot,
and directly refreshes exact GitHub source/CI/review metadata using the
owner-controlled App installation read token. It refuses changed source,
invalid signature, self-review, revoked/stale registry and missing upstream
issuer or producer evidence. The token and review contents are not returned.
This is a draft dependency, not evidence of an enrolled review signer.
The upstream owner evidence port still must independently establish producer
provenance, signed permit issuance, current grant, privacy and budget.
No external service, signer, secret, or public caller is provisioned by
this change. Retain ARM_ROUTE_ACTIVE=false until actual enrollment and
independent approval. Coordinate verifier changes with the #53 owner;
do not fork its attestation protocol.

### Exact dormant host boot in local workerd
Run `node scripts/bridge-publisher/manual/run-owner-host-workerd.mjs <isolated-pinned-runtime-deps>`.
The script verifies the existing pinned Miniflare/workerd lock entries and
loads the seven explicit production modules as ESM (no bundler guessing).
It binds a local empty R2 bucket and SQLite DO, with route activation false.
The actual Worker returns 404 on HTTP, and both the canonical and unrelated
DO instances return route_not_enrolled; the bucket remains empty.
The runner uses a temporary persistence directory and disposes it. This is
local runtime compatibility evidence only: no hosted resources, live issuer,
actual provider authorization, signing, release or credential enrollment.

### Owner issuer key custody
The canonical ArmAuthority DO now has an internal issuerPublicIdentity RPC.
It does not sign release permits or reviewer attestations and is not an HTTP
endpoint. The inactive, explicitly bootstrapped owner deployment may generate
one Ed25519 identity, wrap the temporary PKCS#8 key with AES-256-GCM using
the owner-managed ARM_ISSUER_WRAP_KEY Worker secret, and store only ciphertext,
IV and public SPKI in its SQLite-backed KV. All subsequent imports are
non-extractable and verify a fresh challenge against the stored public half.
No private key or wrapping secret is returned or logged. Only the public
identity and fingerprint leave the custody function. Concurrent bootstrap
or restart cannot rotate an existing identity. Wrong secret fails closed.
Disable ARM_KEY_BOOTSTRAP immediately after confirmed enrollment.
The original non-extractable CryptoKey storage attempt was rejected by
actual workerd with DataCloneError; the wrapped format is verified in the
pinned local runtime, including restart and a wrong secret. Local fixtures
are disposable and never constitute the real ARM issuer identity.
The actual owner secret must be generated and retained on the independently
controlled owner side. No working-agent Mac/GitHub runner custody.
The authenticated native reviewer observer, independent review-signing
registry, private producer evidence and permit-issuance integration still
gate activation. No owner key or Cloudflare resource has been created here.

### Deployment-review follow-up (Antigravity, disabled first install)
The Worker now imports publish-core.mjs without the Node-only CLI module.
The legacy Node publish.mjs facade retains the CLI adapter and a separate
private registry. A store registered in one composition cannot impersonate
a store in another. The owner-only publishOwner entrypoint gets its initial
trusted context from the authenticated evidence reader, then durably reserves
before the claim; it rechecks that same phase observation's freshness and
re-admits after the reservation. The next fresh challenge is before_archive.
This removes the redundant initial read; the exact source fixture makes
14 GitHub GETs per observation (28 per successful write, formerly 42).
This is not a guarantee of hosted Free-plan CPU or total invocation budget.
Empty permit input is rejected before reads, route and bucket are pinned
in the evidence reader. The vendored #53 verifier remains byte-identical,
using nodejs_compat Buffer in the tested runtime.

The manual package-owner-host.py script creates a deterministic review-only
ZIP from an exact full public source commit, with eight explicit Worker
modules, upload metadata, disabled flags, owner checklist and file hashes.
No CLI dependencies, credentials, or remote upload action included.
The prior 403eb6bf package is superseded. Do not upload or activate without
fresh independent exact-source/package review and explicit owner admission.
Public URLs require provider-side disable/readback; same-account RPC access
requires independent owner-only account custody and an admitted caller.
Wrapping-secret backup and reviewed recovery/rotation are required before
bootstrap; no rotation implementation or provider enforcement is claimed.
Do not delete/recreate the durable journal or key identity for rollback.
