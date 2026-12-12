-- Inbound recovery, explicit Meta capture policy, and provisional operator read.
-- No enrollment, historical capture, cursor reset, classification or activation.

-- Source: specs/muse-inbound-postgres/recovery-inventory.sql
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

-- Source: specs/muse-inbound-postgres/meta-route.sql
-- Rollback-only backend capture candidate. No implicit enrollment or
-- dispatch. The source is the committed neutral communication store.
create table muse_inbound.meta_capture_policy (
 artist_id uuid not null references public.artists(id),
 channel text not null check(channel in ('whatsapp','instagram')),
 enabled boolean not null default false,
 inventory_from timestamptz not null,
 primary key(artist_id,channel)
);
alter table muse_inbound.meta_capture_policy enable row level security;
revoke all on muse_inbound.meta_capture_policy from public,anon,authenticated,service_role;

create function muse_inbound.capture_meta_route(p_artist uuid,p_channel text,p_limit integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog
as $$
declare policy muse_inbound.meta_capture_policy%rowtype; captured integer;
begin
 if not coalesce(crm_private.is_service_backend(),false) then raise exception using errcode='42501',message='backend_only'; end if;
 if p_artist is null or p_channel is null or p_channel not in ('whatsapp','instagram') or p_limit is null or p_limit not between 1 and 50
 then raise exception using errcode='22023',message='invalid_capture_scope'; end if;
 select p.* into policy from muse_inbound.meta_capture_policy p
 join crm_private.artist_state s on s.artist_id=p.artist_id and s.is_active
 where p.artist_id=p_artist and p.channel=p_channel for update of p;
 if not found or not policy.enabled then return jsonb_build_object('state','disabled'); end if;
 insert into muse_inbound.meta_refs(source_message_id,artist_id,channel)
 select m.id,m.artist_id,m.channel::text from public.communication_messages m
 where m.artist_id=p_artist and m.channel::text=p_channel
 and m.direction::text='inbound' and m.origin::text='contact' and m.status::text='received'
 and m.created_at>=policy.inventory_from
 and not exists(select 1 from muse_inbound.meta_refs r where r.source_message_id=m.id)
 order by m.created_at,m.id limit p_limit on conflict(source_message_id) do nothing;
 get diagnostics captured=row_count;
 -- Never imply comprehensive provider coverage or authorize payload reads.
 return jsonb_build_object('state','captured','count',captured,'coverage','partial');
end;
$$;
revoke all on function muse_inbound.capture_meta_route(uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function muse_inbound.capture_meta_route(uuid,text,integer) to service_role;
create function public.service_capture_muse_meta_refs(p_artist uuid,p_channel text,p_limit integer)
returns jsonb language sql security invoker set search_path=pg_catalog
as $$ select muse_inbound.capture_meta_route(p_artist,p_channel,p_limit) $$;
revoke all on function public.service_capture_muse_meta_refs(uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.service_capture_muse_meta_refs(uuid,text,integer) to service_role;

-- Source: specs/muse-inbound-postgres/pinned-review-projection.sql
-- Rollback-only candidate against the exact canonical queue migration.
-- Exposes only bounded opaque references and provisional pending states.
-- No provider IDs, message content, known-client data or authoritative coverage.
create function crm_private.muse_inbound_review_snapshot(p_artist_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog
as $$
declare result_rows jsonb;
begin
 if auth.uid() is null or p_artist_id is null
    or not coalesce(public.can_access_artist(p_artist_id),false) then
   raise exception using errcode='42501',message='artist_scope_denied';
 end if;
 with gmail as (
   select encode(sha256(convert_to('gmail:'||a.id::text||':'||m.message_id,'UTF8')),'hex') as id,
     'gmail'::text as channel
   from muse_inbound.messages m join muse_inbound.accounts a on a.id=m.account_id
   where a.artist_id=p_artist_id and a.channel='gmail'
   order by a.id,m.message_id limit 66
 ), wa as (
   select encode(sha256(convert_to('whatsapp:'||r.source_message_id::text,'UTF8')),'hex') as id,
     'whatsapp'::text as channel
   from muse_inbound.meta_refs r where r.artist_id=p_artist_id and r.channel='whatsapp'
   order by r.source_message_id limit 66
 ), ig as (
   select encode(sha256(convert_to('instagram:'||r.source_message_id::text,'UTF8')),'hex') as id,
     'instagram'::text as channel
   from muse_inbound.meta_refs r where r.artist_id=p_artist_id and r.channel='instagram'
   order by r.source_message_id limit 66
 ), candidates as (
   select * from gmail union all select * from wa union all select * from ig
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'artist_id',p_artist_id,'channel',channel,
   'decision_state','pending_review','category','uncertain') order by channel,id),'[]'::jsonb)
 into result_rows from candidates;
 return jsonb_build_object('artist_id',p_artist_id,'complete',false,
   'coverage',jsonb_build_object('gmail','partial','whatsapp','partial','instagram','partial'),
   'rows',result_rows);
end;
$$;
revoke all on function crm_private.muse_inbound_review_snapshot(uuid) from public,anon,authenticated,service_role;
grant execute on function crm_private.muse_inbound_review_snapshot(uuid) to authenticated;
create function public.get_muse_inbound_review_snapshot(p_artist_id uuid)
returns jsonb language sql stable security invoker set search_path=pg_catalog
as $$ select crm_private.muse_inbound_review_snapshot(p_artist_id) $$;
revoke all on function public.get_muse_inbound_review_snapshot(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_muse_inbound_review_snapshot(uuid) to authenticated;
