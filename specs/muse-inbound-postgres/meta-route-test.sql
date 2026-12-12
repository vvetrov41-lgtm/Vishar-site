\set ON_ERROR_STOP on
begin;
\ir meta-route.sql
select set_config('request.jwt.claims','{"role":"service_role"}',true);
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


set local role service_role;
do $$
declare r jsonb;
begin
 r:=public.service_capture_muse_meta_refs('a1111111-1111-4111-8111-111111111111','whatsapp',50);
 if r->>'state'<>'disabled' then raise exception 'implicit enrollment'; end if;
end;
$$;
reset role;
insert into muse_inbound.meta_capture_policy(artist_id,channel,enabled,inventory_from)
values('a1111111-1111-4111-8111-111111111111','whatsapp',true,now()-interval '2 hours'),
('a1111111-1111-4111-8111-111111111111','instagram',false,now()-interval '2 hours');
set local role service_role;
do $$
declare r jsonb;
begin
 r:=public.service_capture_muse_meta_refs('a1111111-1111-4111-8111-111111111111','whatsapp',1);
 if r<> '{"state":"captured","count":1,"coverage":"partial"}'::jsonb then raise exception 'scope capture failed'; end if;
 r:=public.service_capture_muse_meta_refs('a1111111-1111-4111-8111-111111111111','whatsapp',50);
 if r->>'count'<>'0' then raise exception 'duplicate capture'; end if;
 r:=public.service_capture_muse_meta_refs('a1111111-1111-4111-8111-111111111111','instagram',50);
 if r->>'state'<>'disabled' then raise exception 'disabled channel captured'; end if;
 r:=public.service_capture_muse_meta_refs('a2222222-2222-4222-8222-222222222222','whatsapp',50);
 if r->>'state'<>'disabled' then raise exception 'unenrolled artist captured'; end if;
end;
$$;
reset role;
update muse_inbound.meta_capture_policy set enabled=true where channel='instagram';
set local role service_role;
do $$
declare r jsonb;
begin
 r:=public.service_capture_muse_meta_refs('a1111111-1111-4111-8111-111111111111','instagram',50);
 if r->>'count'<>'1' then raise exception 'attachment-only inbound lost'; end if;
end;
$$;
reset role;
do $$
begin
 if (select count(*) from muse_inbound.meta_refs)<>2
 or exists(select 1 from muse_inbound.meta_refs where artist_id<>'a1111111-1111-4111-8111-111111111111' or account_provenance<>'unverified' or state<>'pending_review')
 then raise exception 'scope or state leak'; end if;
 if exists(select 1 from (values('anon'),('authenticated')) r(role_name)
 where has_function_privilege(r.role_name,'public.service_capture_muse_meta_refs(uuid,text,integer)','EXECUTE'))
 then raise exception 'browser execute grant'; end if;
 if has_table_privilege('service_role','muse_inbound.meta_capture_policy','UPDATE')
 then raise exception 'policy bypass'; end if;
 raise notice 'Meta backend capture authorization assertions passed';
end;
$$;
rollback;
