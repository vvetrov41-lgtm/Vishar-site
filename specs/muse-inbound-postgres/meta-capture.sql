-- Offline candidate only. Install after queue-candidate.sql in rollback-only CI.
-- The existing, committed CRM row is the durable identity, not a mutable route.
-- Account provenance is intentionally unresolved until a trusted event-time
-- binding can be proved. Never send these references to Muse.
create table muse_inbound_candidate.meta_refs (
  source_message_id uuid primary key,
  artist_id uuid not null,
  channel text not null check (channel in ('whatsapp','instagram')),
  state text not null default 'pending_review' check (state='pending_review'),
  account_provenance text not null default 'unverified' check (account_provenance='unverified')
);
alter table muse_inbound_candidate.meta_refs enable row level security;
revoke all on muse_inbound_candidate.meta_refs from public, anon, authenticated, service_role;

-- Internal scoped entry point, not a service/browser RPC. No high-water
-- cursor: a later committed row with older created_at remains discoverable.
-- The fixture scans existing stored rows; runtime needs explicit baseline,
-- retention and bounded reconciliation/anti-join performance evidence.
create function muse_inbound_candidate.capture_meta_refs(p_artist uuid, p_limit integer)
returns integer language plpgsql security invoker
set search_path = pg_catalog
as $$
declare captured integer;
begin
  if p_artist is null or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023', message='invalid_capture_scope';
  end if;
  insert into muse_inbound_candidate.meta_refs(source_message_id,artist_id,channel)
    select m.id,m.artist_id,m.channel::text
    from public.communication_messages m
    where m.artist_id=p_artist and m.channel::text in ('whatsapp','instagram')
      and m.direction::text='inbound' and m.origin::text='contact'
      and m.status::text='received'
      and not exists(select 1 from muse_inbound_candidate.meta_refs r
                     where r.source_message_id=m.id)
    order by m.created_at,m.id
    limit p_limit
    on conflict(source_message_id) do nothing;
  get diagnostics captured = row_count;
  return captured;
end;
$$;
revoke all on function muse_inbound_candidate.capture_meta_refs(uuid,integer)
  from public, anon, authenticated, service_role;
