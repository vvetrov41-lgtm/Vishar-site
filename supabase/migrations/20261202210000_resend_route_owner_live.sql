-- Vladimir's CRM correspondence goes live on Resend.
-- The controlled test on 2026-12-02 was accepted by Resend, its BCC copy was
-- bound to the Gmail mailbox, and the reply reached the CRM. The route now
-- covers every approved CRM email Vladimir sends; the artist_id and
-- integration_key checks on the table keep Kristina on Gmail, and the
-- cover-up guide uses its own lead-magnet path. Only the transition from the
-- single-recipient owner test is allowed, so a route that was switched off
-- stays off. Historical messages are not re-queued: only jobs leased after
-- this change reach the route, and every job still passes the Gmail
-- Message-ID dedupe lookup first.
update crm_private.resend_correspondence_routes
set mode = 'live',
    test_recipient_sha256 = '{}'::text[],
    updated_at = now()
where artist_id = 'a1111111-1111-4111-8111-111111111111'
  and integration_key = 'google_gmail_vladimir'
  and mode = 'test'
  and test_recipient_sha256 = array['0cc27496a8eda14eae43332b11ee85b56cc996e5e5cded076021d97034a6bd94'];
