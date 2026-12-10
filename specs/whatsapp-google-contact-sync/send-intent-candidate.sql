-- #1594 isolated send-intent candidate. Not a deployed migration.
-- An intent survives a Worker crash, expired lease, or lost acknowledgement.
-- Hashes are private pseudonymous data, not anonymized data.
create table crm_private.google_contacts_send_intents (
  artist_id uuid not null,
  phone_hash bytea not null,
  account_hash bytea not null,
  -- Tenant integration deletion removes its intents; deleting a generation alone
  -- must not discard the durable duplicate-send fence.
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  intent_id uuid not null unique default gen_random_uuid(),
  outbox_id uuid not null,
  worker_id text not null,
  binding_updated_at timestamptz not null,
  oauth_generation uuid not null references crm_private.google_contacts_oauth_generations(generation),
  state text not null default 'reserved' check (state in ('reserved','confirmed')),
  created_at timestamptz not null default clock_timestamp(),
  primary key (artist_id, phone_hash),
  unique (account_hash, phone_hash),
  check (octet_length(phone_hash)=32 and octet_length(account_hash)=32)
);
alter table crm_private.google_contacts_send_intents enable row level security;
revoke all on crm_private.google_contacts_send_intents from public, anon, authenticated, service_role;

-- No credential or route authority comes from the Worker arguments. They are
-- expected values only; compare them with the live leased row and pinned route.
-- Lock order integration -> job -> client, matching recovery's integration/job order.
create or replace function crm_private.google_contacts_intent_context(
  p_outbox_id uuid, p_worker_id text, p_phone text,
  p_account_label text, p_generation uuid, p_binding_updated_at timestamptz
) returns table(artist_id uuid, integration_id uuid, phone_hash bytea, account_hash bytea)
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_artist uuid;
  v_slug text;
  v_integration public.artist_integrations%rowtype;
  v_job public.integration_outbox%rowtype;
  v_phone text;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts intent is backend-only' using errcode='42501';
  end if;
  if coalesce(p_worker_id,'') !~ '^[a-z][a-z0-9_-]{2,127}$'
    or coalesce(p_phone,'') !~ E'^\\+[1-9][0-9]{7,14}$'
    or nullif(btrim(p_account_label),'') is null
    or p_generation is null or p_binding_updated_at is null or not isfinite(p_binding_updated_at) then
    raise exception 'Google Contacts intent proof invalid' using errcode='22023';
  end if;
  select o.artist_id, a.slug into v_artist,v_slug
  from public.integration_outbox o join public.artists a on a.id=o.artist_id
  where o.id=p_outbox_id and o.kind='google_contact_create' and a.is_active;
  if not found then
    raise exception 'Google Contacts intent job invalid' using errcode='55000';
  end if;
  select i.* into v_integration from public.artist_integrations i
  where i.artist_id=v_artist and i.integration_type='calendar'
    and i.provider='google' and i.integration_key='google_calendar_'||v_slug
  for update;
  if not found or v_integration.is_enabled is distinct from true
    or v_integration.updated_at is distinct from p_binding_updated_at
    or lower(btrim(v_integration.external_account_label)) is distinct from lower(btrim(p_account_label))
    or not crm_private.google_contacts_sync_enabled(v_artist) then
    raise exception 'Google Contacts intent binding invalid' using errcode='55000';
  end if;
  -- Recheck generation while holding the integration lock, in the same
  -- transaction that grants or finishes a send permit.
  perform public.read_google_contacts_oauth_binding(v_artist,v_integration.integration_key,p_account_label,p_generation);
  select o.* into v_job from public.integration_outbox o
  where o.id=p_outbox_id and o.kind='google_contact_create' and o.artist_id=v_artist for update;
  if not found or v_job.status<>'leased' or v_job.leased_by is distinct from p_worker_id
    or v_job.lease_expires_at is null or v_job.lease_expires_at<=clock_timestamp()
    or v_job.payload->>'client_id' is distinct from v_job.client_id::text
    or v_job.dedupe_key is distinct from ('google_contact_create:'||v_artist::text||':'||v_job.client_id::text)
    or not crm_private.google_contact_client_eligible(v_artist,v_job.client_id) then
    raise exception 'Google Contacts intent lease invalid' using errcode='55000';
  end if;
  select c.phone_normalized into v_phone from public.clients c where c.id=v_job.client_id for share;
  if not found or v_phone is distinct from p_phone then
    raise exception 'Google Contacts intent phone changed' using errcode='55000';
  end if;
  return query select v_artist,v_integration.id,
    sha256(convert_to(v_phone,'UTF8')),
    sha256(convert_to(lower(btrim(v_integration.external_account_label)),'UTF8'));
end;
$$;
revoke all on function crm_private.google_contacts_intent_context(uuid,text,text,text,uuid,timestamptz)
 from public,anon,authenticated,service_role;

-- A positive exact-phone observation may confirm an unresolved intent, even
-- after the original lease expires. Absence cannot remove the fence.
-- Reserve returns a new permit ONLY on the inserting transaction. A repeated
-- request, including one whose response was lost, never returns that permit.
create or replace function public.prepare_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_observed_existing boolean default false
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record; v_intent uuid; v_existing crm_private.google_contacts_send_intents%rowtype;
begin
  if p_observed_existing is null then
    raise exception 'Google Contacts intent observation invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  insert into crm_private.google_contacts_send_intents
    (artist_id,phone_hash,account_hash,integration_id,outbox_id,worker_id,binding_updated_at,oauth_generation,state)
  values (v_ctx.artist_id,v_ctx.phone_hash,v_ctx.account_hash,v_ctx.integration_id,
    p_outbox_id,p_worker_id,p_binding_updated_at,p_generation,
    case when p_observed_existing then 'confirmed' else 'reserved' end)
  on conflict do nothing returning intent_id into v_intent;
  if v_intent is not null then
    if p_observed_existing then return jsonb_build_object('status','existing'); end if;
    return jsonb_build_object('status','reserved','intent_id',v_intent);
  end if;
  select i.* into v_existing from crm_private.google_contacts_send_intents i
  where i.artist_id=v_ctx.artist_id and i.phone_hash=v_ctx.phone_hash for update;
  if not found or v_existing.account_hash is distinct from v_ctx.account_hash
     or v_existing.integration_id is distinct from v_ctx.integration_id then
    return jsonb_build_object('status','binding_conflict');
  end if;
  if p_observed_existing then
    update crm_private.google_contacts_send_intents set state='confirmed'
    where intent_id=v_existing.intent_id;
    return jsonb_build_object('status','existing');
  end if;
  return jsonb_build_object('status','blocked');
end;
$$;
revoke all on function public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean) to service_role;

-- Only the exact original reservation, with live lease and unchanged binding,
-- may be released after a definitive provider rejection. A timeout, ambiguous
-- response, failed acknowledgement or empty search is NEVER such a rejection.
-- The trusted adapter must classify the definitive rejection, not the browser.
create or replace function public.finish_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_intent_id uuid,p_disposition text
) returns boolean
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record;
begin
  if p_disposition is null or p_disposition not in ('confirmed','definitive_rejection') then
    raise exception 'Google Contacts intent disposition invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  if p_disposition='confirmed' then
    update crm_private.google_contacts_send_intents i set state='confirmed'
    where i.intent_id=p_intent_id and i.outbox_id=p_outbox_id
      and i.worker_id=p_worker_id and i.artist_id=v_ctx.artist_id
      and i.integration_id=v_ctx.integration_id and i.account_hash=v_ctx.account_hash
      and i.phone_hash=v_ctx.phone_hash and i.binding_updated_at=p_binding_updated_at
      and i.oauth_generation=p_generation;
  else
    delete from crm_private.google_contacts_send_intents i
    where i.intent_id=p_intent_id and i.outbox_id=p_outbox_id
      and i.worker_id=p_worker_id and i.artist_id=v_ctx.artist_id
      and i.integration_id=v_ctx.integration_id and i.account_hash=v_ctx.account_hash
      and i.phone_hash=v_ctx.phone_hash and i.binding_updated_at=p_binding_updated_at
      and i.oauth_generation=p_generation
      and i.state='reserved';
  end if;
  return found;
end;
$$;
revoke all on function public.finish_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.finish_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text) to service_role;

-- Positive evidence and the outbox success must commit under the same
-- generation/lease lock. Never acknowledge success through the legacy RPC
-- after releasing the fence transaction.
create or replace function public.complete_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_intent_id uuid,p_result_code text
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record; v_result jsonb;
begin
  if p_result_code is null or p_result_code not in ('created','existing')
    or (p_result_code='created' and p_intent_id is null)
    or (p_result_code='existing' and p_intent_id is not null) then
    raise exception 'Google Contacts completion invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  if p_result_code='created' then
    if not public.finish_google_contact_send(p_outbox_id,p_worker_id,p_phone,p_account_label,
      p_generation,p_binding_updated_at,p_intent_id,'confirmed') then
      raise exception 'Google Contacts completion permit invalid' using errcode='55000';
    end if;
  else
    -- The trusted provider adapter has performed a positive exact-phone
    -- observation for this job; prepare recorded that observation.
    if not exists(select 1 from crm_private.google_contacts_send_intents i
      where i.artist_id=v_ctx.artist_id and i.integration_id=v_ctx.integration_id
        and i.account_hash=v_ctx.account_hash and i.phone_hash=v_ctx.phone_hash
        and i.state='confirmed') then
      raise exception 'Google Contacts completion observation missing' using errcode='55000';
    end if;
  end if;
  v_result:=public.record_google_contact_outbox_result(p_outbox_id,p_worker_id,true,p_result_code,null);
  if v_result->>'status' is distinct from 'succeeded' then
    raise exception 'Google Contacts completion acknowledgement invalid' using errcode='55000';
  end if;
  return v_result;
end;
$$;
revoke all on function public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text) to service_role;

-- A late error from a retired grant is not evidence that the current grant
-- failed. The same current generation and live lease checks apply to failures.
create or replace function public.fail_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_error_code text
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record; v_status public.outbox_status;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts failure is backend-only' using errcode='42501';
  end if;
  if coalesce(p_error_code,'') !~ '^[a-z][a-z0-9_]{2,63}$' then
    raise exception 'Google Contacts failure code invalid' using errcode='22023';
  end if;
  -- A lost completion receipt may be followed by an error. Read-only
  -- acknowledgement of an already-succeeded job cannot change its state.
  select o.status into v_status from public.integration_outbox o
    where o.id=p_outbox_id and o.kind='google_contact_create';
  if v_status='succeeded' then
    return jsonb_build_object('status','succeeded','changed',false);
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  return public.record_google_contact_outbox_result(p_outbox_id,p_worker_id,false,null,p_error_code);
end;
$$;
revoke all on function public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text)
  from public,anon,authenticated,service_role;
grant execute on function public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text) to service_role;
