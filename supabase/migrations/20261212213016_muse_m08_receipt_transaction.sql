-- Dormant M08 Muse transaction. No authority rows or credentials provisioned.
-- CRM service_role calls these wrappers after opaque credential auth.
-- Authority writers need a separately reviewed provisioning path; no grant here.
-- Authority and receipts share the existing CRM Postgres transaction.
create table crm_private.muse_m08_authority (
  provider_account_id text primary key check(provider_account_id ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  credential_id text not null unique check(credential_id ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  artist_id uuid not null references public.artists(id) on delete restrict,
  artist_ref text not null check(artist_ref ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  wire_account text not null check(wire_account ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  storage_account text not null check(storage_account ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  binding_epoch bigint not null check(binding_epoch between 1 and 9007199254740991),
  effective_from_ms bigint not null check(effective_from_ms between 1 and 9007199254740991),
  not_before timestamptz not null,
  expires_at timestamptz not null check(expires_at>not_before),
  approved boolean not null default false,
  revoked boolean not null default true,
  policy jsonb not null check(jsonb_typeof(policy)='object'),
  unique(artist_id,wire_account),
  unique(artist_id,storage_account)
);
-- Do not delete/reinsert registry identities to bypass a previously used epoch.
create function crm_private.muse_m08_authority_monotonic() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='DELETE' then raise exception 'muse_m08_authority_delete_denied'; end if;
  if new.provider_account_id<>old.provider_account_id
    or new.binding_epoch<old.binding_epoch or new.effective_from_ms<old.effective_from_ms
    or ((new.artist_id,new.artist_ref,new.wire_account,new.storage_account,new.binding_epoch,new.effective_from_ms)
        is distinct from
        (old.artist_id,old.artist_ref,old.wire_account,old.storage_account,old.binding_epoch,old.effective_from_ms)
        and (new.binding_epoch<=old.binding_epoch or new.effective_from_ms<=old.effective_from_ms)) then
    raise exception 'muse_m08_authority_epoch_invalid';
  end if;
  return new;
end; $$;
create trigger muse_m08_authority_monotonic before update or delete on crm_private.muse_m08_authority
for each row execute function crm_private.muse_m08_authority_monotonic();

create table crm_private.muse_m08_receipt (
  provider_account_id text not null references crm_private.muse_m08_authority(provider_account_id),
  batch_id text not null,
  receipt_id uuid not null unique default gen_random_uuid(),
  artist_id uuid not null references public.artists(id) on delete restrict,
  provenance jsonb not null,
  admitted_policy jsonb not null,
  admitted_start timestamptz not null,
  admitted_end timestamptz not null check(admitted_end>admitted_start),
  payload jsonb not null,
  primary key(provider_account_id,batch_id)
);
create table crm_private.muse_m08_fact (
  receipt_id uuid not null references crm_private.muse_m08_receipt(receipt_id),
  metric text not null,
  observation jsonb not null,
  primary key(receipt_id,metric)
);
create function crm_private.muse_m08_immutable() returns trigger language plpgsql set search_path=pg_catalog as $$
begin raise exception 'muse_m08_admission_immutable'; end; $$;
create trigger muse_m08_receipt_immutable before update on crm_private.muse_m08_receipt
for each row execute function crm_private.muse_m08_immutable();
create trigger muse_m08_fact_immutable before update on crm_private.muse_m08_fact
for each row execute function crm_private.muse_m08_immutable();

alter table crm_private.muse_m08_authority enable row level security;
alter table crm_private.muse_m08_receipt enable row level security;
alter table crm_private.muse_m08_fact enable row level security;
revoke all on crm_private.muse_m08_authority,crm_private.muse_m08_receipt,crm_private.muse_m08_fact
from public,anon,authenticated,service_role;

create function crm_private.muse_m08_transaction(
  p_operation text,p_credential_id text,p_expected_binding jsonb,p_batch jsonb,p_expected_policy jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  a crm_private.muse_m08_authority%rowtype;
  r crm_private.muse_m08_receipt%rowtype;
  v_now timestamptz;
  v_start timestamptz;
  v_end timestamptz;
  v_from date;
  v_to date;
  v_policy jsonb;
  v_binding jsonb;
  v_content jsonb;
  v_count integer;
  v_batch_id text:=p_batch->>'batch_id';
  v_midnight text;
  v_obs jsonb;
  v_metric text;
  v_status text;
  v_absent jsonb:=jsonb_build_object('status',404,'code','receipt_not_found');
  v_invalid jsonb:=jsonb_build_object('status',422,'code','invalid_batch');
  v_forbidden jsonb:=jsonb_build_object('status',403,'code','forbidden');
  v_conflict jsonb:=jsonb_build_object('status',409,'code','conflict');
begin
  if p_operation not in ('admit','reconcile') or p_operation is null then return v_forbidden; end if;
  if jsonb_typeof(p_batch) is distinct from 'object'
    or v_batch_id is null or v_batch_id !~ '^muse-batch-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(p_batch->'observations') is distinct from 'array'
  then return case when p_operation='reconcile' then v_absent else v_invalid end; end if;
  if jsonb_array_length(p_batch->'observations') not between 1 and 3 then
    return case when p_operation='reconcile' then v_absent else v_invalid end;
  end if;

  -- Single authoritative row for the stable Instagram identity AND opaque
  -- credential. Recheck DB clock after lock; policy/rebind/revoke use same row.
  select * into a from crm_private.muse_m08_authority
  where provider_account_id=p_expected_binding->>'providerAccountId'
    and credential_id=p_credential_id for update;
  v_now:=clock_timestamp();
  if not found or not a.approved or a.revoked or v_now<a.not_before or v_now>=a.expires_at
    or a.effective_from_ms>extract(epoch from v_now)*1000
  then return case when p_operation='reconcile' then v_absent else v_forbidden end; end if;
  v_binding:=jsonb_build_object('version',1,'provider','muse','providerAccountId',a.provider_account_id,
    'bindingEpoch',a.binding_epoch,'effectiveFromMs',a.effective_from_ms,'artistRef',a.artist_ref,
    'accountRef',a.wire_account,'storageAccount',a.storage_account);
  if v_binding is distinct from p_expected_binding then
    return case when p_operation='reconcile' then v_absent else v_forbidden end;
  end if;

  select p_batch || jsonb_build_object('observations',jsonb_agg(x order by (x->>'metric') collate "C"))
    into v_content from jsonb_array_elements(p_batch->'observations') x;
  select * into r from crm_private.muse_m08_receipt
    where provider_account_id=a.provider_account_id and batch_id=v_batch_id;
  if p_operation='reconcile' then
    -- Exact prior normalized payload only; no fallback to INSERT and no old
    -- policy from claimant. Immutable stored policy proves admitted scope.
    if not found or r.artist_id<>a.artist_id or r.provenance<>v_binding or r.payload<>v_content
      or r.admitted_start<to_timestamp(a.effective_from_ms/1000.0)
      or r.admitted_policy->>'account_ref' is distinct from a.wire_account
      or r.admitted_policy->>'period_start' is distinct from r.payload->>'period_start'
      or r.admitted_policy->>'period_end' is distinct from r.payload->>'period_end'
      or r.admitted_policy->>'timezone' is distinct from r.payload->>'timezone' then return v_absent; end if;
    return jsonb_build_object('status',200,'receipt_id',r.receipt_id);
  end if;
  -- Current-week admission. A still-current credential cannot admit an old
  -- period after rotate. An explicit reconciliation call is a different RPC.
  v_policy:=a.policy;
  if p_expected_policy is distinct from v_policy then return v_forbidden; end if;
  if (select count(*) from jsonb_object_keys(v_content))<>10
    or v_content->'v' is distinct from '1'::jsonb
    or v_policy->>'account_ref' is distinct from a.wire_account
    or exists(select 1 from unnest(array['account_ref','coverage','period_end','period_start','source_surface','timezone']) k
              where jsonb_typeof(v_content->k) is distinct from 'string'
                 or v_content->k is distinct from v_policy->k)
    or v_policy->>'source_surface' is distinct from 'instagram_insights'
    or coalesce(v_policy->>'coverage','') not in ('all_distribution','organic_only')
    or jsonb_typeof(v_policy->'definitions') is distinct from 'object'
    or coalesce(v_policy->>'period_start','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(v_policy->>'period_end','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(v_content->>'observed_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
  then return v_invalid; end if;
  v_from:=(v_policy->>'period_start')::date; v_to:=(v_policy->>'period_end')::date;
  if v_to-v_from<>7 then return v_invalid; end if;
  v_start:=v_from::timestamp at time zone (v_policy->>'timezone');
  v_end:=v_to::timestamp at time zone (v_policy->>'timezone');
  v_midnight:=to_char(v_end at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  if v_midnight is distinct from v_policy->>'period_end_at'
    or v_start<to_timestamp(a.effective_from_ms/1000.0)
    or (v_content->>'observed_at')::timestamptz < v_end
    or (v_content->>'observed_at')::timestamptz > v_now then return v_invalid; end if;
  select count(*) into v_count from jsonb_object_keys(v_policy->'definitions');
  if jsonb_array_length(v_content->'observations')<>v_count then return v_invalid; end if;
  for v_obs in select x from jsonb_array_elements(v_content->'observations') x loop
    v_metric:=v_obs->>'metric'; v_status:=v_obs->>'status';
    if jsonb_typeof(v_obs) is distinct from 'object'
      or (select count(*) from jsonb_object_keys(v_obs))<>7
      or v_metric is null or v_metric not in ('views','accounts_reached','content_interactions')
      or (select count(*) from jsonb_array_elements(v_content->'observations') x where x->>'metric'=v_metric)<>1
      or v_obs->>'unit' is distinct from 'count'
      or v_obs->>'definition_id' is null or v_obs->>'definition_id' !~ '^[a-z0-9][a-z0-9_-]{0,79}$'
      or v_obs->'definition_id' is distinct from v_policy->'definitions'->v_metric
      or coalesce(v_status,'') not in ('observed','unavailable') then return v_invalid; end if;
    if v_status='observed' then
      if jsonb_typeof(v_obs->'value') is distinct from 'number'
        or coalesce(v_obs->>'value','') !~ '^(0|[1-9][0-9]{0,15})$'
        or (v_obs->>'value')::numeric>9007199254740991
        or v_obs->'reason' is distinct from 'null'::jsonb
        or coalesce(v_obs->>'evidence_ref','') !~ '^sha256:[0-9a-f]{64}$' then return v_invalid; end if;
    elsif v_obs->'value' is distinct from 'null'::jsonb or v_obs->'evidence_ref' is distinct from 'null'::jsonb
      or coalesce(v_obs->>'reason','') not in ('not_shown','ambiguous_definition','source_unavailable')
    then return v_invalid; end if;
  end loop;

  if r.receipt_id is not null then
    if r.artist_id<>a.artist_id or r.provenance<>v_binding or r.payload<>v_content
      or r.admitted_policy<>v_policy then return v_conflict; end if;
    return jsonb_build_object('status',200,'receipt_id',r.receipt_id);
  end if;
  -- Preserve the existing M08 logical overlap rule independently of batch ID.
  if exists(select 1 from crm_private.muse_m08_receipt old
    join crm_private.muse_m08_fact f on f.receipt_id=old.receipt_id
    cross join lateral jsonb_array_elements(v_content->'observations') x
    where old.provider_account_id=a.provider_account_id
      and old.admitted_start<v_end and old.admitted_end>v_start
      and old.admitted_policy->>'coverage'=v_policy->>'coverage'
      and f.metric=x->>'metric'
      and f.observation->>'definition_id'=x->>'definition_id') then return v_conflict; end if;
  insert into crm_private.muse_m08_receipt
    (provider_account_id,batch_id,artist_id,provenance,admitted_policy,admitted_start,admitted_end,payload)
    values(a.provider_account_id,v_batch_id,a.artist_id,v_binding,v_policy,v_start,v_end,v_content)
    returning * into r;
  insert into crm_private.muse_m08_fact(receipt_id,metric,observation)
    select r.receipt_id,x->>'metric',x from jsonb_array_elements(v_content->'observations') x;
  return jsonb_build_object('status',201,'receipt_id',r.receipt_id);
exception when invalid_datetime_format or datetime_field_overflow or invalid_parameter_value or invalid_text_representation then
  return case when p_operation='reconcile' then v_absent else v_invalid end;
end; $$;

create function public.service_muse_m08_admit(p_credential_id text,p_expected_binding jsonb,p_batch jsonb,p_expected_policy jsonb)
returns jsonb language sql security invoker set search_path=pg_catalog as $$
  select crm_private.muse_m08_transaction('admit',p_credential_id,p_expected_binding,p_batch,p_expected_policy)
$$;
create function public.service_muse_m08_reconcile(p_credential_id text,p_expected_binding jsonb,p_batch jsonb)
returns jsonb language sql security invoker set search_path=pg_catalog as $$
  select crm_private.muse_m08_transaction('reconcile',p_credential_id,p_expected_binding,p_batch,null)
$$;
revoke all on function crm_private.muse_m08_authority_monotonic(),crm_private.muse_m08_immutable(),
  crm_private.muse_m08_transaction(text,text,jsonb,jsonb,jsonb),
  public.service_muse_m08_admit(text,jsonb,jsonb,jsonb),public.service_muse_m08_reconcile(text,jsonb,jsonb)
from public,anon,authenticated,service_role;
grant execute on function crm_private.muse_m08_transaction(text,text,jsonb,jsonb,jsonb),
  public.service_muse_m08_admit(text,jsonb,jsonb,jsonb),public.service_muse_m08_reconcile(text,jsonb,jsonb) to service_role;
