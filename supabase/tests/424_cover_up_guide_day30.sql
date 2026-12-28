begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Use the existing active test artist; no actual recipient/provider is used.
insert into crm_private.lead_magnets(id,artist_id,slug,asset_version,download_url,active,nurture_enabled,consent_version,consent_text)
values ('42400000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','cover-up-guide','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',true,true,'test-v1','Test only');
insert into crm_private.lead_magnet_contacts(id,artist_id,email,first_name)
values ('42400000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','day30@example.invalid','Reader'),
       ('42400000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','day30-optout@example.invalid','Reader');
insert into crm_private.lead_magnet_enrolments(id,artist_id,contact_id,magnet_id,marketing_enabled)
values ('42400000-0000-4000-8000-000000000004','a1111111-1111-4111-8111-111111111111','42400000-0000-4000-8000-000000000002','42400000-0000-4000-8000-000000000001',true),
       ('42400000-0000-4000-8000-000000000005','a1111111-1111-4111-8111-111111111111','42400000-0000-4000-8000-000000000003','42400000-0000-4000-8000-000000000001',false);
insert into crm_private.lead_magnet_delivery_jobs(id,artist_id,enrolment_id,asset_version,download_url,step,status,due_at,leased_by,lease_expires_at,lease_token)
values ('42400000-0000-4000-8000-000000000006','a1111111-1111-4111-8111-111111111111','42400000-0000-4000-8000-000000000004','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',21,'leased',now()+interval '2 days','day30_test',now()+interval '3 minutes','42400000-0000-4000-8000-000000000008'),
       ('42400000-0000-4000-8000-000000000007','a1111111-1111-4111-8111-111111111111','42400000-0000-4000-8000-000000000005','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',21,'leased',now(),'day30_test',now()+interval '3 minutes','42400000-0000-4000-8000-000000000009');
select ok(public.service_finish_lead_magnet_job('42400000-0000-4000-8000-000000000006','day30_test','42400000-0000-4000-8000-000000000008','sent','provider_fixture'), 'D21 acknowledgement succeeds');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='42400000-0000-4000-8000-000000000004' and step=30),1,'one D30 job follows successful D21');
select is((select due_at from crm_private.lead_magnet_delivery_jobs where enrolment_id='42400000-0000-4000-8000-000000000004' and step=30),now()+interval '9 days','D30 waits nine days after actual acknowledged D21, not the scheduled D21 timestamp');
select ok(not public.service_finish_lead_magnet_job('42400000-0000-4000-8000-000000000006','day30_test','42400000-0000-4000-8000-000000000008','sent','provider_fixture'), 'stale acknowledgement is ignored');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='42400000-0000-4000-8000-000000000004' and step=30),1,'no duplicate D30');
select ok(public.service_finish_lead_magnet_job('42400000-0000-4000-8000-000000000007','day30_test','42400000-0000-4000-8000-000000000009','sent','provider_fixture'), 'late delivery receipt can still be acknowledged for opted-out reader');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='42400000-0000-4000-8000-000000000005' and step=30),0,'opted-out reader never gets D30');
select ok(public.service_unsubscribe_lead_magnet((select unsubscribe_token from crm_private.lead_magnet_contacts where id='42400000-0000-4000-8000-000000000002')), 'unsubscribe succeeds');
select is((select status from crm_private.lead_magnet_delivery_jobs where enrolment_id='42400000-0000-4000-8000-000000000004' and step=30),'cancelled','unsubscribe cancels queued D30');
-- Existing eligible D21 recipients: execute the exact migration backfill SQL
-- under this disposable rollback transaction. The pg_prove container may
-- mount only tests, so mirror the statement byte-for-byte in this fixture.
insert into crm_private.lead_magnet_contacts(id,artist_id,email,first_name)
values ('42500000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','day30-old@example.invalid','Reader'),
       ('42500000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','day30-recent@example.invalid','Reader');
insert into crm_private.lead_magnet_enrolments(id,artist_id,contact_id,magnet_id,marketing_enabled)
values ('42500000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000001',true),
       ('42500000-0000-4000-8000-000000000004','a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000002','42400000-0000-4000-8000-000000000001',true);
insert into crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,status,due_at,sent_at,provider_message_id)
values ('a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000003','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',21,'sent',now()+interval '2 days',now()-interval '10 days','provider_old_fixture'),
       ('a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000004','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',21,'sent',now()+interval '2 days',now()-interval '2 days','provider_recent_fixture');
-- Existing converted recipient must never enter the D30 queue.
insert into crm_private.lead_magnet_contacts(id,artist_id,email,first_name)
values ('42500000-0000-4000-8000-000000000005','a1111111-1111-4111-8111-111111111111','day30-converted@example.invalid','Reader');
insert into crm_private.lead_magnet_enrolments(id,artist_id,contact_id,magnet_id,marketing_enabled,converted_at)
values ('42500000-0000-4000-8000-000000000006','a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000005','42400000-0000-4000-8000-000000000001',true,now());
insert into crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,status,due_at,sent_at,provider_message_id)
values ('a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000006','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',21,'sent',now()-interval '10 days',now()-interval '10 days','provider_converted_fixture');
-- A legacy/imported sent row alone does not establish provider acknowledgement.
insert into crm_private.lead_magnet_contacts(id,artist_id,email,first_name)
values ('42500000-0000-4000-8000-000000000007','a1111111-1111-4111-8111-111111111111','day30-noack@example.invalid','Reader');
insert into crm_private.lead_magnet_enrolments(id,artist_id,contact_id,magnet_id,marketing_enabled)
values ('42500000-0000-4000-8000-000000000008','a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000007','42400000-0000-4000-8000-000000000001',true);
insert into crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,status,due_at,sent_at,provider_message_id)
values ('a1111111-1111-4111-8111-111111111111','42500000-0000-4000-8000-000000000008','v7','https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',21,'sent',now()-interval '10 days',now()-interval '10 days',null);
INSERT INTO crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,due_at)
  SELECT j.artist_id, j.enrolment_id, j.asset_version, j.download_url, 30, greatest(j.sent_at + interval '9 days', now())
    FROM crm_private.lead_magnet_delivery_jobs j
    JOIN crm_private.lead_magnet_enrolments e ON e.id=j.enrolment_id AND e.artist_id=j.artist_id
    JOIN crm_private.lead_magnet_contacts c ON c.id=e.contact_id AND c.artist_id=e.artist_id
    JOIN crm_private.lead_magnets m ON m.id=e.magnet_id AND m.artist_id=e.artist_id
    JOIN public.artists a ON a.id=m.artist_id
    WHERE j.step=21 AND j.status='sent' AND j.provider_message_id ~ '^[A-Za-z0-9_-]{1,200}$'
      AND a.is_active AND m.active AND m.slug='cover-up-guide' AND m.nurture_enabled
      AND j.asset_version=m.asset_version AND e.marketing_enabled AND e.converted_at IS NULL AND c.marketing_suppressed_at IS NULL
ON CONFLICT(enrolment_id,asset_version,step) DO NOTHING;
select is((select due_at from crm_private.lead_magnet_delivery_jobs where enrolment_id='42500000-0000-4000-8000-000000000003' and step=30),now(),'already eligible D30 is due at activation, without 24-hour floor or scheduled-date delay');
select is((select due_at from crm_private.lead_magnet_delivery_jobs where enrolment_id='42500000-0000-4000-8000-000000000004' and step=30),now()+interval '7 days','recent sent D21 waits remainder of nine days from actual delivery');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='42400000-0000-4000-8000-000000000005' and step=30),0,'backfill still excludes opted-out reader');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='42500000-0000-4000-8000-000000000006' and step=30),0,'backfill excludes converted recipient');
select is((select count(*)::int from crm_private.lead_magnet_delivery_jobs where enrolment_id='42500000-0000-4000-8000-000000000008' and step=30),0,'backfill requires actual valid provider acknowledgement');
select * from finish();
rollback;
