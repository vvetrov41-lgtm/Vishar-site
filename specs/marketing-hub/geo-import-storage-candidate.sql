-- Candidate only: NOT a production migration. No grants, seeds, routes or activation.
-- The later protected migration must reserve its own ledger slot.
create table crm_private.marketing_geo_property_candidate (
  property text primary key check (property ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$'),
  project text not null unique check (project ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$' and lower(project) not like 'audit-%'),
  artist_id uuid not null references public.artists(id) on delete restrict,
  domains jsonb not null unique check (jsonb_typeof(domains) = 'array' and jsonb_array_length(domains) between 1 and 20),
  enabled boolean not null default false,
  generation bigint not null default 0 check (generation >= 0)
);
create table crm_private.marketing_geo_evidence_candidate (
  evidence text primary key check (evidence ~ '^e-[0-9a-f]{32}$'),
  property text not null references crm_private.marketing_geo_property_candidate(property) on delete restrict,
  week_start date not null,
  unique(evidence,property,week_start)
);
create table crm_private.marketing_geo_record_candidate (
  property text not null references crm_private.marketing_geo_property_candidate(property) on delete restrict,
  run_id text not null,
  evidence text not null,
  week_start date not null,
  revision integer not null check (revision between 1 and 1000),
  entry jsonb not null,
  primary key(property,run_id),
  unique(evidence,revision),
  foreign key(evidence,property,week_start) references crm_private.marketing_geo_evidence_candidate(evidence,property,week_start)
);
alter table crm_private.marketing_geo_property_candidate enable row level security;
alter table crm_private.marketing_geo_evidence_candidate enable row level security;
alter table crm_private.marketing_geo_record_candidate enable row level security;
revoke all on crm_private.marketing_geo_property_candidate, crm_private.marketing_geo_evidence_candidate,
  crm_private.marketing_geo_record_candidate from public,anon,authenticated,service_role;

-- Actor identity is supplied ONLY by the future trusted Worker after validating its existing CRM session JWT.
-- This service-only candidate rechecks owner and active artist membership in the same transaction.
create function crm_private.marketing_geo_owner_candidate(p_actor uuid,p_artist uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
begin
  perform 1 from crm_private.profile_access p
    join crm_private.artist_access a on a.profile_id=p.profile_id
    join crm_private.artist_state s on s.artist_id=a.artist_id
    where p.profile_id=p_actor and p.role::text='owner' and p.is_active
      and a.artist_id=p_artist and a.is_active and a.access_level::text='owner' and s.is_active
    for share of p,a,s;
  return found;
end $$;
revoke all on function crm_private.marketing_geo_owner_candidate(uuid,uuid) from public,anon,authenticated,service_role;

create function crm_private.marketing_geo_snapshot_candidate(p_actor uuid,p_artist uuid,p_property text,p_project text,p_domains jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.marketing_geo_property_candidate%rowtype; result jsonb;
begin
  if current_setting('role',true) is distinct from 'service_role' and session_user <> 'service_role' then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select * into r from crm_private.marketing_geo_property_candidate where property=p_property for share;
  if not found or not r.enabled or r.artist_id is distinct from p_artist
     or r.project is distinct from p_project or r.domains is distinct from p_domains
     or not crm_private.marketing_geo_owner_candidate(p_actor,p_artist) then
    raise exception 'not_admitted' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(entry order by run_id),'[]'::jsonb) into result
    from crm_private.marketing_geo_record_candidate where property=p_property;
  return jsonb_build_object('property',r.property,'project',r.project,'artist_id',r.artist_id,
    'domains',r.domains,'generation',r.generation::text,'entries',result);
end $$;
revoke all on function crm_private.marketing_geo_snapshot_candidate(uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;

-- All changes are committed in ONE SQL transaction, after locking the admitted property
-- and verifying the snapshot generation. A stale snapshot or foreign global evidence
-- causes complete rollback. The Worker must first run the existing strict JS parser/merge;
-- this RPC is not callable by browser/authenticated or anon roles.
create function crm_private.marketing_geo_commit_candidate(
  p_actor uuid,p_artist uuid,p_property text,p_generation bigint,p_entries jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare prop crm_private.marketing_geo_property_candidate%rowtype; e jsonb; rec jsonb; old jsonb; successor jsonb;
  v_run text; ev text; v_start date; v_end date; rev integer; n integer; added integer:=0; replaced integer:=0;
begin
  if current_setting('role',true) is distinct from 'service_role' and session_user <> 'service_role' then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if p_entries is null or jsonb_typeof(p_entries)<>'array' or jsonb_array_length(p_entries)>5000
     or octet_length(p_entries::text)>8000000 then raise exception 'invalid_snapshot'; end if;
  select * into prop from crm_private.marketing_geo_property_candidate where property=p_property for update;
  if not found or not prop.enabled or prop.artist_id is distinct from p_artist
     or not crm_private.marketing_geo_owner_candidate(p_actor,p_artist) then
    raise exception 'not_admitted' using errcode='42501';
  end if;
  if prop.generation is distinct from p_generation then raise exception 'stale_snapshot' using errcode='40001'; end if;
  if exists(select 1 from crm_private.marketing_geo_record_candidate h where h.property=p_property and
      (h.entry->>'artist_id' is distinct from p_artist::text or h.entry->>'profile' is distinct from prop.project
       or h.entry->'record'->'domains' is distinct from prop.domains)) then raise exception 'registry_history_mismatch'; end if;
  if (select count(distinct x->'record'->>'run_id') from jsonb_array_elements(p_entries) x)
      <> jsonb_array_length(p_entries) then raise exception 'duplicate_run'; end if;
  -- No deletion, rewrite of an existing aggregate or cross-property row is allowed.
  for old in select entry from crm_private.marketing_geo_record_candidate where property=p_property loop
    select x into e from jsonb_array_elements(p_entries) x where x->'record'->>'run_id'=old->'record'->>'run_id';
    if not found or (e-'replaced_by') is distinct from (old-'replaced_by')
      or (old->'replaced_by'<>'null'::jsonb and e->'replaced_by' is distinct from old->'replaced_by') then
      raise exception 'history_rewrite';
    end if;
  end loop;
  -- Sorted evidence locks make concurrent different properties with a shared
  -- reference serialize; the global PK/FK remains the final atomic fence.
  for ev in select distinct x->'record'->>'evidence' from jsonb_array_elements(p_entries) x order by 1 loop
    if ev is null or ev !~ '^e-[0-9a-f]{32}$' then raise exception 'invalid_evidence'; end if;
    perform pg_advisory_xact_lock(hashtextextended('marketing-geo-v1:'||ev,0));
  end loop;
  for e in select x from jsonb_array_elements(p_entries) x order by x->'record'->>'evidence', (x->'record'->>'revision')::int loop
    if jsonb_typeof(e)<>'object' or (select count(*) from jsonb_object_keys(e))<>8
      or not (e ?& array['artist_id','property','profile','source','surface','period','record','replaced_by'])
      or e->>'artist_id' is distinct from p_artist::text or e->>'property' is distinct from p_property
      or e->>'profile' is distinct from prop.project or e->>'source' is distinct from 'websearch'
      or e->>'surface' is distinct from 'retrieval' then raise exception 'invalid_scope'; end if;
    rec:=e->'record'; v_start:=(e->'period'->>'start')::date; v_end:=(e->'period'->>'end')::date;
    if e->'period' is distinct from jsonb_build_object('start',v_start,'end',v_end,'days',7,'timezone','UTC')
      or extract(isodow from v_start)<>1 or v_end<>v_start+6
      or v_end >= (clock_timestamp() at time zone 'UTC')::date
      or (rec->>'observed')::date not between v_start and v_end then raise exception 'invalid_week'; end if;
    if jsonb_typeof(rec)<>'object' or (select count(*) from jsonb_object_keys(rec))<>16
      or not (rec ?& array['run_id','revision','supersedes','observed','collector','engine','region','locale','mode','cohort_kind','cohort','domains','evidence','coverage','classes','digest'])
      then raise exception 'invalid_record'; end if;
    if jsonb_typeof(rec->'coverage')<>'object' or (select count(*) from jsonb_object_keys(rec->'coverage'))<>4
      or not (rec->'coverage' ?& array['listed','attempted','answered','status'])
      or exists(select 1 from jsonb_each(rec->'coverage') v where
        (v.key='status' and v.value not in ('"complete"'::jsonb,'"partial"'::jsonb))
        or (v.key<>'status' and v.value::text !~ '^[0-9]{1,4}$'))
      or jsonb_typeof(rec->'classes')<>'object' or (select count(*) from jsonb_object_keys(rec->'classes'))<>3
      or not (rec->'classes' ?& array['branded','ambiguous','generic']) then raise exception 'invalid_aggregate'; end if;
    if exists(select 1 from jsonb_each(rec->'classes') c where jsonb_typeof(c.value)<>'object'
      or (select count(*) from jsonb_object_keys(c.value))<>3 or not(c.value ?& array['asked','answered','results'])
      or c.value->>'asked' !~ '^[0-9]{1,4}$' or c.value->>'answered' !~ '^[0-9]{1,4}$'
      or jsonb_typeof(c.value->'results')<>'object'
      or (select count(*) from jsonb_object_keys(c.value->'results'))<>3
      or not(c.value->'results' ?& array['retrieval_source','our_address','name_in_result_titles'])
      or exists(select 1 from jsonb_each(c.value->'results') m where jsonb_typeof(m.value)<>'object'
        or (select count(*) from jsonb_object_keys(m.value))<>2 or not(m.value ?& array['of','yes'])
        or (m.value->'of')::text !~ '^[0-9]{1,4}$'
        or (m.value->'yes'<>'null'::jsonb and (m.value->'yes')::text !~ '^[0-9]{1,4}$')))
      then raise exception 'invalid_aggregate'; end if;
    if rec->'domains' is distinct from prop.domains or rec->>'collector' is distinct from 'claude-code'
      or rec->>'engine' is distinct from 'claude-websearch' or rec->>'cohort_kind' is distinct from 'fixed'
      or jsonb_typeof(rec->'region') is distinct from 'string' or jsonb_typeof(rec->'locale') is distinct from 'string'
      or jsonb_typeof(rec->'mode') is distinct from 'string' or jsonb_typeof(rec->'digest') is distinct from 'string'
      or jsonb_typeof(rec->'cohort') is distinct from 'string' or rec->>'region' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$' or rec->>'locale' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$'
      or rec->>'mode' not in ('standard','extended') or rec->>'digest' !~ '^[0-9a-f]{64}$' or rec->>'cohort' !~ '^c-[0-9a-f]{32}$'
      then raise exception 'invalid_record_scope'; end if;
    v_run:=rec->>'run_id'; ev:=rec->>'evidence'; rev:=(rec->>'revision')::int;
    if rev not between 1 and 1000 or v_run is distinct from ((rec->>'observed')||'.'||substr(ev,3)||
      (case when rev>1 then '.r'||rev::text else '' end)) then raise exception 'invalid_run'; end if;
    insert into crm_private.marketing_geo_evidence_candidate(evidence,property,week_start)
      values(ev,p_property,v_start) on conflict(evidence) do nothing;
    if not exists(select 1 from crm_private.marketing_geo_evidence_candidate b
      where b.evidence=ev and b.property=p_property and b.week_start=v_start) then raise exception 'evidence_of_another_scope'; end if;
    select entry into old from crm_private.marketing_geo_record_candidate where property=p_property and run_id=v_run;
    if found then
      if old is distinct from e then
        select x into successor from jsonb_array_elements(p_entries) x where x->'record'->>'run_id'=e->>'replaced_by';
        if not found or successor->'record'->>'supersedes' is distinct from v_run
          or successor->'record'->>'evidence' is distinct from ev
          or (successor->'record'->>'revision')::int<>rev+1 then raise exception 'invalid_replacement'; end if;
        update crm_private.marketing_geo_record_candidate set entry=e where property=p_property and run_id=v_run;
        replaced:=replaced+1;
      end if;
    else
      if rev=1 then
        if rec->'supersedes' is distinct from 'null'::jsonb then raise exception 'invalid_revision'; end if;
      else
        select entry into old from crm_private.marketing_geo_record_candidate where property=p_property and run_id=rec->>'supersedes';
        if not found or old->>'replaced_by' is distinct from v_run or old->'record'->>'evidence' is distinct from ev
          or (old->'record'->>'revision')::int<>rev-1
          or ((old->'record')-array['run_id','revision','supersedes','coverage','classes','digest'])
              is distinct from (rec-array['run_id','revision','supersedes','coverage','classes','digest'])
          then raise exception 'invalid_revision'; end if;
      end if;
      -- New rows must be current; the existing parser sends only one revision per evidence per file.
      if e->'replaced_by' is distinct from 'null'::jsonb then raise exception 'invalid_new_replacement'; end if;
      insert into crm_private.marketing_geo_record_candidate(property,run_id,evidence,week_start,revision,entry)
        values(p_property,v_run,ev,v_start,rev,e);
      added:=added+1;
    end if;
  end loop;
  if added>0 or replaced>0 then
    update crm_private.marketing_geo_property_candidate set generation=generation+1 where property=p_property;
  end if;
  return jsonb_build_object('generation',(p_generation+case when added>0 or replaced>0 then 1 else 0 end)::text,
    'added_rows',added,'superseded_rows',replaced);
end $$;
revoke all on function crm_private.marketing_geo_commit_candidate(uuid,uuid,text,bigint,jsonb) from public,anon,authenticated,service_role;
