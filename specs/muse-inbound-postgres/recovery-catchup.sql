-- Disposable-CI candidate. Catch up from the frozen anchor only after
-- inventory exhaustion. Never clear the original gap automatically.
create table muse_inbound.recovery_catchup (
 generation uuid primary key references muse_inbound.recovery_inventory(generation),
 cursor text not null check(cursor ~ '^[1-9][0-9]{0,39}$'),
 page text not null default '',
 revision bigint not null default 0,
 epoch bigint not null default 0,
 lease_until timestamptz not null default '-infinity',
 state text not null default 'catchup' check(state in ('catchup','awaiting_review','history_expired'))
);
create table muse_inbound.catchup_tokens (
 generation uuid references muse_inbound.recovery_catchup(generation),
 digest bytea not null,
 primary key(generation,digest)
);
alter table muse_inbound.recovery_catchup enable row level security;
alter table muse_inbound.catchup_tokens enable row level security;
revoke all on muse_inbound.recovery_catchup,muse_inbound.catchup_tokens from public,anon,authenticated,service_role;

-- Lock in the same order as normal capture, and fence the original cursor.
create function muse_inbound.lock_catchup_source(p_binding uuid,p_generation uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog
as $$
declare a uuid; b muse_inbound.bindings%rowtype; r muse_inbound.recovery_inventory%rowtype;
begin
 a:=muse_inbound.verified_gmail_route(p_binding);
 perform 1 from muse_inbound.accounts where id=a for update;
 select * into b from muse_inbound.bindings where id=p_binding and account_id=a for update;
 if not found or not b.active or not b.gap then raise exception 'stale_recovery'; end if;
 select * into r from muse_inbound.recovery_inventory where binding_id=p_binding and generation=p_generation for update;
 if not found or r.phase<>'inventory_exhausted' or b.revision<>r.original_revision
 or b.cursor<>r.original_cursor or b.page<>r.original_page then raise exception 'stale_recovery'; end if;
 return a;
end;
$$;
create function muse_inbound.claim_recovery_catchup(p_binding uuid,p_generation uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog
as $$
declare c muse_inbound.recovery_catchup%rowtype;
begin
 perform muse_inbound.lock_catchup_source(p_binding,p_generation);
 insert into muse_inbound.recovery_catchup(generation,cursor)
 select generation,anchor from muse_inbound.recovery_inventory where generation=p_generation on conflict do nothing;
 select * into c from muse_inbound.recovery_catchup where generation=p_generation for update;
 if c.state<>'catchup' then return jsonb_build_object('state','review_required','reason',c.state); end if;
 if c.lease_until>clock_timestamp() then return jsonb_build_object('state','idle'); end if;
 update muse_inbound.recovery_catchup set epoch=epoch+1,lease_until=clock_timestamp()+interval '60 seconds'
 where generation=p_generation returning * into c;
 return jsonb_build_object('state','claimed','revision',c.revision::text,'epoch',c.epoch::text,'lease_until',c.lease_until,
 'checkpoint',jsonb_build_object('start',c.cursor,'page',nullif(c.page,'')));
end;
$$;
create function muse_inbound.commit_recovery_catchup(p_binding uuid,p_generation uuid,p_revision bigint,p_epoch bigint,
 p_cursor text,p_page text,p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare a uuid; c muse_inbound.recovery_catchup%rowtype; item jsonb; mid text; tid text; existing text;
begin
 if p_revision is null or p_epoch is null or p_cursor is null or p_next_cursor is null
 or p_cursor !~ '^[1-9][0-9]{0,39}$' or p_next_cursor !~ '^[1-9][0-9]{0,39}$'
 or p_refs is null or jsonb_typeof(p_refs)<>'array'
 or length(coalesce(p_page,''))>4096 or length(coalesce(p_next_page,''))>4096
 or coalesce(p_page,'') ~ '[[:space:][:cntrl:]]' or coalesce(p_next_page,'') ~ '[[:space:][:cntrl:]]'
 or (p_next_page is not null and (p_next_page='' or p_next_page=p_page or p_next_cursor<>p_cursor))
 then raise exception 'invalid_catchup_page'; end if;
 if p_next_cursor::numeric<p_cursor::numeric or jsonb_array_length(p_refs)>2000 then raise exception 'invalid_catchup_page'; end if;
 a:=muse_inbound.lock_catchup_source(p_binding,p_generation);
 select * into c from muse_inbound.recovery_catchup where generation=p_generation for update;
 if not found or c.state<>'catchup' or c.revision<>p_revision or c.epoch<>p_epoch or c.cursor<>p_cursor
 or c.page<>coalesce(p_page,'') or c.lease_until<=clock_timestamp() then raise exception 'stale_catchup'; end if;
 if p_next_page is not null then
 insert into muse_inbound.catchup_tokens values(p_generation,sha256(convert_to(p_next_page,'UTF8'))) on conflict do nothing;
 if not found then raise exception 'catchup_token_cycle'; end if;
 end if;
 for item in select value from jsonb_array_elements(p_refs) loop
 if jsonb_typeof(item)<>'object' or not(item?'message_id' and item?'thread_id')
 or (item-'message_id'-'thread_id')<>'{}'::jsonb
 or jsonb_typeof(item->'message_id')<>'string' or jsonb_typeof(item->'thread_id')<>'string'
 then raise exception 'invalid_catchup_ref'; end if;
 mid:=item->>'message_id';tid:=item->>'thread_id';
 if mid !~ '^[A-Za-z0-9_-]{4,255}$' or tid !~ '^[A-Za-z0-9_-]{4,255}$' then raise exception 'invalid_catchup_ref'; end if;
 insert into muse_inbound.messages(account_id,message_id,thread_id) values(a,mid,tid) on conflict do nothing;
 select thread_id into existing from muse_inbound.messages where account_id=a and message_id=mid;
 if not found or existing<>tid then raise exception 'thread_conflict'; end if;
 insert into muse_inbound.observations values(p_binding,a,mid) on conflict do nothing;
 end loop;
 update muse_inbound.recovery_catchup set cursor=p_next_cursor,page=coalesce(p_next_page,''),revision=revision+1,
 lease_until=clock_timestamp(),state=case when p_next_page is null then 'awaiting_review' else 'catchup' end
 where generation=p_generation and lease_until>clock_timestamp();
 if not found then raise exception 'stale_catchup'; end if;
 return 'committed';
end;
$$;
create function muse_inbound.record_recovery_catchup_expired(p_binding uuid,p_generation uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
begin
 perform muse_inbound.lock_catchup_source(p_binding,p_generation);
 update muse_inbound.recovery_catchup set state='history_expired',revision=revision+1,lease_until=clock_timestamp()
 where generation=p_generation and state='catchup' and revision=p_revision and epoch=p_epoch
 and cursor=p_cursor and page=coalesce(p_page,'') and lease_until>clock_timestamp();
 if not found then raise exception 'stale_catchup'; end if;
 return 'recorded';
end;
$$;
revoke all on function muse_inbound.lock_catchup_source(uuid,uuid),
 muse_inbound.claim_recovery_catchup(uuid,uuid),
 muse_inbound.commit_recovery_catchup(uuid,uuid,bigint,bigint,text,text,text,text,jsonb),
 muse_inbound.record_recovery_catchup_expired(uuid,uuid,bigint,bigint,text,text)
 from public,anon,authenticated,service_role;
