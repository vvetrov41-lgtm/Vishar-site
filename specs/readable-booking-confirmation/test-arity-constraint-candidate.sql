-- Test the actual constraint expression without weakening legacy validation.
DO $$
DECLARE
  definition text;
  n integer;
  k integer;
  name text;
  accepted boolean;
  checks integer:=0;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT definition
 FROM pg_constraint WHERE conrelid='crm_private.booking_card_whatsapp_payloads'::regclass
 AND conname='booking_card_whatsapp_payloads_body_parameters_check';
 EXECUTE 'CREATE TEMP TABLE arity_probe(template_name text NOT NULL,template_language text NOT NULL,body_parameters jsonb NOT NULL,CHECK ('||definition||'))';
 FOR n IN 1..12 LOOP
  name:='booking_card_tattoo_cash_'||CASE n WHEN 1 THEN 'single' WHEN 2 THEN 'pair' ELSE 'group_'||n END||'_v5';
  FOR k IN 0..17 LOOP
   accepted:=true;
   BEGIN
    INSERT INTO arity_probe VALUES(name,'en_GB',to_jsonb(array_fill('test'::text,ARRAY[k])));
   EXCEPTION WHEN check_violation THEN accepted:=false;
   END;
   IF accepted IS DISTINCT FROM (k=n+4) THEN RAISE EXCEPTION 'arity mismatch % %',name,k; END IF;
   checks:=checks+1;
  END LOOP;
  BEGIN
   INSERT INTO arity_probe VALUES(name,'en_US',to_jsonb(array_fill('test'::text,ARRAY[n+4])));
   RAISE EXCEPTION 'wrong language admitted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  checks:=checks+1;
 END LOOP;
 FOREACH name IN ARRAY ARRAY['booking_card_tattoo_cash_v4','booking_card_consultation_v4','booking_card_tattoo_v2','other_legacy_template'] LOOP
  FOR k IN 0..17 LOOP
   accepted:=true;
   BEGIN
    INSERT INTO arity_probe VALUES(name,'en_GB',to_jsonb(array_fill('test'::text,ARRAY[k])));
   EXCEPTION WHEN check_violation THEN accepted:=false;
   END;
   IF accepted IS DISTINCT FROM (k BETWEEN 1 AND 10) THEN RAISE EXCEPTION 'legacy arity mismatch % %',name,k; END IF;
   checks:=checks+1;
  END LOOP;
 END LOOP;
 FOREACH name IN ARRAY ARRAY['booking_card_tattoo_cash_group_13_v5','booking_card_tattoo_cash_pair_v6','booking_card_tattoo_cash_single_fake'] LOOP
  BEGIN
   INSERT INTO arity_probe VALUES(name,'en_GB','["test"]'::jsonb);
   RAISE EXCEPTION 'unknown family admitted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  checks:=checks+1;
 END LOOP;
 BEGIN
  INSERT INTO arity_probe VALUES('booking_card_tattoo_cash_pair_v5','en_GB','{}'::jsonb);
  RAISE EXCEPTION 'non-array admitted';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 checks:=checks+1;
 RAISE NOTICE '% arity constraint checks passed',checks;
END $$;
