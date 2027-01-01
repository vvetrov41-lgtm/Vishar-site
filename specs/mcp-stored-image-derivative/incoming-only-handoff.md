# New-only stored reference photo generation — source candidate, OFF

Actual stored-reader acceptance #1839: ordinary ChatGPT visually read the one
previously authorized private JPEG85495B from original PNG1365301B. Current
reader version 06a9a4b1 remains active, legacy runtime preview OFF. Do not
change reader, original, existing completed one-use operator or selected stored
copy. No customer bytes, live query, provider, production, update or backfill
performed by this candidate.

## Existing implementation reused
503 already deployed exact private registry, actor ACL, digest-addressed
create-only reservation/upload/finalize, current original identity checks,
private derivative selection, and bounded exact physical cleanup/tombstones.
The existing normally scheduled `analyze_reference_image` job already loads
one exact reference for its existing vision task. Its dormant optional hook
reuses those in-memory bytes with same pinned local WASM JPEG encoder; no new
queue, job, provider call or additional original GET. The automatic production
hook was not yet active, and its old prepare RPC alone would allow historical
pending/retried jobs and unnecessary repeated encoding of settled rows.

## This exact narrow delta
- New private producer activation requires VISHAR_ENVIRONMENT production, old
  generation flag true, existing independent physical-cleanup flag true and
  `CRM_STORED_ENQUIRY_DERIVATIVE_RECEIVED_AFTER` valid exact UTC timestamp with
  milliseconds. Must be >= source floor 2027-01-01T20:06:00.000Z and <= current
  time. Source floor is not activation evidence; actual activation must pin the
  real rollout timestamp, never backdate it. No flag/cutoff configured here.
- The exact existing leased reference job calls only new service-only
  `service_prepare_new_enquiry_derivative(uuid,uuid,timestamptz)` for ordinary
  eligible >1MiB ≤4MiB ref input. It wraps the already deployed exact
  preparation, requires both manifest creation and completed upload at/after
  cutoff, and denies any existing exact identity row (including reserved,
  unknown cleanup, cleaned, or ready). No fallback to old prepare on failure.
  Output original JSON remains EXACT same identity as existing reserve/finalize;
  their service-side original version/scope/digest recheck and immutable
  uniqueness remain unchanged. Concurrent prepare race still refuses duplicate
  at existing reserve. `fetchImpl` is injected into existing upload helper,
  same global fetch in production, one controlled synthetic test fixture.
- Existing vision, cleanup behavior and old completed-one-use operator stay
  unchanged. Codec initializes only when new gate is valid. Existing local
  codec dimensions, fixed algorithm, cap400KiB, create-only Storage POST,
  exact RLS/ACL and cleanup preserved. No new public/actor-readable table,
  permission, endpoint, credential, provider, paid request or new schedule.

## Exact remaining release gates
1. Mounted SQL `20270101212135_incoming_only_enquiry_derivatives.sql`: one new service-role-only RPC, no old
   function/table changes. Exact canonical 504 source mounted in next unique slot; regenerated function
   manifest (+1) and ACL inventory. One real disposable SQL/ACL fixture passed: new timestamps eligible; old created or
   uploaded timestamp denied even on newly leased retry; missing/future cutoff,
   wrong lease/role/artist/stale original, all existing exact registry states
   denied. Existing original identity and completed helper unchanged. No production migration applied here.
2. Confirm actual existing TattooAI runtime exact active bytes and flags;
   build narrow projection of this hook + previously reviewed 503 dependency
   closure. Preserve all existing unrelated bindings and provider configuration.
   Confirm included Workers CPU/storage headroom; no added provider calls, but
   local codec CPU and one <=400KiB storage write per eligible original are real
   operations. Keep producer OFF until exact cost and protected release gate.
3. Physical erasure: existing same-origin actor resolver immediately denies
   stale/deleted originals; exact service cleanup must run successfully in
   existing drain, including when no vision jobs. This candidate requires
   cleanup flag true for generation. Verify ordinary cleanup operational
   liveness and owner retention policy before activation; if scheduler/CRM
   agent stops, physical deletion is delayed until resumed. Never claim immediate
   deletion or create durable copies without this confirmed path. Tombstones
   retained and bounded as 503; no original delete by derivative code.
4. First activation is new-only: actual cutoff at deployment, no sweeping or
   requeueing, no historical scans. One new naturally received eligible image
   can validate stored-ready and model-visible route with exact owner scope;
   no need to repeat previous successful selected photo. If no natural eligible
   event, remain waiting, not manufacture one or rerun provider. This first
   implementation covers normally queued/leased enquiry reference photos only.
   Project/communication images, references with vision off/quota-deferred,
   or old completed jobs are not automatically compressed. Wider no-model
   ingestion coverage requires separate exact existing lifecycle integration,
   not enabling provider or parallel queue to make copies.

One focused JS fixture `node --test scripts/test-mcp-stored-image-incoming.mjs`
PASS: old/missing cutoff, cleanup disabled, cap and old reference deny; one fresh
eligible case stores once; exact registry repeat avoids second codec/upload;
seven ordinary synthetic vision invocations unchanged; no actual provider.
Mocked codec/DB here; previous actual local codec and disposable 503 fixture
proved core behavior, don't repeat. SQL contract fixture passed locally after adding only missing hosted Storage
version to the disposable shim; no production schema touched. No production changes.

## Narrow fixture and job-binding correction
Review of existing 503 prepare showed it checks file→enquiry artist/client and
lease, but not job.enquiry_id or job.workspace_id directly. The new wrapper
reconfirms exact job→file/enquiry, type/status/lease and live client_ai_scope
workspace; no deployed function or runtime JS changed in this correction.
`437_incoming_enquiry_image_derivatives.sql` is the one PG17.6/pgTAP scenario, 20/20 assertions passed:
actual service-role ACL/positive identity; anonymous/authenticated denial;
null/backdated/future/infinite cutoff; either original receipt timestamp before
cutoff; wrong job/lease/artist/client/enquiry/workspace, expired lease; restored
identity; all four prior registry states denied; stale version cannot reserve.
Synthetic isolated workspace/artist/client/job/storage metadata only, transaction
rollback, no Storage DELETE, original bytes or provider. Fixture executed only after canonical 504 source and 505 slot approval. Existing JS fixture unchanged.
