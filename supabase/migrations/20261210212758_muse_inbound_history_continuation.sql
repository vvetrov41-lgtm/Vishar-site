-- Bound ordinary Gmail history scans without changing the public RPC signature.
-- Dormant candidate: no enrollment, flag changes or provider traffic.
alter table muse_inbound.bindings add column history_token_digests bytea[] not null
  default '{}'::bytea[] check (cardinality(history_token_digests) <= 256);

create or replace function muse_inbound.finish_gmail_page(
  p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,
  p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare
  a uuid;
  b muse_inbound.bindings%rowtype;
  v_page text := coalesce(p_page,'');
  v_next text := coalesce(p_next_page,'');
  seen bytea[];
  d bytea;
begin
  if p_binding is null or p_revision is null or p_epoch is null
     or p_cursor is null or p_next_cursor is null
     or p_cursor !~ '^[1-9][0-9]{0,39}$' or p_next_cursor !~ '^[1-9][0-9]{0,39}$'
     or length(v_page)>4096 or length(v_next)>4096
     or v_page ~ '[[:space:][:cntrl:]]' or v_next ~ '[[:space:][:cntrl:]]'
     or p_next_cursor::numeric < p_cursor::numeric
     or (v_next<>'' and p_next_cursor<>p_cursor)
     or p_refs is null or jsonb_typeof(p_refs)<>'array' then
    raise exception using errcode='22023',message='invalid_page';
  end if;
  if jsonb_array_length(p_refs)>2000 then
    raise exception using errcode='22023',message='page_too_large';
  end if;
  -- Match the existing integration -> account -> binding lock order.
  select x.id into a from muse_inbound.accounts x
    join muse_inbound.bindings y on y.account_id=x.id
    where y.id=p_binding and x.channel='gmail' for update of x;
  if not found then raise exception 'unknown_scope'; end if;
  select * into b from muse_inbound.bindings where id=p_binding and account_id=a for update;
  if not found or not b.active or b.gap or b.revision<>p_revision
     or b.lease_epoch<>p_epoch or b.cursor<>p_cursor or b.page<>v_page
     or b.lease_until<=clock_timestamp() then
    raise exception 'stale_binding';
  end if;
  -- A new scan starts at the empty continuation. An unknown legacy continuation
  -- cannot be proven complete and must stop rather than silently forget tokens.
  seen:=case when v_page='' then '{}'::bytea[] else b.history_token_digests end;
  if v_next<>'' then d:=sha256(convert_to(v_next,'UTF8')); end if;
  if (v_page<>'' and seen[cardinality(seen)] is distinct from sha256(convert_to(v_page,'UTF8')))
     or (v_next<>'' and (d=any(seen) or cardinality(seen)>=256 or v_next=v_page)) then
    -- Commit the hold, not an exception that would roll it back. Never insert
    -- references from the rejected page or advance the frozen history anchor.
    perform muse_inbound.record_gmail_gap(p_binding,p_revision,p_epoch,p_cursor,p_page);
    return 'continuation_held';
  end if;
  if v_next='' then seen:='{}'::bytea[]; else seen:=array_append(seen,d); end if;
  perform muse_inbound.commit_gmail_page(p_binding,p_revision,p_epoch,p_cursor,v_page,
    p_next_cursor,v_next,p_refs);
  update muse_inbound.bindings set lease_until=clock_timestamp(),history_token_digests=seen
    where id=p_binding and revision=p_revision+1 and lease_epoch=p_epoch;
  if not found then raise exception 'release_failed'; end if;
  return 'committed';
end;
$$;
-- Reassert the existing internal-only ACL; no new grant or public function.
revoke all on function muse_inbound.finish_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)
  from public,anon,authenticated,service_role;
