# Muse unified inbound triage (issue #1554)
Status: proposed, offline only. Owner direction 2026-12-06.
## Requirements
R1. Every new authorized inbound message from Gmail, WhatsApp and Instagram, including unknown senders, is eligible for triage before known-client matching. Preserve provider originals; account for each captured message and replay gap.
R2. Distinguish new enquiry, potential client, existing-client conversation, business operations, personal, marketing/spam, uncertain. Known-client status is context, not a verdict. Short price questions and mixed intent must not disappear.
R3. CRM owns durable event, decision, operator correction and thread reference. Pending, unavailable, stale, malformed, ambiguous, low confidence and mixed intent are visible for review. No deletion, provider archive/read mutation, automatic replies or consent.
R4. Scope by authorized artist, provider account, channel, message ID; server derives ownership. Do not merge people solely by name, model suggestion or cross-channel identifier. Preserve manual links and existing attention acknowledgements.
R5. Minimize/redact locally before any approved external processing; no raw inbox export, OTP, secrets, unnecessary personal data or attachments to Muse. No customer payload in GitHub, engineering Bridge, logs or engineering review task. Separate data-plane authorization, retention and runtime acceptance required.
R6. Shadow mode initially: never hide even high-confidence non-client classification. Later reversible filter is a separate release decision. New/potential leads appear in intake review, not formal enquiry until existing privacy gate is met. Existing-client replies preserve current workflow. Non-client business messages have a separate recoverable view.
R7. Operator UI and GPT/MCP parity: list, inspect, correct and promote are planned until a safe server contract exists; reconcile docs/gpt-actions/operator-parity.mjs before declaring convergence. RU/EN and mobile.
## Acceptance
A1. Synthetic fixtures for each channel: new tattoo, short price question, existing client, personal, marketing, business, mixed/uncertain; malicious embedded instructions cannot trigger action.
A2. Duplicate/reordered events, cursor failure, stale response, retries, account scope changes and Muse outage cannot drop, cross-link or suppress a lead.
A3. Live read-only acceptance: incident message visible with original thread and reference metadata, no duplicate client or outbound send; verify existing real events separately for Meta channels. No real customer content in repository. No test production clients.
A4. Separate exact-head CI, independent review, migration/deployment readback, live classification and CRM UI acceptance per channel; no release gate bypass.