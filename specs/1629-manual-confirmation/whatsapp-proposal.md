# Manual tattoo booking confirmation: WhatsApp candidate copy

Status: draft only. Not submitted, approved, configured or enabled in Meta. No provider writes.

Proposed distinct UTILITY template name: booking_card_tattoo_manual_v1, en_GB.

Hi {{1}},

Your tattoo session is booked for {{2}} at {{3}}.

Estimated session price: {{4}}.
No deposit was recorded when I confirmed your booking.

See you then!
If you have any questions, just message me here.

Synthetic examples: Alex; Monday, 16 November 2026; 12:00; £980.
Static URL buttons: Get directions; How to prepare. Use the existing artist-specific verified URLs, never caller-supplied URLs. Existing attendance/rescheduling reminder mechanisms remain separate.

Acceptance: separate template identity and exact approved copy/parameter/button contract; verify correct WABA and artist, provider approval and enabled configuration; fail closed before queuing if absent. Reuse canonical channel, worker lease, current-card guards and idempotency. Never use a paid-deposit or consultation template for a manual tattoo confirmation. Test pending/sent/in-flight, reschedule/cancel and late payment. Coordinate with #1607/#1608. Existing paid templates remain unchanged. No cross-artist reuse or approval bypass.
