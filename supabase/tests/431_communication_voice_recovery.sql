-- Synthetic case only. No Meta requests; prove exact account-bound requeue.
begin;
select no_plan();
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
values('a1111111-1111-4111-8111-111111111111','instagram','instagram_login','vladimir-voice-test',
  '{"instagram_user_id":"17841400000000431"}'::jsonb,true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select public.service_record_communication_inbound_with_account(
  p_artist_id:='a1111111-1111-4111-8111-111111111111',p_channel:='instagram',
  p_integration_key:='vladimir-voice-test',p_external_contact_id:='17840000000000431',
  p_provider_message_id:='ig_mid_SYNTHETIC_VOICE_431',p_provider_timestamp:=now(),
  p_message_type:='audio',p_attachments:='[{"type":"audio"}]'::jsonb,
  p_account_fingerprint:=encode(extensions.digest('vishar-provider-account:v1:instagram:17841400000000431','sha256'),'hex'));
create temporary table recovered on commit drop as select * from public.service_claim_instagram_voice_recovery();
select is((select count(*)::int from recovered),1,'only the evidenced message on the current account is claimed');
select is((select provider_message_id from recovered),'ig_mid_SYNTHETIC_VOICE_431','the provider id comes from the recorded message');
select is((select count(*)::int from public.service_claim_instagram_voice_recovery()),0,'the recovery lease prevents duplicate request');
select throws_ok(format($$select public.service_complete_instagram_voice_recovery(%L,null,'https://lookaside.fbsbx.com/synthetic',false)$$,
 (select job_id from recovered)),'23514',null,'a missing recovery token cannot requeue');
select throws_ok(format($$select public.service_complete_instagram_voice_recovery(%L,%L,'https://evil.example/synthetic',false)$$,
 (select job_id from recovered),(select recovery_token from recovered)),'23514',null,'non-Meta URL rejected by existing queue constraint');
select is((public.service_complete_instagram_voice_recovery((select job_id from recovered),(select recovery_token from recovered),
 'https://lookaside.fbsbx.com/ig_messaging_cdn/?synthetic=true',false)->>'requeued')::boolean,true,'fresh source requeues the same message');
select is((select count(*)::int from crm_private.communication_media_jobs j where j.id=(select job_id from recovered) and j.state='pending'),1,'one shared queue row');
select is((select count(*)::int from public.service_claim_instagram_voice_recovery()),0,'the admitted job cannot be recovered again');
select ok(not has_function_privilege('authenticated','public.service_claim_instagram_voice_recovery()','EXECUTE'),'browser cannot claim provider source');
select ok(not has_function_privilege('anon','public.service_complete_instagram_voice_recovery(uuid,uuid,text,boolean)','EXECUTE'),'anonymous cannot requeue source');
select * from finish(true);
rollback;
