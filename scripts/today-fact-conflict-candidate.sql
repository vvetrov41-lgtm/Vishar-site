-- Candidate migration source; not a canonical migration until CLI generation and review.
-- Keep scalar conflict helpers unchanged. Batch AI fact candidates and preserve original tie behavior.
do $migration$
declare
  structural text := pg_get_functiondef('crm_private.pulse_conflicts(uuid,uuid)'::regprocedure);
  batch text := pg_get_functiondef('crm_private.pulse_attention_batch(uuid,timestamptz)'::regprocedure);
  scalar_tail constant text := $tail$    union all

    select unnest(crm_private.pulse_fact_conflicts(p_artist_id, p_client_id))
$tail$;
  old_call constant text := $old$to_jsonb(crm_private.pulse_conflicts(p_artist_id,c.client_id))$old$;
  new_call constant text := $new$to_jsonb(array(
    select x.code from unnest(crm_private.pulse_structural_conflicts(p_artist_id,c.client_id)
      || coalesce(fc.codes,'{}'::text[])) as x(code) order by x.code
  ))$new$;
  candidate_ctes constant text := $ctes$), fact_latest as materialized (
  select st.client_id,st.source_watermark,e.placement form_placement,e.approximate_size form_size,
         st.brief->>'placement' brief_placement,st.brief->>'size' brief_size,e.status,
         exists(select 1 from public.enquiries q where q.artist_id=p_artist_id
           and q.client_id=st.client_id and q.archived_at is null
           and q.created_at=e.created_at and q.id<>e.id) as tied
  from active ac join public.client_ai_state st on st.artist_id=p_artist_id and st.client_id=ac.client_id
  join lateral (select q.id,q.created_at,q.status,q.placement,q.approximate_size
    from public.enquiries q where q.artist_id=p_artist_id and q.client_id=ac.client_id
      and q.archived_at is null order by q.created_at desc limit 1) e on true
), fact_parsed as materialized (
  select client_id,source_watermark,crm_private.fact_placement_terms(form_placement) fp,
    crm_private.fact_placement_terms(brief_placement) bp,crm_private.fact_size_cm(form_size) fs,
    crm_private.fact_size_cm(brief_size) bs
  from fact_latest where not tied and status not in ('declined','closed')
), fact_candidates as materialized (
  select client_id,source_watermark,'fact_conflict_placement'::text code from fact_parsed
    where crm_private.fact_placement_is_conflict(fp,bp)
  union all
  select client_id,source_watermark,'fact_conflict_size'::text code from fact_parsed
    where fs is not null and bs is not null and greatest(fs,bs)>1.5*least(fs,bs)
), fact_watermarks as materialized (
  select d.client_id,crm_private.client_ai_watermark(p_artist_id,d.client_id) current_watermark
  from (select distinct client_id from fact_candidates) d
), fact_codes as materialized (
  select c.client_id,array_agg(c.code order by c.code) codes from fact_candidates c
    join fact_watermarks w using(client_id) where coalesce(c.source_watermark=w.current_watermark,true)
    group by c.client_id
  union all
  -- Existing scalar selection is intentionally retained when latest timestamps tie.
  select d.client_id,crm_private.pulse_fact_conflicts(p_artist_id,d.client_id)
    from fact_latest d where d.tied
), items as materialized ($ctes$;
begin
  if (select md5(prosrc) from pg_proc where oid='crm_private.pulse_attention_batch(uuid,timestamptz)'::regprocedure) is distinct from 'ceccb4df1317d06bdd18981d1f9b71ce'
    or (select md5(prosrc) from pg_proc where oid='crm_private.pulse_conflicts(uuid,uuid)'::regprocedure) is distinct from '0abd021e0fc199e7a2fb1db3a0ee2001'
    or (select md5(prosrc) from pg_proc where oid='crm_private.pulse_fact_conflicts(uuid,uuid)'::regprocedure) is distinct from 'abac23fb88ed6ead6d0c440d88128879'
    or to_regprocedure('crm_private.pulse_structural_conflicts(uuid,uuid)') is not null
    or strpos(structural,scalar_tail)=0 or strpos(batch,old_call)=0
    or strpos(batch,'), items as materialized (')=0
    or strpos(batch,'left join confirmed cf using(client_id)')=0 then
    raise exception 'Reviewed Today candidate anchors changed; re-review required';
  end if;
  structural := replace(structural,scalar_tail,'');
  structural := replace(structural,'FUNCTION crm_private.pulse_conflicts(','FUNCTION crm_private.pulse_structural_conflicts(');
  execute replace(structural,'SECURITY DEFINER','SECURITY INVOKER');
  batch := replace(batch,'), items as materialized (',candidate_ctes);
  batch := replace(batch,old_call,new_call);
  batch := replace(batch,'left join confirmed cf using(client_id)',
    'left join confirmed cf using(client_id) left join fact_codes fc using(client_id)');
  execute batch;
  revoke all on function crm_private.pulse_structural_conflicts(uuid,uuid) from public, anon, authenticated, service_role;
  if exists (
    select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
    where p.oid='crm_private.pulse_structural_conflicts(uuid,uuid)'::regprocedure
      and acl.grantee<>p.proowner and acl.privilege_type='EXECUTE'
  ) then raise exception 'Structural conflict helper must be owner-only'; end if;
end;
$migration$;
