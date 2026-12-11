-- Rollback-only prototype, not a migration or authorization to resume Gmail.
-- Existing generation PK and enrollment FK remain intact. Every operation
-- selects the current frozen binding revision under the existing lock order.
alter table muse_inbound.recovery_inventory drop constraint recovery_inventory_binding_id_key;
alter table muse_inbound.recovery_inventory add constraint recovery_inventory_binding_revision_key unique(binding_id,original_revision);
create or replace function muse_inbound.start_recovery_inventory(p_binding uuid,p_generation uuid,p_anchor text)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare a uuid; b muse_inbound.bindings%rowtype; r muse_inbound.recovery_inventory%rowtype;
begin
 if p_generation is null or p_anchor is null or p_anchor !~ '^[1-9][0-9]{0,39}$'
 then raise exception 'invalid_anchor'; end if;
 a:=muse_inbound.verified_gmail_route(p_binding);
 perform 1 from muse_inbound.accounts where id=a for update;
 select * into b from muse_inbound.bindings where id=p_binding and account_id=a for update;
 if not found or not b.active or not b.gap or p_anchor::numeric<b.cursor::numeric
 then raise exception 'recovery_not_allowed'; end if;
 select * into r from muse_inbound.recovery_inventory where binding_id=p_binding and original_revision=b.revision for update;
 if found then
   if r.generation=p_generation and r.anchor=p_anchor and r.original_cursor=b.cursor and r.original_page=b.page then return 'existing'; end if;
   raise exception 'recovery_already_exists';
 end if;
 if exists(select 1 from muse_inbound.recovery_inventory where binding_id=p_binding and original_revision>b.revision) then raise exception 'recovery_revision_regressed'; end if;
 if exists(select 1 from muse_inbound.recovery_inventory where generation=p_generation) then raise exception 'recovery_generation_reused'; end if;
 insert into muse_inbound.recovery_inventory(generation,binding_id,anchor,original_revision,original_cursor,original_page)
 values(p_generation,p_binding,p_anchor,b.revision,b.cursor,b.page);
 return 'started';
end;
$$;

create or replace function muse_inbound.claim_recovery_inventory(p_binding uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog
as $$
declare a uuid; b muse_inbound.bindings%rowtype; r muse_inbound.recovery_inventory%rowtype;
begin
 a:=muse_inbound.verified_gmail_route(p_binding);
 perform 1 from muse_inbound.accounts where id=a for update;
 select * into b from muse_inbound.bindings where id=p_binding and account_id=a for update;
 select * into r from muse_inbound.recovery_inventory where binding_id=p_binding and original_revision=b.revision for update;
 if not found or not b.active or not b.gap or b.revision<>r.original_revision or b.cursor<>r.original_cursor or b.page<>r.original_page
 then return jsonb_build_object('state','review_required','reason','recovery_unavailable'); end if;
 if r.phase<>'inventory' then return jsonb_build_object('state','review_required','reason','inventory_exhausted_not_reconciled'); end if;
 if r.lease_until>clock_timestamp() then return jsonb_build_object('state','idle'); end if;
 update muse_inbound.recovery_inventory set epoch=epoch+1,lease_until=clock_timestamp()+interval '60 seconds'
 where generation=r.generation returning * into r;
 return jsonb_build_object('state','claimed','revision',r.revision::text,'epoch',r.epoch::text,
 'lease_until',r.lease_until,'checkpoint',jsonb_build_object('generation',r.generation,'anchor',r.anchor,'page',nullif(r.page,''),'phase',r.phase));
end;
$$;

create or replace function muse_inbound.commit_recovery_inventory(p_binding uuid,p_generation uuid,p_revision bigint,p_epoch bigint,
 p_anchor text,p_page text,p_next_page text,p_refs jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare a uuid; b muse_inbound.bindings%rowtype; r muse_inbound.recovery_inventory%rowtype;
 item jsonb; mid text; tid text; existing text; digest bytea;
begin
 if p_generation is null or p_revision is null or p_epoch is null or p_anchor is null
    or p_refs is null or jsonb_typeof(p_refs)<>'array'
    or length(coalesce(p_page,''))>4096 or length(coalesce(p_next_page,''))>4096
    or coalesce(p_page,'') ~ '[[:space:][:cntrl:]]' or coalesce(p_next_page,'') ~ '[[:space:][:cntrl:]]'
    or (p_next_page is not null and (p_next_page='' or p_next_page=p_page))
 then raise exception 'invalid_inventory_page'; end if;
 if jsonb_array_length(p_refs)>100 then raise exception 'inventory_page_too_large'; end if;
 a:=muse_inbound.verified_gmail_route(p_binding);
 perform 1 from muse_inbound.accounts where id=a for update;
 select * into b from muse_inbound.bindings where id=p_binding and account_id=a for update;
 select * into r from muse_inbound.recovery_inventory where binding_id=p_binding and original_revision=b.revision for update;
 if not found or not b.active or not b.gap or b.revision<>r.original_revision or b.cursor<>r.original_cursor
    or b.page<>r.original_page or r.generation<>p_generation or r.revision<>p_revision
    or r.epoch<>p_epoch or r.anchor<>p_anchor or r.page<>coalesce(p_page,'')
    or r.phase<>'inventory' or r.lease_until<=clock_timestamp()
 then raise exception 'stale_recovery'; end if;
 if p_next_page is not null then
   digest:=sha256(convert_to(p_next_page,'UTF8'));
   insert into muse_inbound.recovery_tokens values(p_generation,digest) on conflict do nothing;
   if not found then raise exception 'inventory_token_cycle'; end if;
 end if;
 for item in select value from jsonb_array_elements(p_refs) loop
   if jsonb_typeof(item)<>'object' then raise exception 'invalid_inventory_reference'; end if;
   if not(item?'message_id' and item?'thread_id') or (item-'message_id'-'thread_id')<>'{}'::jsonb
      or jsonb_typeof(item->'message_id')<>'string' or jsonb_typeof(item->'thread_id')<>'string'
   then raise exception 'invalid_inventory_reference'; end if;
   mid:=item->>'message_id';tid:=item->>'thread_id';
   if mid !~ '^[A-Za-z0-9_-]{4,255}$' or tid !~ '^[A-Za-z0-9_-]{4,255}$' then raise exception 'invalid_inventory_reference'; end if;
   insert into muse_inbound.messages(account_id,message_id,thread_id) values(a,mid,tid) on conflict do nothing;
   select thread_id into existing from muse_inbound.messages where account_id=a and message_id=mid;
   if not found or existing<>tid then raise exception 'thread_conflict'; end if;
   insert into muse_inbound.observations values(p_binding,a,mid) on conflict do nothing;
 end loop;
 update muse_inbound.recovery_inventory set page=coalesce(p_next_page,''),revision=revision+1,
    phase=case when p_next_page is null then 'inventory_exhausted' else 'inventory' end,
    lease_until=clock_timestamp()
 where generation=p_generation and revision=p_revision and epoch=p_epoch and lease_until>clock_timestamp();
 if not found then raise exception 'stale_recovery'; end if;
 return 'committed';
end;
$$;
revoke all on function muse_inbound.start_recovery_inventory(uuid,uuid,text),
 muse_inbound.claim_recovery_inventory(uuid),muse_inbound.commit_recovery_inventory(uuid,uuid,bigint,bigint,text,text,text,jsonb)
 from public,anon,authenticated,service_role;


create or replace function muse_inbound.enroll_gmail_initial(p_artist uuid,p_key text,p_mailbox text,p_subject text,p_anchor text,p_account uuid,p_binding uuid,p_generation uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog
as $$
declare i uuid; d text; old muse_inbound.gmail_enrollment%rowtype; b muse_inbound.bindings%rowtype; r muse_inbound.recovery_inventory%rowtype;
begin
 if p_artist is null or p_key is null or p_key !~ '^google_gmail_[a-z0-9_-]{2,60}$'
 or p_mailbox is null or p_mailbox<>lower(btrim(p_mailbox)) or length(p_mailbox) not between 3 and 254
 or p_subject is null or p_subject !~ '^[!-~]{1,255}$'
 or p_anchor is null or p_anchor !~ '^[1-9][0-9]{0,39}$'
 or p_account is null or p_binding is null or p_generation is null
 then raise exception 'invalid_enrollment'; end if;
 select ai.id into i from public.artist_integrations ai join crm_private.artist_state s on s.artist_id=ai.artist_id and s.is_active
 where ai.artist_id=p_artist and ai.integration_key=p_key and ai.integration_type='email'::public.artist_integration_type
 and ai.provider='google' and ai.is_enabled and lower(btrim(ai.external_account_label))=p_mailbox for update of ai;
 if not found then raise exception using errcode='42501',message='gmail_route_unverified'; end if;
 d:=encode(sha256(convert_to('google:'||p_subject,'UTF8')),'hex');
 select * into old from muse_inbound.gmail_enrollment where integration_id=i for update;
 if found then
   if old.provider_subject_digest<>d then raise exception 'provider_account_changed'; end if;
   select * into b from muse_inbound.bindings where id=old.binding_id;
   if not found or not b.active or not b.gap then raise exception 'enrollment_requires_review'; end if;
   if not exists(select 1 from muse_inbound.gmail_routes gr where gr.integration_id=i and gr.binding_id=b.id and gr.mailbox_email=p_mailbox) then raise exception 'enrollment_requires_review'; end if;
   select * into r from muse_inbound.recovery_inventory where binding_id=b.id and original_revision=b.revision and original_cursor=b.cursor and original_page=b.page;
   if not found then raise exception 'enrollment_requires_review'; end if;
   return jsonb_build_object('state','existing_pending_recovery','binding',old.binding_id,'generation',r.generation);
 end if;
 if exists(select 1 from muse_inbound.gmail_enrollment where provider_subject_digest=d)
 or exists(select 1 from muse_inbound.gmail_routes where integration_id=i)
 or exists(select 1 from muse_inbound.accounts where channel='gmail' and provider_account_key=d)
 then raise exception 'enrollment_requires_review'; end if;
 insert into muse_inbound.accounts(id,artist_id,channel,provider_account_key) values(p_account,p_artist,'gmail',d);
 insert into muse_inbound.bindings(id,account_id,active,cursor,page,revision,lease_epoch,lease_until,gap)
 values(p_binding,p_account,true,p_anchor,'',0,1,'-infinity',true);
 insert into muse_inbound.gmail_routes(binding_id,integration_id,mailbox_email) values(p_binding,i,p_mailbox);
 perform muse_inbound.start_recovery_inventory(p_binding,p_generation,p_anchor);
 insert into muse_inbound.gmail_enrollment(integration_id,account_id,binding_id,provider_subject_digest,generation)
 values(i,p_account,p_binding,d,p_generation);
 return jsonb_build_object('state','enrolled_pending_recovery','binding',p_binding,'generation',p_generation);
end;
$$;
revoke all on function muse_inbound.enroll_gmail_initial(uuid,text,text,text,text,uuid,uuid,uuid) from public,anon,authenticated,service_role;
