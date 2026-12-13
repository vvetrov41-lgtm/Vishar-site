-- Recovery candidate installed only in rollback-only CI. Normal capture
-- stays blocked by bindings.gap throughout this inventory. The caller must
-- establish the verified profile anchor and account binding before starting.
create table muse_inbound.recovery_inventory (
  generation uuid primary key,
  binding_id uuid not null unique references muse_inbound.bindings(id),
  anchor text not null check(anchor ~ '^[1-9][0-9]{0,39}$'),
  page text not null default '',
  phase text not null default 'inventory' check(phase in ('inventory','inventory_exhausted')),
  revision bigint not null default 0,
  epoch bigint not null default 0,
  lease_until timestamptz not null default '-infinity',
  original_revision bigint not null,
  original_cursor text not null,
  original_page text not null
);
create table muse_inbound.recovery_tokens (
  generation uuid references muse_inbound.recovery_inventory(generation),
  token_digest bytea not null,
  primary key(generation,token_digest)
);
alter table muse_inbound.recovery_inventory enable row level security;
alter table muse_inbound.recovery_tokens enable row level security;
revoke all on muse_inbound.recovery_inventory,muse_inbound.recovery_tokens from public,anon,authenticated,service_role;

create function muse_inbound.start_recovery_inventory(p_binding uuid,p_generation uuid,p_anchor text)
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
 select * into r from muse_inbound.recovery_inventory where binding_id=p_binding for update;
 if found then
   if r.generation=p_generation and r.anchor=p_anchor then return 'existing'; end if;
   raise exception 'recovery_already_exists';
 end if;
 insert into muse_inbound.recovery_inventory(generation,binding_id,anchor,original_revision,original_cursor,original_page)
 values(p_generation,p_binding,p_anchor,b.revision,b.cursor,b.page);
 return 'started';
end;
$$;

create function muse_inbound.claim_recovery_inventory(p_binding uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog
as $$
declare a uuid; b muse_inbound.bindings%rowtype; r muse_inbound.recovery_inventory%rowtype;
begin
 a:=muse_inbound.verified_gmail_route(p_binding);
 perform 1 from muse_inbound.accounts where id=a for update;
 select * into b from muse_inbound.bindings where id=p_binding and account_id=a for update;
 select * into r from muse_inbound.recovery_inventory where binding_id=p_binding for update;
 if not found or not b.active or not b.gap or b.revision<>r.original_revision
 then return jsonb_build_object('state','review_required','reason','recovery_unavailable'); end if;
 if r.phase<>'inventory' then return jsonb_build_object('state','review_required','reason','inventory_exhausted_not_reconciled'); end if;
 if r.lease_until>clock_timestamp() then return jsonb_build_object('state','idle'); end if;
 update muse_inbound.recovery_inventory set epoch=epoch+1,lease_until=clock_timestamp()+interval '60 seconds'
 where generation=r.generation returning * into r;
 return jsonb_build_object('state','claimed','revision',r.revision::text,'epoch',r.epoch::text,
 'lease_until',r.lease_until,'checkpoint',jsonb_build_object('generation',r.generation,'anchor',r.anchor,'page',nullif(r.page,''),'phase',r.phase));
end;
$$;

create function muse_inbound.commit_recovery_inventory(p_binding uuid,p_generation uuid,p_revision bigint,p_epoch bigint,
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
 select * into r from muse_inbound.recovery_inventory where binding_id=p_binding for update;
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
