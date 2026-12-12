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
