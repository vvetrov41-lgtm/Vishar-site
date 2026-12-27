-- Rollback-only installed-schema experiment. Promote in a coordinated
-- forward migration with the v5 creator and approval store, not separately.
ALTER TABLE crm_private.booking_card_whatsapp_payloads
  DROP CONSTRAINT booking_card_whatsapp_payloads_body_parameters_check,
  ADD CONSTRAINT booking_card_whatsapp_payloads_body_parameters_check CHECK (
    CASE WHEN jsonb_typeof(body_parameters) IS DISTINCT FROM 'array' THEN false
    WHEN template_name ~ '^booking_card_tattoo_cash_(single|pair|group)' THEN
      template_language='en_GB' AND
      CASE template_name
        WHEN 'booking_card_tattoo_cash_single_v5' THEN jsonb_array_length(body_parameters)=5
        WHEN 'booking_card_tattoo_cash_pair_v5' THEN jsonb_array_length(body_parameters)=6
        WHEN 'booking_card_tattoo_cash_group_3_v5' THEN jsonb_array_length(body_parameters)=7
        WHEN 'booking_card_tattoo_cash_group_4_v5' THEN jsonb_array_length(body_parameters)=8
        WHEN 'booking_card_tattoo_cash_group_5_v5' THEN jsonb_array_length(body_parameters)=9
        WHEN 'booking_card_tattoo_cash_group_6_v5' THEN jsonb_array_length(body_parameters)=10
        WHEN 'booking_card_tattoo_cash_group_7_v5' THEN jsonb_array_length(body_parameters)=11
        WHEN 'booking_card_tattoo_cash_group_8_v5' THEN jsonb_array_length(body_parameters)=12
        WHEN 'booking_card_tattoo_cash_group_9_v5' THEN jsonb_array_length(body_parameters)=13
        WHEN 'booking_card_tattoo_cash_group_10_v5' THEN jsonb_array_length(body_parameters)=14
        WHEN 'booking_card_tattoo_cash_group_11_v5' THEN jsonb_array_length(body_parameters)=15
        WHEN 'booking_card_tattoo_cash_group_12_v5' THEN jsonb_array_length(body_parameters)=16
        ELSE false
      END
    ELSE jsonb_array_length(body_parameters) BETWEEN 1 AND 10
    END
  );
