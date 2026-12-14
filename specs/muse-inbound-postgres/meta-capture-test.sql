\set ON_ERROR_STOP on
begin;
\ir queue-candidate.sql
\ir meta-capture.sql
select set_config('request.jwt.claims','{"role":"service_role"}',true);

-- Local synthetic fixtures only; the artist IDs are canonical seed IDs already
-- used in existing supabase/tests/219_communications_core.sql.
insert into public.communication_conversations
(id,artist_id,channel,integration_key,external_contact_id)
values
('f1554000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700909811'),
('f1554000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','instagram','vladimir-instagram','99155401'),
('f1554000-0000-4000-8000-000000000003','a2222222-2222-4222-8222-222222222222','whatsapp','kristina-production','447700909812');

insert into public.communication_messages
(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_message_id,created_at)
values
('f1554001-0000-4000-8000-000000000001','f1554000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','Synthetic price question','synthetic-1554-a',now()-interval '1 hour'),
('f1554001-0000-4000-8000-000000000002','f1554000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','instagram','inbound','contact','received','image',null,'synthetic-1554-b',now()),
('f1554001-0000-4000-8000-000000000003','f1554000-0000-4000-8000-000000000003','a2222222-2222-4222-8222-222222222222','whatsapp','inbound','contact','received','text','Synthetic other artist','synthetic-1554-a',now()),
('f1554001-0000-4000-8000-000000000004','f1554000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','outbound','provider_app','sent','text','Synthetic outgoing','synthetic-1554-out',now());

do $$
declare
 a uuid := 'a1111111-1111-4111-8111-111111111111';
 b uuid := 'a2222222-2222-4222-8222-222222222222';
 n integer;
begin
 n := muse_inbound_candidate.capture_meta_refs(a,1);
 if n <> 1 then raise exception 'bounded page failed'; end if;
 n := muse_inbound_candidate.capture_meta_refs(a,50);
 if n <> 1 then raise exception 'second page failed'; end if;
 if muse_inbound_candidate.capture_meta_refs(a,50) <> 0 then raise exception 'replay duplicated'; end if;
 if (select count(*) from muse_inbound_candidate.meta_refs where artist_id=a and state='pending_review' and account_provenance='unverified') <> 2
    or not exists(select 1 from muse_inbound_candidate.meta_refs where channel='instagram')
    or exists(select 1 from muse_inbound_candidate.meta_refs where artist_id=b or source_message_id='f1554001-0000-4000-8000-000000000004')
 then raise exception 'inbound/media/scope boundary failed'; end if;
 if muse_inbound_candidate.capture_meta_refs(b,50) <> 1 then raise exception 'other artist failed'; end if;
end;
$$;

-- A late commit with an older timestamp is not skipped by a high-water cursor.
insert into public.communication_messages
(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_message_id,created_at)
values
('f1554001-0000-4000-8000-000000000005','f1554000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','Synthetic late message','synthetic-1554-late',now()-interval '2 days');

do $$
declare
 n integer;
begin
 -- Use separate statements: a read in the same expression as a volatile
 -- function write can observe the expression's earlier MVCC snapshot.
 n := muse_inbound_candidate.capture_meta_refs('a1111111-1111-4111-8111-111111111111',50);
 if n <> 1 then raise exception 'late capture count mismatch: %', n; end if;
 if not exists(select 1 from muse_inbound_candidate.meta_refs where source_message_id='f1554001-0000-4000-8000-000000000005')
 then raise exception 'late message reference missing'; end if;
 if muse_inbound_candidate.capture_meta_refs('a1111111-1111-4111-8111-111111111111',50) <> 0 then
   raise exception 'late message replay duplicated';
 end if;
 if exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(role_name)
   where has_table_privilege(r.role_name,'muse_inbound_candidate.meta_refs','SELECT')
      or has_function_privilege(r.role_name,'muse_inbound_candidate.capture_meta_refs(uuid,integer)','EXECUTE'))
 then raise exception 'Meta reference access leak'; end if;
 raise notice 'Meta committed-row discovery assertions passed';
end;
$$;
rollback;
