# Plan

1. Pure helpers (`admin/src/lib/messenger.ts`, `email-timeline.ts`,
   `inbox-session.ts`) with unit tests.
2. API: newest-first keyset `listMessages`, `listLatestOutboundStatuses`,
   `getConversation` read boundary, `listEmailMessages({ includeBody })`,
   `createEmailDraft`, `messageTranslateApi` (browser).
3. Worker route `POST /crm/message-translate` (flag
   `MESSAGE_TRANSLATION_ENABLED`): CRM origin, operator JWT, the operator's own
   RLS read of the named conversation or client before any model call,
   `enquiry_translation` task, fidelity checks; 404 without CORS when off.
4. Screens: list, conversation, email; CSS from shared variables.
5. Tests: admin vitest, worker script, mobile screenshots on fixtures.
6. Release: CRM release branch and the TattooAI worker release branch; the
   variable reconciliation lists the new flag as a pending change.
