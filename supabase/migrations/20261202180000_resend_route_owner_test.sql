-- Controlled Resend test for Vladimir's CRM correspondence.
-- Only approved CRM emails addressed to Vladimir's own test mailbox (supplied
-- by him on 2026-12-02, stored as its SHA-256 so the address is not in the
-- repository) leave through Resend; every other job keeps the existing Gmail
-- route. Kristina and the cover-up guide are untouched.
update crm_private.resend_correspondence_routes
set mode = 'test',
    test_recipient_sha256 = array['0cc27496a8eda14eae43332b11ee85b56cc996e5e5cded076021d97034a6bd94'],
    updated_at = now()
where artist_id = 'a1111111-1111-4111-8111-111111111111'
  and integration_key = 'google_gmail_vladimir'
  and mode = 'off';
