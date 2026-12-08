-- Rollback-only candidate: expose only already persisted, scope-matched shadow categories.
-- No classification, new grants, suppression, provider payload or operator writes.
create or replace function crm_private.muse_inbound_review_snapshot(p_artist_id uuid,p_channel text,p_after text)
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
  select encode(sha256(convert_to('gmail:'||m.account_id::text||':'||m.message_id,'UTF8')),'hex') as id,
   m.account_id,m.message_id
  from muse_inbound.messages m join muse_inbound.accounts a on a.id=m.account_id
  where p_channel='gmail' and a.artist_id=p_artist_id and a.channel='gmail'
  union all
  select encode(sha256(convert_to(r.channel||':'||r.source_message_id::text,'UTF8')),'hex'),null::uuid,null::text
  from muse_inbound.meta_refs r where p_channel in ('whatsapp','instagram') and r.artist_id=p_artist_id and r.channel=p_channel
 ), bounded as (
  select id,account_id,message_id from candidates where p_after is null or id collate "C">p_after collate "C" order by id collate "C" limit 67
 ), numbered as (
  select b.id,row_number() over(order by b.id collate "C") as rn,
   case when jsonb_typeof(d.decision)='object' then case when d.result_digest ~ '^[0-9a-f]{64}
 max(id) filter(where rn=66),count(*)::integer
 into result_rows,next_cursor,n from numbered;
 return jsonb_build_object('artist_id',p_artist_id,'complete',false,'channel',p_channel,
 'coverage',jsonb_build_object('gmail','partial','whatsapp','partial','instagram','partial'),
 'rows',result_rows,'next_cursor',case when n>66 then next_cursor else null end);
end;
$$;
 and d.decision->>'state'='shadow_suggestion'
    and d.decision->'visible'='true'::jsonb
    and (d.decision-'state'-'category'-'confidence'-'reason_code'-'visible')='{}'::jsonb
    and (case when jsonb_typeof(d.decision->'confidence')='number'
      then (d.decision->>'confidence')::numeric between 0.90 and 1 else false end)
    and (
      (d.decision->>'category'='new_enquiry' and d.decision->>'reason_code'='tattoo_request') or
      (d.decision->>'category'='potential_client' and d.decision->>'reason_code' in ('tattoo_request','price_interest')) or
      (d.decision->>'category'='existing_client' and d.decision->>'reason_code'='client_context') or
      (d.decision->>'category'='business_operations' and d.decision->>'reason_code'='business_context') or
      (d.decision->>'category'='personal' and d.decision->>'reason_code'='personal_context') or
      (d.decision->>'category'='marketing_spam' and d.decision->>'reason_code'='promotion')
    ) then d.decision->>'category' else null end else null end as suggestion
  from bounded b left join muse_inbound.classification_delivery d
    on p_channel='gmail' and d.artist_id=p_artist_id and d.account_id=b.account_id and d.message_id=b.message_id
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'artist_id',p_artist_id,'channel',p_channel,
 'decision_state',case when suggestion is null then 'pending_review' else 'shadow_suggestion' end,
 'category',coalesce(suggestion,'uncertain')) order by rn) filter(where rn<=66),'[]'::jsonb),
 max(id) filter(where rn=66),count(*)::integer
 into result_rows,next_cursor,n from numbered;
 return jsonb_build_object('artist_id',p_artist_id,'complete',false,'channel',p_channel,
 'coverage',jsonb_build_object('gmail','partial','whatsapp','partial','instagram','partial'),
 'rows',result_rows,'next_cursor',case when n>66 then next_cursor else null end);
end;
$$;
