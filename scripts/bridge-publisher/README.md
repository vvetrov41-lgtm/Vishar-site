# Bridge artifact publisher: dormant route contract

This is a candidate for the isolated publisher, not route admission. No production operation, no candidate execution, no private repository material or secrets are included here.

The ARM authority must independently verify the exact canonical source commit/tree, CI workflow/run/job/attempt and current independent review; verify the exact archive bytes and its contents; pin the trusted publisher workflow identity and the independently enrolled Ed25519 public key fingerprint; verify the private recipient, retention lock and budget. It signs the exact JSON bytes of a short-lived permit only after those checks. The candidate cannot choose the trust context or sign its own permit. The caller must get the context from authenticated provider/ARM evidence, not workflow input or repository variables alone. The code deliberately has no CLI entrypoint which could assert those facts itself.

The existing isolated environment and R2 bucket are prerequisites, not proof of independent authorization. The dedicated publisher ref must be protected and approved before secrets are inserted. The route must use a separately scoped bucket-item identity, never CRM credentials. No private source, archive, raw logs or bearer URLs may be placed in public Actions artifacts or output. A separate private build/transfer mechanism is still required; the historical archive is not canonical evidence.

A permit binds source repository ID, commit, tree, workflow SHA, CI run/job/attempt, publisher repository ID, ref, workflow SHA, run/job/attempt, recipient account/bucket, archive byte count/hash and a <=10 minute validity window (epoch milliseconds). The deterministic reservation key uses the source CI tuple, not a user-supplied nonce; an atomic conditional PUT creates it before publication. All failures/ambiguous writes stop without automatic retry. The archive is read back and checked for exact SHA-256. The R2 lock protects the two objects for 30 days; no automatic cleanup is configured. An operator must reconcile expired reservations before any new attempt. A successful publication is not deployment authorization.

The actual S3 adapter requires a separately provisioned bucket-scoped credential and a pinned trusted AWS CLI. Live conditional-write concurrency, independent issuer, private transfer, current provider proof adapter, protected ref and scoped credential enrollment remain outstanding. No live workflow uses this code. The workflow stays hard-disabled for publication until independent review and ARM admission; do not flip the lock solely to exercise it.

Run offline synthetic tests with Node 22: `node --test scripts/bridge-publisher/publish.test.mjs`. The tests do not use networks or real credentials.

