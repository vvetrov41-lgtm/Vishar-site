-- Private cache: complete daily ad aggregates. Tested in PRs #1408 and #1409.
create table crm_private.marketing_spend_days (
  artist_id uuid not null,
  ad_account_id text not null check (ad_account_id ~ '^[1-9][0-9]{1,24}$'),
  day date not null,
  currency text not null check (currency = 'GBP'),
  timezone_name text not null,
  extracted_at timestamptz not null,
  partial boolean not null,
  rows jsonb not null check (jsonb_typeof(rows) = 'array' and jsonb_array_length(rows) <= 5000),
  spend_minor bigint not null check (spend_minor between 0 and 9007199254740991),
  primary key (artist_id, ad_account_id, day)
);
alter table crm_private.marketing_spend_days enable row level security;
revoke all on crm_private.marketing_spend_days from public, anon, authenticated, service_role;

-- Serialize refreshes for each verified account. All covered days (including
-- empty days) are replaced together, or no day is touched.
create function crm_private.store_marketing_spend_snapshot(p_snapshot jsonb)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_account text;
  v_artist uuid;
  v_zone text;
  v_from date;
  v_until date;
  v_extracted timestamptz;
  v_today date;
  v_day date;
  v_rows jsonb;
  v_total bigint;
  v_prior crm_private.marketing_spend_days%rowtype;
  v_changed boolean := false;
  r jsonb;
begin
  if current_setting('role', true) is distinct from 'service_role'
     and session_user <> 'service_role' then
    raise exception 'service only' using errcode = '42501';
  end if;
  if jsonb_typeof(p_snapshot) is distinct from 'object'
     or not (p_snapshot ?& array['version','account_id','currency','timezone','date_basis','since','until','complete','extracted_at','partial_today','rows'])
     or (select count(*) from jsonb_object_keys(p_snapshot)) <> 11
     or p_snapshot->'version' is distinct from '1'::jsonb
     or p_snapshot->'complete' is distinct from 'true'::jsonb
     or p_snapshot->>'currency' is distinct from 'GBP'
     or p_snapshot->>'date_basis' is distinct from 'meta_account_local'
     or coalesce(p_snapshot->>'account_id','') !~ '^act_[1-9][0-9]{1,24}$'
     or coalesce(p_snapshot->>'since','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(p_snapshot->>'until','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(p_snapshot->>'extracted_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
     or jsonb_typeof(p_snapshot->'rows') is distinct from 'array'
     or jsonb_array_length(p_snapshot->'rows') > 5000 then
    raise exception 'invalid spend snapshot' using errcode = '22023';
  end if;
  v_account := substr(p_snapshot->>'account_id',5);
  v_from := (p_snapshot->>'since')::date;
  v_until := (p_snapshot->>'until')::date;
  v_extracted := (p_snapshot->>'extracted_at')::timestamptz;
  if v_until < v_from or v_until-v_from > 30
     or v_extracted < statement_timestamp()-interval '15 minutes'
     or v_extracted > statement_timestamp()+interval '1 minute' then
    raise exception 'invalid spend interval' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('marketing_spend:'||v_account,0));
  select artist_id, timezone_name into v_artist,v_zone
    from crm_private.meta_ad_account_identity
    where ad_account_id = v_account for share;
  if not found or v_zone is distinct from p_snapshot->>'timezone' then
    raise exception 'unverified spend account' using errcode = '22023';
  end if;
  v_today := (v_extracted at time zone v_zone)::date;
  if v_until > v_today or p_snapshot->'partial_today' is distinct from to_jsonb(v_until=v_today) then
    raise exception 'invalid spend day boundary' using errcode = '22023';
  end if;
  for r in select value from jsonb_array_elements(p_snapshot->'rows') loop
    if jsonb_typeof(r) is distinct from 'object'
       or not (r ?& array['date','campaign_id','adset_id','ad_id','spend_minor'])
       or (select count(*) from jsonb_object_keys(r)) <> 5
       or coalesce(r->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or (r->>'date')::date not between v_from and v_until
       or jsonb_typeof(r->'campaign_id') is distinct from 'string'
       or jsonb_typeof(r->'adset_id') is distinct from 'string'
       or jsonb_typeof(r->'ad_id') is distinct from 'string'
       or coalesce(r->>'campaign_id','') !~ '^[1-9][0-9]{1,24}$'
       or coalesce(r->>'adset_id','') !~ '^[1-9][0-9]{1,24}$'
       or coalesce(r->>'ad_id','') !~ '^[1-9][0-9]{1,24}$'
       or jsonb_typeof(r->'spend_minor') is distinct from 'number'
       or coalesce(r->>'spend_minor','') !~ '^[0-9]{1,14}$' then
      raise exception 'invalid spend row' using errcode = '22023';
    end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(p_snapshot->'rows') x
      group by x->>'date',x->>'ad_id' having count(*)>1)
     or exists(select 1 from jsonb_array_elements(p_snapshot->'rows') x
      group by x->>'ad_id' having count(distinct (x->>'campaign_id',x->>'adset_id'))>1)
     or (select coalesce(sum((x->>'spend_minor')::numeric),0) from jsonb_array_elements(p_snapshot->'rows') x)>9007199254740991 then
    raise exception 'invalid spend rows' using errcode = '22023';
  end if;

  -- First pass checks every date, including dates where Meta returned no rows.
  -- Equal extraction timestamp with different contents is a conflict, not a retry.
  for v_day in select v_from+i from generate_series(0,v_until-v_from) i loop
    select coalesce(jsonb_agg(x order by x->>'ad_id'),'[]'::jsonb),
           coalesce(sum((x->>'spend_minor')::bigint),0)::bigint
      into v_rows,v_total from jsonb_array_elements(p_snapshot->'rows') x
      where (x->>'date')::date=v_day;
    select * into v_prior from crm_private.marketing_spend_days
      where artist_id=v_artist and ad_account_id=v_account and day=v_day;
    if found then
      if v_prior.extracted_at>v_extracted then return 'stale'; end if;
      if v_prior.extracted_at=v_extracted then
        if v_prior.rows is distinct from v_rows or v_prior.spend_minor<>v_total
          or v_prior.timezone_name<>v_zone or v_prior.partial<>(v_day=v_today) then
          return 'stale';
        end if;
      else v_changed:=true;
      end if;
    else v_changed:=true;
    end if;
  end loop;
  if not v_changed then return 'duplicate'; end if;
  for v_day in select v_from+i from generate_series(0,v_until-v_from) i loop
    select coalesce(jsonb_agg(x order by x->>'ad_id'),'[]'::jsonb),
           coalesce(sum((x->>'spend_minor')::bigint),0)::bigint
      into v_rows,v_total from jsonb_array_elements(p_snapshot->'rows') x
      where (x->>'date')::date=v_day;
    insert into crm_private.marketing_spend_days
      (artist_id,ad_account_id,day,currency,timezone_name,extracted_at,partial,rows,spend_minor)
    values(v_artist,v_account,v_day,'GBP',v_zone,v_extracted,v_day=v_today,v_rows,v_total)
    on conflict (artist_id,ad_account_id,day) do update set
      currency=excluded.currency,timezone_name=excluded.timezone_name,
      extracted_at=excluded.extracted_at,partial=excluded.partial,
      rows=excluded.rows,spend_minor=excluded.spend_minor
    where marketing_spend_days.extracted_at<excluded.extracted_at;
  end loop;
  return 'applied';
end;
$$;
revoke all on function crm_private.store_marketing_spend_snapshot(jsonb) from public, anon, authenticated;
grant execute on function crm_private.store_marketing_spend_snapshot(jsonb) to service_role;

create function public.service_store_marketing_spend_snapshot(p_snapshot jsonb)
returns text language sql security invoker set search_path = pg_catalog as $$
  select crm_private.store_marketing_spend_snapshot(p_snapshot);
$$;
revoke all on function public.service_store_marketing_spend_snapshot(jsonb) from public, anon, authenticated;
grant execute on function public.service_store_marketing_spend_snapshot(jsonb) to service_role;

-- Resolve only an explicitly verified account identity; do not expose the
-- registry or an artist identifier to the caller. No anonymous/client grant.
create function public.service_marketing_spend_identity(p_account_id text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_identity jsonb;
begin
  if current_setting('role', true) is distinct from 'service_role'
     and session_user <> 'service_role' then
    raise exception 'service only' using errcode = '42501';
  end if;
  if coalesce(p_account_id,'') !~ '^act_[1-9][0-9]{1,24}$' then
    return null;
  end if;
  select jsonb_build_object('account_id',p_account_id,'currency','GBP','timezone',timezone_name)
    into v_identity from crm_private.meta_ad_account_identity
    where ad_account_id=substr(p_account_id,5);
  return v_identity;
end;
$$;
revoke all on function public.service_marketing_spend_identity(text) from public, anon, authenticated;
grant execute on function public.service_marketing_spend_identity(text) to service_role;
