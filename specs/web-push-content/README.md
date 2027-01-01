# Web Push content v2 — source candidate only

Base 139fbbd (reviewed draft from b8799fc9). Migration 20270101145600 is
mounted at 502, requiring exact live 501; do not merge or deploy this candidate
while live DB remains 500. Only the existing spend manifest row changes. No
seed, new RPC, grant expansion or existing attempts replay. Candidate SQL is
retained for the review record; mounted pgTAP test is 434.

The final spend's existing guarded UPDATE is a CTE; the returned event projection
joins the exact spent notification and recipient in the same statement snapshot.
No client names, text, amounts, arbitrary strings or URLs. The existing profile
ui_language is constrained to en/ru. Lease carries no rich content. Old Worker
ignores additive permit payload; new Worker with old RPC sends v1. Old service
worker ignores v2. New service worker validates v2 again on click; v1/malformed
opens the notification centre via the current CRM hash router. No app authorization
is granted by the route; existing authenticated CRM entity loading remains authoritative.

Actual producer evidence: enquiry.created (20260930150000); client.reply_overdue
(same migration, only a reminder, not a new message); client_ai.next_action
(20260910160000); appointment.attendance_confirmed/reschedule_requested/
cancelled_by_client (20261109140000); follow_up.due (0077); operational and lifecycle
alerts (20261113155152, 20261004140000). Unrecognised events use a generic update,
including deposits or newly received messages until a real corresponding producer
is established. No inferred channel or counts from message bodies.

One bounded synthetic transport and mirrored worker test via
node scripts/test-crm-web-push-source.mjs. Release protected DB first, then exact
Worker projection preserving the currently active runtime, then internal Pages
service worker update (old clients remain safe); verify actual installed iPhone
with the next eligible notification, not a fabricated customer event. No historical
replay, no test notification sent to existing clients.
