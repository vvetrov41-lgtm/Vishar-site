# Effective storage preflight and implementation constraints

2026-12-08. PR #1591 head before this increment: 7cb31574e19a53d8263e620d6ee438d1a21b1c2f. Integration base now f9fbf44f09df5409a6a9aa7abc28e2abcbef44ce, four commits ahead of planning base 096eba1da94eaec95a28ec4e80e8fdaef60a1b19; compare returned only marketing scheduler/test files. No identified overlap with the documentation scope. Full checkout still unavailable (fresh git ls-remote DNS failure); do not claim runtime implementation or complete claims scan.

## Effective production contract (read-only catalog)

- crm-files and communication-media are private. Live metadata confirms limits of 4 MiB and 8 MiB respectively and JPEG/PNG/WebP only. A read-only aggregate of the motivating linked conversations confirms stored WhatsApp images within the destination size/MIME metadata limits; unavailable Instagram media has no stored object. No actual bytes downloaded, inspected or copied. No identifying details retained here.
- crm_storage_object_is_known and crm_storage_object_writable currently recognize canonical enquiry and project paths through their manifest joins and can_manage_artist. Service backend is explicitly exempt from that lookup; consequently a new backend promotion action must enforce its own target/source authorization and canonical manifest creation rather than rely on storage RLS alone.
- crm_storage_object_readable delegates to crm_storage_object_is_known. Live storage INSERT uses writable; SELECT uses readable; UPDATE/DELETE require owner or service backend and known path. The existing ordinary staff file read boundary is manage, not merely client visibility. Preserve this or require an explicit policy decision.
- can_access_client / can_manage_client derive access through client_artist_ids and verify the artist/client workspace match. Client-level references must carry an authoritative artist scope, not rely on client ID alone, and must reject a source conversation from another artist even if the caller can manage both artists.
- communication_media_object_readable derives read access from a stored message naming the object and can_access_artist. This is a source read boundary, not authorization to promote to a different client. Check the linked conversation/client and both artist scopes server-side before copying.
- Existing plugin exposes enquiry/project list and owner removal only; no upload/media bytes operation. No verified direct ChatGPT attachment transport. Do not send a raw file URL, base64, storage path, or signed read URL through the existing metadata tools. For an already stored message, a bounded message-ID action can avoid binary transport entirely. For supplied files, validate actual supported connector transfer or authenticated upload handoff.
- Client-level file path cannot just be added in the browser: existing authenticated Storage policies would reject it. Propose a client-scoped manifest (artist_id + client_id, validated link, canonical server-derived path) and extend known/writable checks in an additive migration only after effective source trace. Preserve old paths and the owner deletion guard. For first-release promotion to an enquiry/project, use a separate target-owned copy with provenance; no physical alias or silent move. See plan.md design decision.

## Synthetic acceptance vectors for actual SQL/API/browser tests

| Case | Setup / action | Required observable result |
|---|---|---|
| V01 | Operator managing artist A; standalone client A without email/enquiry; valid 1 MiB JPEG upload | Pending manifest, verified stored object, ready state, visible in client card. No new enquiry or consent. |
| V02 | Same linked conversation, stored message, matching client/artist; two concurrent identical promotion requests | One logical reference, stable result on retry; original message object remains. |
| V03 | Message from different artist B or different client in A; even caller with both artist memberships | Denied; no manifest or object created. |
| V04 | Source attachment metadata exists, state unavailable or object missing | Explicit unavailable result, no ready reference, no invented file. |
| V05 | Stored 5 MiB message, destination 4 MiB limit | Reject with useful limit error; original retained; derivative route disabled in first release. |
| V06 | Fake JPEG extension, invalid signature, forged object path or external URL | Denied before persistence; no generic fetch proxy. |
| V07 | Upload succeeds but finalization response is lost; repeat same action | Read durable state and finish safely; no deletion of potentially committed ready object. |
| V08 | Existing client reference promoted to enquiry/project, followed by deletion attempt | Distinct target-owned objects; delete only authorized target; source and other target still readable; retain provenance. Retire source message and verify target remains readable. |
| V09 | Sixth existing enquiry reference already present | Seventh rejected; existing six unchanged; unrelated client reference unaffected. |
| V10 | Anonymous/read-only actor attempts write or cross-artist file read | Denied; preserve existing role and artist policy. |
| V11 | Existing reference paths and upload/read/remove workflow before and after migration | Same results; no new bucket, public access or client-data loss. |
| V12 | Supplied synthetic ChatGPT image via actual supported file transport | Actual bytes verified and UI displays image, or explicit supported handoff if no connector byte transport. Metadata alone is not acceptance. |
| V13 | Disable feature after ready and pending records exist; attempt new prepare/promote, then reconcile pending | New work denied server-side; ready references remain visible; old flows unchanged; authorized pending reconciliation works. |
| V14 | Expired pending lease, proven cancelled and no surviving ownership vs ambiguous finalize result | Only proven-abandoned target cleaned with audit; ambiguous or ready target retained; original untouched. |
| V15 | Gate disabled after a prepare response; delay the already-started Storage write; let the lease expire and race cancellation, reconciliation and cleanup | No new prepare or upload issuance. The cancelled generation cannot finalize. Preserve the cancellation record and retain the object while write completion is unknown. After the write fence is proven, reconcile the late object to that cancelled generation, clean only its unowned copy, and leave source and finalised copies intact. If the fence cannot be proven, hold for operator review with automatic cleanup off. |

### Existing browser transport (source trace)

At the [pinned candidate](https://github.com/vvetrov41-lgtm/Vishar-site/blob/fcaca6a9c45c8eed6b091fb19e9bf9f7a9d35bfa/admin/src/lib/record-edit-api.ts#L178-L213), the existing enquiry UI receives a path from `prepare_enquiry_reference_upload`, sends a direct authenticated Storage upload with `upsert: false`, and calls a separate RPC to finalise. On storage error it only makes a best-effort cancellation call. There is no signed upload URL in this caller, and the SQL lease alone is not evidence that a previously started upload has stopped. Before reusing this transport, trace the effective Storage write policy and separately prove the fence for any server-side copy path; V15 must cover the actual chosen transport, not just a mocked database lock.


These are test requirements, not executed tests. T03 remains incomplete until verified checkout, ordered migration trace and full write-claim scan. No production data mutations, image copies, client messages or release.
