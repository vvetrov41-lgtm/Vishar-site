-- Isolated PostgreSQL candidate. No grants to any runtime role.
-- The caller must resolve the canonical account from verified provider identity.
alter table muse_inbound_candidate.bindings
  add column gap boolean not null default false;

create function muse_inbound_candidate.claim_gmail_page(p_artist uuid,p_account uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog
as $$
declare
  v_account uuid;
  b muse_inbound_candidate.bindings%rowtype;
begin
  select id into v_account from muse_inbound_candidate.accounts
    where id=p_account and artist_id=p_artist and channel='gmail' for update;
  if not found then return jsonb_build_object('state','scope_denied'); end if;
  select * into b from muse_inbound_candidate.bindings
    where account_id=v_account and active for update;
  if not found or b.gap then
    return jsonb_build_object('state','reconciliation_required');
  end if;
  if b.lease_until > clock_timestamp() then
    return jsonb_build_object('state','idle');
  end if;
  update muse_inbound_candidate.bindings
    set lease_epoch=lease_epoch+1,lease_until=clock_timestamp()+interval '60 seconds'
    where id=b.id returning * into b;
  return jsonb_build_object('state','claimed','binding_id',b.id,
    'revision',b.revision::text,'lease_epoch',b.lease_epoch::text,
    'lease_until',b.lease_until,'checkpoint',jsonb_build_object('start',b.cursor,'page',nullif(b.page,'')));
end;
$$;

create function muse_inbound_candidate.finish_gmail_page(
  p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,
  p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
begin
  -- Existing commit function locks the canonical account and binding.
  perform muse_inbound_candidate.commit_gmail_page(p_binding,p_revision,p_epoch,
    p_cursor,coalesce(p_page,''),p_next_cursor,coalesce(p_next_page,''),p_refs);
  update muse_inbound_candidate.bindings set lease_until=clock_timestamp()
    where id=p_binding and revision=p_revision+1 and lease_epoch=p_epoch;
  if not found then raise exception 'release_failed'; end if;
  return 'committed';
end;
$$;

create function muse_inbound_candidate.record_gmail_gap(
  p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare v_account uuid;
begin
  select a.id into v_account from muse_inbound_candidate.accounts a
    join muse_inbound_candidate.bindings b on b.account_id=a.id
    where b.id=p_binding and a.channel='gmail' for update of a;
  if not found then raise exception 'unknown_scope'; end if;
  update muse_inbound_candidate.bindings
    set gap=true,lease_until=clock_timestamp(),revision=revision+1
    where id=p_binding and account_id=v_account and active and not gap
      and revision=p_revision and lease_epoch=p_epoch and cursor=p_cursor
      and page=coalesce(p_page,'') and lease_until>clock_timestamp();
  if not found then raise exception 'stale_binding'; end if;
  return 'recorded';
end;
$$;
revoke all on function muse_inbound_candidate.claim_gmail_page(uuid,uuid),
  muse_inbound_candidate.finish_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb),
  muse_inbound_candidate.record_gmail_gap(uuid,bigint,bigint,text,text)
  from public,anon,authenticated,service_role;
