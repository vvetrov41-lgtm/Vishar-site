-- Controlled Resend test for Vladimir's CRM correspondence.
-- Only approved CRM emails addressed to Vladimir's own test mailbox (supplied
-- by him on 2026-12-02) leave through Resend; every other job keeps the
-- existing Gmail route. Kristina and the cover-up guide are untouched.
update crm_private.resend_correspondence_routes
set mode = 'test',
    test_recipients = array['vishnyapnd@yandex.ru'],
    updated_at = now()
where artist_id = 'a1111111-1111-4111-8111-111111111111'
  and integration_key = 'google_gmail_vladimir'
  and mode = 'off';
