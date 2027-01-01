# Stored image derivative: source decision, dormant
Exact base b8799fc9e1e70ad48126cb4343def6aee202a1a5. No customer data read,
new provider call, deployment, SQL migration, or actual object mutation.

## Verified source
- workers/lib/mcp-plugin-server.js private image route serializes one image
  content item for both original and reduced results, with representation only
  in _meta. It already matches the reported formerly working small-original
  shape. The actual #1820 one-item ordinary-chat result failed visual delivery.
- workers/lib/mcp-private-image-read.js resolves original twice as authenticated
  actor; exact locator object ID, version, update time, size, MIME and path are
  compared. It refuses a sibling filename not of the exact image ID / extension.
- workers/lib/mcp-image-preview.js and mcp-image-codecs.js implement bounded
  local pinned WASM JPEG conversion, no provider network. Decode dimensions,
  input bytes and concurrent isolate memory are deliberately bounded; not every
  uploaded image can generate a safe derivative.
- workers/lib/communication-media.js processMediaJob downloads a leased inbound
  image once, uploads its original path using service backend, then drain calls
  service_complete_communication_media to mark it stored. Existing upload is
  upsert true; cannot use this contract for immutable derivative identity.
- supabase/migrations/20261204160000_communication_media.sql:
  communication_media_object_readable authorizes only exact stored media_path
  attached to the artist's message. Browser roles cannot write that bucket.
- admin/src/lib/record-edit-api.ts + supabase/migrations/0019_artist_scoped_rls.sql:
  crm-files uploads are manifest-backed and scope-validated using precise file
  identifiers. Browser/booking/project paths differ from provider intake.

## Narrow future implementation if visual transport is proven
1. Derivative is never a substitute for an original manifest or a second client
   photo. Dedicated private derivative row binds source, exact parent, image
   UUID, artist, original bucket/path/object ID/version/update time/size, fixed
   derivative version/algorithm, JPEG SHA256/byte size/object identity. Same
   artist relationship revalidated at read. Use create-only digest-addressed
   key with strict path grammar, no supplied path or URI. No public/Signed URL,
   no Make/OpenAI/paid provider, no arbitrary HTTP.
2. For *new* inbound message image only, use already downloaded original bytes
   from existing leased worker. Original ingestion success/failure unchanged.
   Convert once in bounded existing codecs; do not re-fetch provider. Source
   version and original storage metadata confirmed after current original
   completion. Create-only private upload and exact service-only job/lease
   registration must tolerate duplicate or concurrent ingest, reject altered
   immutable object, record missing on codec refusal. Derivative never available
   before ready registry; no model-driven access. Orphan lifecycle: private
   inaccessible staging and exact cleanup guarded by object identity, no
   blanket bucket/prefix delete. Original erasure must erase registered
   derivative under same approved retention; no extra durable copies otherwise.
3. Enquiry/project paths require exact existing prepare/finalize upload and
   original manifest ownership. Do not broaden crm_storage_object_writable or
   communication_media_object_readable to arbitrary sibling/prefix. A separate
   derivative read RPC/storage policy should delegate authorization to exact
   original actor resolver and require original version still current, not
   generic artist ID from caller. Re-resolve after bytes as before.
4. Explicit disabled-by-default storage and read selectors; no existing data
   backfill, worker schedule, credentials, migration timestamp, or active flag.
   Preserve both original and derivative byte provenance and clearly label
   reduced depiction (not claim original or unseen detail).
5. One meaningful synthetic fixture covers generated JPEG bound and exact
   duplicate/changed-original/foreign artist lifetime; ordinary-chat actual
   rendered synthetic control must be independently demonstrated before any
   authorized real-photo canary.

## Current blocker
Small original and derivative use the same observed one-image MCP wire shape.
A stored smaller copy changes where bytes originate, not how the ordinary chat
bridge renders them. No currently verified capability distinguishes the failed
same-shape result from a persistent copy. Existing path ACL denies that
persistent copy intentionally. A storage-only implementation would create
another private copy without solving the model-visible failure and without
approved complete erasure/custody behavior. Hold mutation; obtain exact
platform/connector evidence of working model-visible small original first.

## Updated actual evidence and source candidate
Ordinary ChatGPT current plugin, preview OFF: exact existing 422843B original
JPEG control on 2027-01-01, one tool call, image present YES, visually readable
YES, no error. The candidate now implements separate stored JPEG selection in
the same single-image serialization, existing actor resolver before and after,
read-only path with no runtime compression, stored digest verification. Existing
enquiry reference worker only: optional preparation via the exact existing
lease, original byte reuse, local pinned codec, deterministic create-only
reservation/upload/finalize. All toggles absent/off, no new jobs or model calls.
A real generated large synthetic PNG/JPEG roundtrip passed one fixture, including
same actor scope denial/stale original and no duplicate upload. SQL is a draft,
not run or migrated. It is NOT an actual data/operational acceptance.

Remaining required gate: the existing reference vision job may already have
completed, and should never be requeued merely for a derivative (that would
invoke a provider). Existing completed eligible references need a separately
reviewed bounded owner-selected local/no-model producer using an existing
authorized service route; no generic privileged data path. Also retain exact
physical deletion/erasure and orphan reconciliation for reserved/ready copies
before production; current policy immediately denies stale/deleted original,
but no automatic physical cleanup is implemented. The new worker codec bundle
and SQL/RLS need ordinary independent legacy-compatible verification. OFF.

## R2 source-only continuation
Cap is pinned to the existing operator-verified deployed value 1048576
(scripts/private-photo-canary-operator.mjs exact live-binding guard); when
configured cap differs, stored selection refuses and ordinary original behavior
remains unchanged. Stored read acquires the same bounded isolate lease before
derivative fetch; final original resolver also has timeout, existing handler
finally releases. Fixed algorithm jpeg-wasm-v1 is part of path, registry,
original revision identity and readback. Unknown algorithm cannot be read.

Completed references: explicit service-only produceCompletedEnquiryDerivative
takes exact parent/file/original object/version, verifies existing succeeded
reference job belongs to that scope, reads exact one authenticated original
bounded, invokes only local codec and exact reserve/finalize, no model/requeue.
No invocation now; separate reviewed owner operator admission required.
New/queued images reuse existing worker already-loaded bytes.

Physical cleanup: fixed derivative-only path, service claim gates stale or
deleted original or an aged (15m) unfinalized reservation, records cleanup
fence before any Storage effect. Actual bytes must match exact digest,
size, MIME, service RPC verifies same recorded object ID/update again before
existing Storage DELETE. Confirm only actual object absence; permanent tombstone
prevents re-creation/replay. Unknown cleanup remains fenced for owner review.
Existing service drain may pick at most one eligible exact derivative if a
separate cleanup switch is true, no new queue or service. Existing originals
and user-token removal paths untouched. No production activation, no tests of
actual SQL/RLS yet, no actual existing photo compression. Physical erasure
latency depends on existing drain and cleanup switch; protected release review
must prove complete lifecycle, actual permissions and ordinary-chat visual
acceptance with non-client synthetic data before any activation.

## R3 cleanup race only
Age is not an immutable Storage upload fence (service-owned Storage writer
already has backend permissions). No new Storage policy. Durable cleaned and
cleanup tombstones preserve up to 32 previously claimed object IDs, written
before any delete. The existing bounded picker never chooses a stable absent
cleaned row or the same uncertain object ID. If a late exact object appears
after confirmed absence, or after an expired unknown claim with a different
previously unseen ID, it is claimed once under row lock, exact path/MIME/size
checked, actual JPEG SHA verified, exact object identity rechecked, DELETE and
real absence confirmed. No re-upload or original path; an expired unknown
with actual absence can settle without DELETE. At the identity bound or
metadata conflict, HOLD for manual custody review. Fifteen minutes is merely
the existing retry/settlement grace, not proof of no late upload. New targeted
JS fixture passed; exact disposable SQL fixture prepared but NOT executed.
