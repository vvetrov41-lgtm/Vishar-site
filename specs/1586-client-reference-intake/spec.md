# Client reference intake (#1586)

Owner direction: reuse existing private CRM storage; no new bucket. Add references before an enquiry exists and from supplied ChatGPT images or linked conversations. Related #1587 and #1554.

## Requirements
- R1 Authorized operator may attach an image to an artist-scoped standalone client, enquiry or project, without fabricating email, privacy acknowledgement, enquiry or project. Reference must be visible after verified durable storage.
- R2 Existing stored images from WhatsApp/Instagram can be selected by stable message ID from the correct linked conversation. Server re-derives target ownership, source message identity and object path; no arbitrary provider URL or caller-supplied object key. Unavailable media must be reported, not marked saved. Gmail promotion depends on a separately verified attachment contract.
- R3 Supplied ChatGPT image uses a proven authorized byte-transfer mechanism. If connector cannot accept file bytes, use a bounded authenticated CRM upload handoff; never imply direct upload works until actual client attachment transfer has been verified.
- R4 Preserve existing private `crm-files` and `communication-media` buckets. Existing enquiry/project paths and manifests remain valid. Reuse prepare/upload/finalize/cancel patterns and require a valid artist-scoped manifest before access. Client-level logical references may have an additive manifest/link model; choose after tracing effective storage policies.
- R5 Existing enquiry limit six images and 4 MiB per reference remains. Stored messages support up to 8 MiB. For the first release, reject sources above 4 MiB with a clear limit error and preserve the original in communication-media. A derivative pipeline requires a separate reviewed change; no automatic resizing or limit increase.
- R6 Repeated request/concurrent retry yields one logical target reference; preserve source, audit and original on promotion. Retain references across conversion to enquiry/project. Each durable target owns its own private object; provenance does not confer source-object ownership. Deduplicate retries for the same target, not independent target ownership.
- R7 Maintain both artist profiles, roles, read/management distinctions, private storage and safe metadata. No automatic outbound action or public gallery publication. R8: New reference writes are default-off until authorized rollout; disabling new writes must preserve existing ready reference visibility and safe reconciliation of in-flight work.

## Acceptance
A1 First-contact client without enquiry/email: supplied image saved and displayed on correct card.
A2 Linked stored message promoted; same logical request retried/concurrent once; wrong client/artist, forged path and unavailable source fail.
A3 MIME/signature/size invalid or oversize handled safely; pending upload and interrupted finalization recover without falsely marking ready.
A4 Existing files still readable; references remain available on authorized conversion; seventh enquiry image rejected.
A5 Actual supported ChatGPT transport verified end-to-end with synthetic image; no real client bytes or identifiers in GitHub or logs.
