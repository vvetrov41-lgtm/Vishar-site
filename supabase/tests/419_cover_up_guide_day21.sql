begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Use the existing active test artist; no actual recipient/provider is used.
insert into crm_private.lead_magnets(id,artist_id,slug,asset_version,download_url,active,nurture_enabled,consent_version,consent_text)
values ('41600000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','cover-up-guide','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',true,true,'test-v1','Test only');
insert into crm_private.lead_magnet_contacts(id,artist_id,email,first_name)
values ('41600000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','day21@example.invalid','Reader'),
       ('41600000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','day21-optout@example.invalid','Reader');
insert into crm_private.lead_magnet_enrolments(id,artist_id,contact_id,magnet_id,marketing_enabled)
values ('41600000-0000-4000-8000-000000000004','a1111111-1111-4111-8111-111111111111','41600000-0000-4000-8000-000000000002','41600000-0000-4000-8000-000000000001',true),
       ('41600000-0000-4000-8000-000000000005','a1111111-1111-4111-8111-111111111111','41600000-0000-4000-8000-000000000003','41600000-0000-4000-8000-000000000001',false);
insert into crm_private.lead_magnet_delivery_jobs(id,artist_id,enrolment_id,asset_version,download_url,step,status,due_at,leased_by,lease_expires_at,lease_token)
values ('41600000-0000-4000-8000-000000000006','a1111111-1111-4111-8111-111111111111','41600000-0000-4000-8000-000000000004','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',14,'leased',now()+interval '2 days','day21_test',now()+interval '3 minutes','41600000-0000-4000-8000-000000000008'),
       ('41600000-0000-4000-8000-000000000007','a1111111-1111-4111-8111-111111111111','41600000-0000-4000-8000-000000000005','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',14,'leased',now(),'day21_test',now()+interval '3 minutes','41600000-0000-4000-8000-000000000009');
select ok(public.service_finish_lead_magnet_job('41600000-0000-4000-8000-000000000006','day21_test','41600000-0000-4000-8000-000000000008','sent','provider_fixture'), 'D14 acknowledgement succeeds');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='41600000-0000-4000-8000-000000000004' and step=21),1,'one D21 job follows successful D14');
select is((select due_at from crm_private.lead_magnet_delivery_jobs where enrolment_id='41600000-0000-4000-8000-000000000004' and step=21),now()+interval '7 days','D21 waits seven days after actual acknowledged D14, not the scheduled D14 timestamp');
select ok(not public.service_finish_lead_magnet_job('41600000-0000-4000-8000-000000000006','day21_test','41600000-0000-4000-8000-000000000008','sent','provider_fixture'), 'stale acknowledgement is ignored');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='41600000-0000-4000-8000-000000000004' and step=21),1,'no duplicate D21');
select ok(public.service_finish_lead_magnet_job('41600000-0000-4000-8000-000000000007','day21_test','41600000-0000-4000-8000-000000000009','sent','provider_fixture'), 'late delivery receipt can still be acknowledged for opted-out reader');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='41600000-0000-4000-8000-000000000005' and step=21),0,'opted-out reader never gets D21');
select ok(public.service_unsubscribe_lead_magnet((select unsubscribe_token from crm_private.lead_magnet_contacts where id='41600000-0000-4000-8000-000000000002')), 'unsubscribe succeeds');
select is((select status from crm_private.lead_magnet_delivery_jobs where enrolment_id='41600000-0000-4000-8000-000000000004' and step=21),'cancelled','unsubscribe cancels queued D21');
-- Existing eligible D14 recipients: execute the exact migration backfill SQL
-- under this disposable rollback transaction. The pg_prove container may
-- mount only tests, so mirror the statement byte-for-byte in this fixture.
insert into crm_private.lead_magnet_contacts(id,artist_id,email,first_name)
values ('41900000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','day21-old@example.invalid','Reader'),
       ('41900000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','day21-recent@example.invalid','Reader');
insert into crm_private.lead_magnet_enrolments(id,artist_id,contact_id,magnet_id,marketing_enabled)
values ('41900000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','41900000-0000-4000-8000-000000000001','41600000-0000-4000-8000-000000000001',true),
       ('41900000-0000-4000-8000-000000000004','a1111111-1111-4111-8111-111111111111','41900000-0000-4000-8000-000000000002','41600000-0000-4000-8000-000000000001',true);
insert into crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,status,due_at,sent_at,provider_message_id)
values ('a1111111-1111-4111-8111-111111111111','41900000-0000-4000-8000-000000000003','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',14,'sent',now()+interval '2 days',now()-interval '10 days','provider_old_fixture'),
       ('a1111111-1111-4111-8111-111111111111','41900000-0000-4000-8000-000000000004','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',14,'sent',now()+interval '2 days',now()-interval '2 days','provider_recent_fixture');
INSERT INTO crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,due_at)
  SELECT j.artist_id, j.enrolment_id, j.asset_version, j.download_url, 21, greatest(j.sent_at + interval '7 days', now())
    FROM crm_private.lead_magnet_delivery_jobs j
    JOIN crm_private.lead_magnet_enrolments e ON e.id=j.enrolment_id AND e.artist_id=j.artist_id
    JOIN crm_private.lead_magnet_contacts c ON c.id=e.contact_id AND c.artist_id=e.artist_id
    JOIN crm_private.lead_magnets m ON m.id=e.magnet_id AND m.artist_id=e.artist_id
    JOIN public.artists a ON a.id=m.artist_id
    WHERE j.step=14 AND j.status='sent'
      AND a.is_active AND m.active AND m.slug='cover-up-guide' AND m.nurture_enabled
      AND j.asset_version=m.asset_version AND e.marketing_enabled AND e.converted_at IS NULL AND c.marketing_suppressed_at IS NULL
ON CONFLICT(enrolment_id,asset_version,step) DO NOTHING;
select is((select due_at from crm_private.lead_magnet_delivery_jobs where enrolment_id='41900000-0000-4000-8000-000000000003' and step=21),now(),'already eligible D21 is due at activation, without 24-hour floor or scheduled-date delay');
select is((select due_at from crm_private.lead_magnet_delivery_jobs where enrolment_id='41900000-0000-4000-8000-000000000004' and step=21),now()+interval '5 days','recent sent D14 waits remainder of seven days from actual delivery');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='41600000-0000-4000-8000-000000000005' and step=21),0,'backfill still excludes opted-out reader');
select * from finish();
rollback;
