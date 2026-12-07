# Implementation plan
Evidence target: integration branch agent/platform-telegram-self-service at 5733d540aec9023a791f262131c7406c45c56385; files fetched directly by immutable SHA, no local full checkout. Public main is not the CRM base.
## Observed paths
- Gmail workers/gmail-metadata-snapshot.js:568–586 lists recent metadata then matches existing clients and persists only known rows; background capture also takes matched clients. Production RPC service_match_gmail_clients requires an existing artist-scoped enquiry. A bounded recent snapshot is not a durable complete feed.
- WhatsApp workers/lib/whatsapp-webhook.js:312 records inbound; existing card action and media queue semantics must remain.
- Instagram workers/lib/instagram-webhook.js:377 records inbound after signed routing; 527 responds 503 on persistence failure. Preserve booking actions, echo and wake behavior.
- Existing specs/unmatched-inbound-actionability and unified-communications govern actionability, not_crm, archive reopening, authorized links, replies and provider retention. Do not replace them. Muse classification overlays existing rules, never permanently sets not_crm.
- M08 PR #1539 and engineering reviewer transport are separate capabilities. Do not use either for raw CRM messages.
## Sequence
P0 offline contract and pure result gate. No imports from runtime, network, persistence, secrets or live data.
P1 inspect effective migration history and live non-secret runtime metadata. Design private durable queue and transactional idempotency scoped to server-resolved artist/account/channel/message. Gmail authorized history cursor with paginated replay, explicit expiry/gap reconciliation, checkpoint only after commit; baseline bounded and explicit, no pretend historical completeness. Meta derive candidates from committed inbound rows, no dependency on Muse in webhook response.
P2 additive storage/service-only RPC with audit, lease/version fencing, replay conflicts, retention and bounded retries; prove grants/RLS and migration compatibility. Independent tests for authorization and concurrent delivery.
P3 separate Muse adapter: verify actual supported execution interface, authorization, privacy/retention, minimized context; synthetic end-to-end first. Never route client payload through engineering Bridge. Model output untrusted, strict allowlist, no actions.
P4 shadow UI and operator parity, safe read/correction and promotion; aggregate coverage and false-negative review. Explicit per-channel feature flags disabled by default. Keep existing notification/send paths unchanged.
P5 independent review, exact-head CI, protected staging/production gates, readback and live acceptance. Rollback disables classification/display filtering without losing ingestion or pending queue.
## Boundaries
P0 confidence >=0.90 is provisional shadow suggestion, not permission to hide. No classifier prompt or live adapter in P0; current source of artist/account identity must be validated in P1. No production change authorized by this spec. Verify candidate source version, lease and account scope server-side before applying an eventual result.