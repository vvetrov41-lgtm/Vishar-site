# Optional email in operator enquiry intake (#1587)

Status: proposed; owner direction 2026-12-08. Related: #1554, #1586.

## Requirements
- R1 Public booking forms and server-side public intake continue to require a valid email. Never permit a caller-controlled flag to select the private validation mode.
- R2 In authorized CRM manual intake and plugin intake, show/accept email at creation time but permit omission if a valid phone/WhatsApp, Instagram, or verified linked conversation provides a usable contact route. Reject malformed supplied email and intake without any usable contact route.
- R3 Creating from an existing client/conversation reuses its authorized artist-scoped identity. Preserve known email, linked channels, consent state, history and references; never synthesize placeholder email or infer privacy acknowledgement. Conflicting identifiers fail safely without merging unrelated clients.
- R4 An operator can add a valid email later. No-email records must remain usable through enquiry lifecycle and conversion; skip email-dependent delivery explicitly without falsely recording delivery, silently switching channels or sending unsolicited messages.
- R5 Same behavior for both artists; authenticated scope, roles, grants, RLS, audit and idempotency remain enforced.

## Acceptance scenarios
A1 Public missing/blank/invalid email rejected at server; valid existing public intake unchanged.
A2 Authorized manual and plugin intake with phone only or Instagram only succeeds; email can also be supplied immediately.
A3 Linked existing client without email gets one enquiry; identical retry does not duplicate; existing email not erased.
A4 No contact route, invalid supplied email, conflicting contacts, unauthorized roles, and cross-artist identifiers fail without mutation.
A5 Later valid email update works; enquiry conversion and email-dependent reminders/confirmations handle absent email without false delivery.
A6 Existing email-based workflows and privacy acknowledgement behavior unchanged.

Out of scope: automatic consent, changing public booking requirements, attaching images (see #1586), outbound sends, releases.
