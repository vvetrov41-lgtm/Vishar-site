# P2: inbound reference queue, offline transaction fixture
Refs #1554; parallel to #1555 and #1556. Integration base c6c295bff95b870b04ecba377acca5ab33ec3a23.
This SQLite in-memory fixture tests transaction semantics, not Postgres, production authorization, lease issuance, actual concurrency, or Muse classification. No live data or migrations.
## Invariants
- Candidate rows and the checkpoint must commit together, never separately.
- Identity includes artist, account generation, channel and provider message ID. A repeated ID in the same scope with a different thread is a conflict; rollback the entire page.
- Commit compares cursor, page, revision and lease epoch. Lost acknowledgement requires reading the authoritative checkpoint; stale retries cannot advance it.
- New references begin pending review; the fixture cannot delete, hide, classify, send or create clients.
## Before runtime integration
Trace ordered effective migrations, grants, ownership and retention. Resolve scope from server-verified artist/provider account and active binding generation; do not trust agent input. Implement real Postgres constraints, guarded backend RPCs, transaction and concurrent claim tests, lease expiry, gap/recovery state, authorized read projection, bounded retention and kill switch. A reconnect must not create duplicate operator leads; generation identifies a capture scope, not a distinct person. Meta capture must use committed inbound rows and explicit replay, not pretend Meta uses Gmail history. No production or personal data until approved release and actual adapter acceptance.
## Local evidence
Python unittest: 8/8 passed; exact tested blob 31c7aeb0d2955bd4723423431936881691494c20. Independent review and CI remain separate.
