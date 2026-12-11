-- Local disposable database only. The transaction contains synthetic fixtures.
\set ON_ERROR_STOP on
begin;
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('da111111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','Synthetic long text','{}',true),
('da222222-2222-4222-8222-222222222222','a2222222-2222-4222-8222-222222222222','whatsapp','meta_cloud_api','kristina-production','Synthetic long text','{}',true);
create temp table long_cases(n int,body text);
insert into long_cases select n,left(repeat(E'### Synthetic design\n**Contrast:** deep shadows.\nhttps://example.invalid/ref\n',1000),n)
from unnest(array[4095,4096,4097,8192,16384,32768,65536]) n;
insert into long_cases values (4098,repeat('😀',4098)),(8200,'  '||repeat('x',8196)||'  ');
\if :candidate
select lives_ok(format('select public.record_whatsapp_inbound_message(%L,%L,%L,%L,%L,%L,%L)',
 'a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080',
 'wamid.SYNTHETICLONG'||n,'2026-08-15 07:00:00+00','text',body),
 'persist complete text at fixture '||n) from long_cases order by n;
select is((select m.body from public.communication_messages m where m.provider_message_id='wamid.SYNTHETICLONG'||c.n and m.artist_id='a1111111-1111-4111-8111-111111111111'),c.body,'canonical full body '||c.n) from long_cases c order by n;
select is((select m.body from public.whatsapp_messages m where m.provider_message_id='wamid.SYNTHETICLONG'||c.n),c.body,'legacy view full body '||c.n) from long_cases c order by n;
select is((public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONG8192','2026-08-15 07:00:00+00','text',(select body from long_cases where n=8192))->>'changed')::boolean,false,'replay acknowledges existing complete message');
select is((select count(*) from public.communication_messages where provider_message_id='wamid.SYNTHETICLONG8192'),1::bigint,'no replay duplication');
-- The same provider ID must not acknowledge a different long body or
-- advance the conversation clock when the conflict rolls back.
select last_inbound_at::text as saved_inbound_clock from public.communication_conversations
where artist_id='a1111111-1111-4111-8111-111111111111' and external_contact_id='447700910080' \gset
select throws_ok($$select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONG8192','2026-08-15 07:00:00+00','text',repeat('z',8192))$$,'23514',null,'same ID with different long body must not ACK');
select throws_ok($$select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONG8192','2026-08-15 07:01:00+00','text','different short body')$$,'23514',null,'same long ID cannot silently become a short text');
select throws_ok(format('select public.record_whatsapp_inbound_message(%L,%L,%L,%L,%L,%L,%L)','a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONG8192','2026-08-15 07:01:00+00','text',(select body from long_cases where n=8192)),'23514',null,'same long ID cannot silently change timestamp');
select is((select body from public.communication_messages where provider_message_id='wamid.SYNTHETICLONG8192' and artist_id='a1111111-1111-4111-8111-111111111111'),(select body from long_cases where n=8192),'conflicting retries preserve original bytes');
select is((select last_inbound_at::text from public.communication_conversations where artist_id='a1111111-1111-4111-8111-111111111111' and external_contact_id='447700910080'),:'saved_inbound_clock','conflicting retry rolls back conversation clock');

select throws_ok($$select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONGOVER','2026-08-15 07:00:00+00','text',repeat('x',65537))$$,'22023','a valid text message body is required','over character budget rejected without truncation');
select throws_ok($$select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONGESC','2026-08-15 07:00:00+00','text',repeat(chr(1),16385))$$,'22023','a valid text message body is required','over serialized byte budget rejected without truncation');
select throws_ok($$select public.record_communication_inbound_message('a1111111-1111-4111-8111-111111111111','instagram','vladimir-production','123456789','wamid.SYNTHETICLONGIG','2026-08-15 07:00:00+00','text',repeat('x',4097))$$,'22023','a valid text message body is required','Instagram limit unchanged');
select is((select count(*) from public.communication_messages where provider_message_id in ('wamid.SYNTHETICLONGOVER','wamid.SYNTHETICLONGESC','wamid.SYNTHETICLONGIG')),0::bigint,'rejected events not truncated into rows');
select lives_ok($$select public.record_whatsapp_inbound_message('a2222222-2222-4222-8222-222222222222','kristina-production','447700910081','wamid.SYNTHETICLONG8192','2026-08-15 07:00:00+00','text',repeat('k',8192))$$,'same provider identifier independent artist');
select is((select count(*) from public.communication_messages where provider_message_id='wamid.SYNTHETICLONG8192'),2::bigint,'separate artist identities remain isolated');
select ok(not has_function_privilege('authenticated','public.record_communication_inbound_message(uuid,text,text,text,text,timestamptz,text,text,jsonb,jsonb)','EXECUTE'),'browser ingestion permission unchanged');
select ok(not has_function_privilege('anon','public.record_whatsapp_inbound_message(uuid,text,text,text,timestamptz,text,text)','EXECUTE'),'anonymous ingestion permission unchanged');
select throws_ok($$update public.communication_messages set message_type='image' where artist_id='a1111111-1111-4111-8111-111111111111' and provider_message_id='wamid.SYNTHETICLONG8192'$$,'23514',null,'extended table limit does not apply to non-text');

\else
select lives_ok($$select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONG4096','2026-08-15 07:00:00+00','text',repeat('x',4096))$$,'old installed RPC accepts 4096');
select throws_ok($$select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICLONG4097','2026-08-15 07:00:00+00','text',repeat('x',4097))$$,'22023','a valid text message body is required','old installed RPC rejects 4097');
select is((select count(*) from public.communication_messages where provider_message_id='wamid.SYNTHETICLONG4097'),0::bigint,'old rejected text never stored');
\endif
select * from finish();
rollback;
