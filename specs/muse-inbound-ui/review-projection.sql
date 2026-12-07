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
