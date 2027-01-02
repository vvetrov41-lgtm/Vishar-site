-- Exact 508 finite continuation: synthetic reservations only, rolled back.
begin;
select plan(1);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.clients(id,full_name,email)
values('f4391111-1111-4111-8111-111111111111','Synthetic continuation','clef-439@example.test');
insert into public.communication_conversations(id,artist_id,channel,client_id,link_state,integration_key,external_contact_id)
values('f4396111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp',
 'f4391111-1111-4111-8111-111111111111','linked','vladimir-production','447700900439');
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,body,provider_timestamp,provider_message_id)
values('f4397111-1111-4111-8111-111111111111','f4396111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','Synthetic older message',
 clock_timestamp()-interval '2 hours','wamid.439-old');
insert into crm_private.communication_message_accounts(message_id,integration_key)
values('f4397111-1111-4111-8111-111111111111','vladimir-production');
select crm_private.record_account_evidence('f4397111-1111-4111-8111-111111111111',repeat('a',64));
insert into public.crm_agent_jobs(id,artist_id,workspace_id,client_id,job_type,source_event_id,snapshot_hash,status,attempts)
select 'f4398111-1111-4111-8111-111111111111',a.id,a.workspace_id,'f4391111-1111-4111-8111-111111111111',
 'refresh_client_ai_state','clef-439:event',crm_private.client_ai_watermark(a.id,'f4391111-1111-4111-8111-111111111111'),'pending',0
from public.artists a where a.id='a1111111-1111-4111-8111-111111111111';
update crm_private.conversation_reply_evidence_admission set writer_since=clock_timestamp()-interval '1 day';
update crm_private.clef_reply_shadow_residual_admission set
 artist_id='a1111111-1111-4111-8111-111111111111',integration_key='vladimir-production',channel='whatsapp',
 enabled=true,expires_at=clock_timestamp()+interval '6 days' where singleton;
update crm_private.clef_reply_shadow_residual_admission set enabled=false where singleton;
insert into crm_private.clef_reply_shadow_budget_ledger(event_hash,budget_identity,reserved_at,neurons)
select encode(sha256(convert_to('fixture-439-old-'||n,'UTF8')),'hex'),
 'clef2-v41-owner-20261230',clock_timestamp()-interval '40 days',1430 from generate_series(1,6) n;
do $$
declare
 in_window boolean := clock_timestamp() >= timestamptz '2027-01-02 19:50:00+00'
   and clock_timestamp() < timestamptz '2027-01-03 19:50:00+00' - interval '10 seconds';
 lease uuid;
 message uuid;
 outcome text;
 expected_count integer;
begin
 -- The old identity still refuses a renewal past the fixed cutoff.
 update crm_private.clef_reply_shadow_admission set
   budget_identity='clef2-v41-owner-20261230',daily_call_limit=3,daily_neuron_limit=4290,
   monthly_call_limit=12,monthly_neuron_limit=17160,
   expires_at=clock_timestamp()+interval '47 hours' where singleton;
 update public.crm_agent_jobs set status='processing',lease_token=gen_random_uuid(),
   lease_until=clock_timestamp()+interval '5 minutes',created_at=clock_timestamp(),
   snapshot_hash=crm_private.client_ai_watermark(artist_id,client_id)
 where id='f4398111-1111-4111-8111-111111111111' returning lease_token into lease;
 assert public.service_reserve_clef_reply_shadow_paid_v41('f4398111-1111-4111-8111-111111111111',lease)->>'status'='budget';
 assert (select count(*) from crm_private.clef_reply_shadow_budget_ledger)=6;
 update crm_private.clef_reply_shadow_admission set expires_at=case when in_window
   then least(clock_timestamp()+interval '23 hours',timestamptz '2027-01-03 19:50:00+00')
   else clock_timestamp()+interval '23 hours' end where singleton;
 update public.crm_agent_jobs set lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',
   created_at=clock_timestamp(),snapshot_hash=crm_private.client_ai_watermark(artist_id,client_id)
 where id='f4398111-1111-4111-8111-111111111111' returning lease_token into lease;
 outcome:=public.service_reserve_clef_reply_shadow_paid_v41('f4398111-1111-4111-8111-111111111111',lease)->>'status';
 assert outcome=case when in_window then 'ineligible' else 'budget' end;
 for i in 1..4 loop
   message:=gen_random_uuid();
   insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,body,provider_timestamp,provider_message_id)
   values(message,'f4396111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
    'whatsapp','inbound','contact','received','Synthetic fresh message',clock_timestamp(),'wamid.439-'||i);
   insert into crm_private.communication_message_accounts(message_id,integration_key) values(message,'vladimir-production');
   perform crm_private.record_account_evidence(message,repeat('a',64));
   update public.crm_agent_jobs set lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',
     created_at=clock_timestamp(),snapshot_hash=crm_private.client_ai_watermark(artist_id,client_id)
   where id='f4398111-1111-4111-8111-111111111111' returning lease_token into lease;
   outcome:=public.service_reserve_clef_reply_shadow_paid_v41('f4398111-1111-4111-8111-111111111111',lease)->>'status';
   assert outcome=case when in_window and i<=3 then 'reserved' else 'budget' end;
   if in_window and i=1 then
     assert public.service_reserve_clef_reply_shadow_paid_v41('f4398111-1111-4111-8111-111111111111',lease)->>'status'='replayed';
   end if;
 end loop;
 expected_count:=case when in_window then 9 else 6 end;
 assert (select count(*) from crm_private.clef_reply_shadow_budget_ledger)=expected_count;
 assert (select sum(neurons) from crm_private.clef_reply_shadow_budget_ledger)=1430*expected_count;
 assert (select count(*) from crm_private.clef_reply_shadow_evidence)=expected_count-6;
 assert not (select enabled from crm_private.clef_reply_shadow_residual_admission where singleton);
 assert not exists(select 1 from crm_private.client_reply_marks where client_id='f4391111-1111-4111-8111-111111111111');
end $$;
select pass('fixed continuation window, fresh-only, no replay, max three additional reservations and no reply marks');
select * from finish();
rollback;
