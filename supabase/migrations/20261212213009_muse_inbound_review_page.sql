-- Additive, artist-scoped review paging; no activation or provider data.
-- Source: specs/muse-inbound-postgres/review-page.sql
-- Additive overload; preserve the legacy one-argument sample contract.
-- Keyset traversal is scoped per channel, with an opaque hash cursor.
-- This is a provisional live view, not a stable snapshot of provider coverage.
create function crm_private.muse_inbound_review_snapshot(p_artist_id uuid,p_channel text,p_after text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog
as $$
declare result_rows jsonb; next_cursor text; n integer;
begin
 if auth.uid() is null or p_artist_id is null or not coalesce(public.can_access_artist(p_artist_id),false)
 then raise exception using errcode='42501',message='artist_scope_denied'; end if;
 if p_channel is null or p_channel not in ('gmail','whatsapp','instagram') or
 (p_after is not null and p_after !~ '^[0-9a-f]{64}$')
 then raise exception using errcode='22023',message='invalid_review_page'; end if;
 with candidates as (
  select encode(sha256(convert_to('gmail:'||m.account_id::text||':'||m.message_id,'UTF8')),'hex') as id
  from muse_inbound.messages m join muse_inbound.accounts a on a.id=m.account_id
  where p_channel='gmail' and a.artist_id=p_artist_id and a.channel='gmail'
  union all
  select encode(sha256(convert_to(r.channel||':'||r.source_message_id::text,'UTF8')),'hex')
  from muse_inbound.meta_refs r where p_channel in ('whatsapp','instagram') and r.artist_id=p_artist_id and r.channel=p_channel
 ), bounded as (
  select id from candidates where p_after is null or id collate "C">p_after collate "C" order by id collate "C" limit 67
 ), numbered as (
  select id,row_number() over(order by id collate "C") as rn from bounded
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'artist_id',p_artist_id,'channel',p_channel,
 'decision_state','pending_review','category','uncertain') order by rn) filter(where rn<=66),'[]'::jsonb),
 max(id) filter(where rn=66),count(*)::integer
 into result_rows,next_cursor,n from numbered;
 return jsonb_build_object('artist_id',p_artist_id,'complete',false,'channel',p_channel,
 'coverage',jsonb_build_object('gmail','partial','whatsapp','partial','instagram','partial'),
 'rows',result_rows,'next_cursor',case when n>66 then next_cursor else null end);
end;
$$;
revoke all on function crm_private.muse_inbound_review_snapshot(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function crm_private.muse_inbound_review_snapshot(uuid,text,text) to authenticated;
create function public.get_muse_inbound_review_snapshot(p_artist_id uuid,p_channel text,p_after text)
returns jsonb language sql stable security invoker set search_path=pg_catalog
as $$ select crm_private.muse_inbound_review_snapshot(p_artist_id,p_channel,p_after) $$;
revoke all on function public.get_muse_inbound_review_snapshot(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.get_muse_inbound_review_snapshot(uuid,text,text) to authenticated;
