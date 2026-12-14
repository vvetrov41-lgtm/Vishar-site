# #1629 Manual tattoo confirmation without paid deposit

Owner-approved outcome: an authenticated artist or authorized booking operator explicitly confirming a future tattoo session must be able to send a truthful service confirmation without recording payment. A draft, proposed appointment, public intake or system-generated booking awaiting deposit cannot obtain the exception. A confirmed booking is not attendance confirmation. No client or production data is used in tests.

Requirements:
- R1: preserve server authorization and exact artist/client/session ownership. No public flag, free-text note, or client-supplied actor proof. No retroactive bulk queueing.
- R2: use actual appointment details, artist-scoped address and preparation links. No claim of payment or deposit waiver. Existing approved email design omits attendance buttons; new copy/actions must be separately reviewed if changed.
- R3: retain canonical channel selection and consent, fail closed on unapproved provider templates. Email is first implementation slice; Instagram and WhatsApp are not complete until their no-deposit-specific copy and provider route are proven.
- R4: preserve immutable card revisions, idempotency, supersession, cancellation, and paid/grouped/free paths. A paid receipt after manual confirmation must not create an accidental duplicate booking notice.
- R5: no change to deposits, balances, prices, existing receipts or online deposit requirements.
- R6: correct overdue three-day reminder wording independently; no misleading notification or suppression of a required reminder.

Acceptance: real authenticated scheduling and status transition, unpaid vs paid/proposed/untrusted/public, route/consent, no payment claim, current location, replay, status/price changes, late deposit, multi-artist, paid/grouped, provider failure and local full suite; independent exact-head review then protected release. Existing affected appointment needs explicit narrowly scoped recovery after release, not bulk resend.
