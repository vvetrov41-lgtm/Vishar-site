\set ON_ERROR_STOP on
begin;
-- Test the installed canonical migration; never re-source the candidate SQL.
insert into auth.users(id,email) values
 ('39222222-2222-4222-8222-222222222222','triage.manager@example.test');
insert into public.profiles(id,email,role,is_active) values
 ('39222222-2222-4222-8222-222222222222','triage.manager@example.test','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_sessions,can_manage_integrations,is_active) values
 ('39222222-2222-4222-8222-222222222222','a1111111-1111-4111-8111-111111111111','manager',true,true,true);
insert into muse_inbound.accounts values
 ('f1563000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','gmail','synthetic-a'),
 ('f1563000-0000-4000-8000-000000000002','a2222222-2222-4222-8222-222222222222','gmail','synthetic-b');
insert into muse_inbound.messages(account_id,message_id,thread_id)
select 'f1563000-0000-4000-8000-000000000001','synthetic-message-'||i,'synthetic-thread-'||i from generate_series(1,70) i;
insert into muse_inbound.messages(account_id,message_id,thread_id)
values ('f1563000-0000-4000-8000-000000000002','synthetic-message-1','private-other-thread');
insert into muse_inbound.meta_refs(source_message_id,artist_id,channel) values
 ('f1563000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','whatsapp');

-- Select actual opaque-order positions, rather than assuming provider IDs sort
-- the same way. Persist both a lead and a non-client beyond the first page.
do $$
declare row_id text; i integer; ev uuid; category text; reason text;
begin
 for i in 67..70 loop
  select message_id into row_id from muse_inbound.messages
  where account_id='f1563000-0000-4000-8000-000000000001'
  order by encode(sha256(convert_to('gmail:'||account_id::text||':'||message_id,'UTF8')),'hex') collate "C"
  offset (i-1) limit 1;
  ev:=('f1573000-0000-4000-8000-0000000000'||i)::uuid;
  perform muse_inbound.register_delivery('a1111111-1111-4111-8111-111111111111','f1563000-0000-4000-8000-000000000001',row_id,ev);
  perform muse_inbound.record_delivery_admission('a1111111-1111-4111-8111-111111111111',ev,'cls:synthetic-'||i||':rev1:'||repeat('a',64),repeat('b',64));
  if i=69 then
   perform muse_inbound.persist_delivery_result('a1111111-1111-4111-8111-111111111111',ev,'cls:synthetic-'||i||':rev1:'||repeat('a',64),repeat('b',64),repeat('c',64),'{"state":"pending_review","reason":"model_timeout","visible":true}'::jsonb);
  elsif i=70 then
   -- Simulate unexpected malformed stored data, not accepted by the writer.
   -- The reader must remain fail-open and never expose arbitrary content.
   update muse_inbound.classification_delivery set result_digest=repeat('c',64),
    decision='{"state":"shadow_suggestion","category":"personal","confidence":"invalid","reason_code":"personal_context","visible":true,"body":"private-marker"}'::jsonb where event_id=ev;
  else
   category:=case when i=67 then 'new_enquiry' else 'personal' end;
   reason:=case when i=67 then 'tattoo_request' else 'personal_context' end;
   perform muse_inbound.persist_delivery_result('a1111111-1111-4111-8111-111111111111',ev,'cls:synthetic-'||i||':rev1:'||repeat('a',64),repeat('b',64),repeat('c',64),jsonb_build_object('state','shadow_suggestion','category',category,'confidence',0.95,'reason_code',reason,'visible',true));
  end if;
 end loop;
 -- Deliberately no adapter receipt: a durable CRM decision already exists.
 if exists(select 1 from muse_inbound.classification_delivery where acknowledged_at is not null) then raise exception 'unexpected receipt'; end if;
end;
$$;
select muse_inbound.register_delivery('a2222222-2222-4222-8222-222222222222','f1563000-0000-4000-8000-000000000002','synthetic-message-1','f1573000-0000-4000-8000-000000000099');
select muse_inbound.record_delivery_admission('a2222222-2222-4222-8222-222222222222','f1573000-0000-4000-8000-000000000099','cls:synthetic-other:rev1:'||repeat('a',64),repeat('b',64));
select muse_inbound.persist_delivery_result('a2222222-2222-4222-8222-222222222222','f1573000-0000-4000-8000-000000000099','cls:synthetic-other:rev1:'||repeat('a',64),repeat('b',64),repeat('c',64),'{"state":"shadow_suggestion","category":"marketing_spam","confidence":0.95,"reason_code":"promotion","visible":true}'::jsonb);
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"39222222-2222-4222-8222-222222222222","role":"authenticated"}',true);
do $$
declare first_page jsonb; tail jsonb; meta jsonb; denied boolean:=false;
begin
 first_page:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',null);
 tail:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',first_page->>'next_cursor');
 if jsonb_array_length(first_page->'rows')<>66 or jsonb_array_length(tail->'rows')<>4
 or tail->'next_cursor' is distinct from 'null'::jsonb
 or (select count(distinct v->>'id') from jsonb_array_elements((first_page->'rows')||(tail->'rows')) v)<>70 then raise exception 'paging regression'; end if;
 if exists(select 1 from jsonb_array_elements(first_page->'rows') v where v->>'decision_state'<>'pending_review') then raise exception 'first page classification leak'; end if;
 if tail->'rows'->0->>'category' is distinct from 'new_enquiry' or tail->'rows'->0->>'decision_state' is distinct from 'shadow_suggestion'
 or tail->'rows'->1->>'category' is distinct from 'personal' or tail->'rows'->1->>'decision_state' is distinct from 'shadow_suggestion'
 or tail->'rows'->2->>'category' is distinct from 'uncertain' or tail->'rows'->2->>'decision_state' is distinct from 'pending_review'
 or tail->'rows'->3->>'category' is distinct from 'uncertain' or tail->'rows'->3->>'decision_state' is distinct from 'pending_review'
 then raise exception 'durable shadow projection regression'; end if;
 if (first_page::text||tail::text) ~ 'synthetic-message|synthetic-thread|private-marker|private-other|f1563000|f1573000|a2222222|marketing_spam|reason_code|confidence|digest|adapter_key' then raise exception 'private decision or scope leak'; end if;
 if tail->'complete' is distinct from 'false'::jsonb then raise exception 'incorrect coverage'; end if;
 meta:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','whatsapp',null);
 if jsonb_array_length(meta->'rows')<>1 or meta->'rows'->0->>'decision_state' is distinct from 'pending_review' then raise exception 'Meta must remain reviewable'; end if;
 begin perform public.get_muse_inbound_review_snapshot('a2222222-2222-4222-8222-222222222222','gmail',null);
 exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'cross artist allowed'; end if;
 raise notice '70 references traversed; second-page lead, personal and fail-open cases preserved without private data';
end;
$$;
reset role;
-- JSON scalars are not accepted by the writer either. Guard the projection
-- against a corrupt historical value without evaluating object-only operators.
update muse_inbound.classification_delivery set decision='"private-scalar"'::jsonb
 where event_id='f1573000-0000-4000-8000-000000000070';
set local role authenticated;
do $$
declare first_page jsonb; tail jsonb;
begin
 first_page:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',null);
 tail:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',first_page->>'next_cursor');
 if tail->'rows'->3->>'decision_state' is distinct from 'pending_review'
 or tail->'rows'->3->>'category' is distinct from 'uncertain'
 or tail::text like '%private-scalar%' then raise exception 'scalar fail-open regression'; end if;
end;
$$;
reset role;
rollback;
