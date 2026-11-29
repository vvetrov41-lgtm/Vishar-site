-- Stage new immutable Meta Utility identities only. Deploy the proposal Worker
-- before applying this migration. Live settings, routing and outbox stay unchanged.
ALTER TABLE crm_private.whatsapp_template_proposals
  DROP CONSTRAINT whatsapp_template_proposals_kind_check,
  ADD CONSTRAINT whatsapp_template_proposals_kind_check CHECK (kind IN (
    'booking_tattoo','booking_consultation','booking_video',
    'reminder_72h','reminder_24h','reminder_consultation',
    'reminder_24h_button','reminder_consultation_button',
    'reminder_consultation_video','reminder_72h_button',
    'booking_consultation_directions','reminder_consultation_directions',
    'booking_tattoo_cash','reminder_24h_clean','reminder_72h_cash',
    'booking_tattoo_cash_clean','booking_consultation_clean',
    'reminder_consultation_clean','reminder_consultation_video_clean'
  ));

INSERT INTO crm_private.whatsapp_template_proposals
  (artist_id,kind,template_name,template_language)
VALUES
  ('a1111111-1111-4111-8111-111111111111','booking_tattoo_cash_clean','booking_card_tattoo_cash_v4','en_GB'),
  ('a1111111-1111-4111-8111-111111111111','booking_consultation_clean','booking_card_consultation_v4','en_GB'),
  ('a1111111-1111-4111-8111-111111111111','reminder_consultation_clean','vishar_lifecycle_consultation_v7','en_GB'),
  ('a1111111-1111-4111-8111-111111111111','reminder_consultation_video_clean','vishar_lifecycle_consultation_video_v2','en_GB');
-- Promotion is a separate exact-head release after genuine Meta approval.
