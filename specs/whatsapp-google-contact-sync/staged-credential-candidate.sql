-- Disposable candidate, not an installed migration. No credential material.
-- Preserve unknown writes and immutable generation ownership across erasure.
create table crm_private.google_contacts_credential_stages (
  generation uuid primary key,
  artist_id uuid not null,
  integration_key text not null,
  expected_integration_id uuid,
  expected_binding_updated_at timestamptz,
  expected_previous_generation uuid,
  account_hash bytea,
  state text not null default 'reserved'
    check(state in ('reserved','written','committing','committed','abandoned')),
  reserved_at timestamptz not null default clock_timestamp(),
  written_at timestamptz,
  terminal_at timestamptz,
  cleanup_next_attempt_at timestamptz,
  cleanup_completed_at timestamptz,
  check(state in ('reserved') or written_at is not null)
);
alter table crm_private.google_contacts_credential_stages enable row level security;
revoke all on crm_private.google_contacts_credential_stages from public,anon,authenticated,service_role;

create or replace function public.reserve_google_contacts_credential(
  p_artist_id uuid,p_integration_key text,p_account_label text,
  p_expected_integration_id uuid,p_expected_binding_updated_at timestamptz,
  p_expected_previous_generation uuid,p_generation uuid
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_before jsonb;
begin
  v_before:=public.inspect_google_contacts_oauth_connection(p_artist_id,p_integration_key);
  if p_generation is null or nullif(btrim(p_account_label),'') is null
    or (v_before->>'integrationId')::uuid is distinct from p_expected_integration_id
    or (v_before->>'bindingUpdatedAt')::timestamptz is distinct from p_expected_binding_updated_at
    or (v_before->>'generation')::uuid is distinct from p_expected_previous_generation
    or (v_before->>'accountEmail' is not null and lower(btrim(v_before->>'accountEmail'))<>lower(btrim(p_account_label))) then
    raise exception 'Google Contacts stage binding rejected' using errcode='55000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('google-contacts-stage:'||p_generation::text,0));
  if exists(select 1 from crm_private.google_contacts_oauth_generations where generation=p_generation) then
    raise exception 'Google Contacts stage generation already registered' using errcode='55000';
  end if;
  insert into crm_private.google_contacts_credential_stages
    (generation,artist_id,integration_key,expected_integration_id,expected_binding_updated_at,expected_previous_generation,account_hash)
    values(p_generation,p_artist_id,p_integration_key,p_expected_integration_id,p_expected_binding_updated_at,
      p_expected_previous_generation,sha256(convert_to(lower(btrim(p_account_label)),'UTF8')));
  return jsonb_build_object('artistId',p_artist_id,'generation',p_generation,'state','reserved');
end;
$$;

create or replace function public.record_google_contacts_credential_written(p_artist_id uuid,p_generation uuid)
returns boolean language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts staging is backend-only' using errcode='42501';
  end if;
  update crm_private.google_contacts_credential_stages
    set state='written',written_at=coalesce(written_at,clock_timestamp())
    where artist_id=p_artist_id and generation=p_generation and state in ('reserved','written');
  return found;
end;
$$;

-- Serialize with both stage reservation and cleanup. A registered generation
-- can never reactivate a claimed abandoned stage, even after cascade erasure.
create or replace function crm_private.guard_staged_google_contacts_generation()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_stage crm_private.google_contacts_credential_stages%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('google-contacts-stage:'||new.generation::text,0));
  select * into v_stage from crm_private.google_contacts_credential_stages where generation=new.generation for update;
  if found then
    if v_stage.state<>'committing' or not exists(
      select 1 from public.artist_integrations i where i.id=new.integration_id
        and i.artist_id=v_stage.artist_id and i.integration_key=v_stage.integration_key
    ) then raise exception 'Google Contacts staged registration rejected' using errcode='55000'; end if;
    update crm_private.google_contacts_credential_stages set state='committed',terminal_at=clock_timestamp(),
      account_hash=null,expected_integration_id=null,expected_binding_updated_at=null,expected_previous_generation=null
      where generation=new.generation;
  end if;
  return new;
end;
$$;
create trigger guard_staged_google_contacts_generation before insert on crm_private.google_contacts_oauth_generations
for each row execute function crm_private.guard_staged_google_contacts_generation();

create or replace function public.finalize_google_contacts_credential(
  p_artist_id uuid,p_integration_key text,p_account_label text,
  p_expected_integration_id uuid,p_expected_binding_updated_at timestamptz,
  p_expected_previous_generation uuid,p_generation uuid
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_stage crm_private.google_contacts_credential_stages%rowtype; v_result jsonb;
begin
  -- Same lock order as disconnect/reconnect, then stage; no external I/O in SQL.
  perform public.inspect_google_contacts_oauth_connection(p_artist_id,p_integration_key);
  perform pg_advisory_xact_lock(hashtextextended('google-contacts-stage:'||p_generation::text,0));
  select * into v_stage from crm_private.google_contacts_credential_stages where generation=p_generation for update;
  if not found or v_stage.state<>'written' or v_stage.artist_id is distinct from p_artist_id
    or v_stage.integration_key is distinct from p_integration_key
    or v_stage.expected_integration_id is distinct from p_expected_integration_id
    or v_stage.expected_binding_updated_at is distinct from p_expected_binding_updated_at
    or v_stage.expected_previous_generation is distinct from p_expected_previous_generation
    or v_stage.account_hash is distinct from sha256(convert_to(lower(btrim(p_account_label)),'UTF8')) then
    raise exception 'Google Contacts staged finalization rejected' using errcode='55000';
  end if;
  update crm_private.google_contacts_credential_stages set state='committing' where generation=p_generation;
  v_result:=public.connect_google_contacts_oauth_generation(p_artist_id,p_integration_key,p_account_label,
    p_expected_integration_id,p_expected_binding_updated_at,p_expected_previous_generation,p_generation);
  if not exists(select 1 from crm_private.google_contacts_credential_stages where generation=p_generation and state='committed') then
    raise exception 'Google Contacts staged finalization incomplete' using errcode='55000';
  end if;
  return v_result;
end;
$$;

-- A positive registered-generation deletion is terminal evidence, unlike a
-- missing row. This tombstone survives account deletion for staged generations.
create or replace function crm_private.retire_erased_google_contacts_stage()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
begin
  update crm_private.google_contacts_credential_stages set state='abandoned',
    terminal_at=clock_timestamp(),account_hash=null
    where generation=old.generation and state='committed';
  return old;
end;
$$;
create trigger retire_erased_google_contacts_stage before delete on crm_private.google_contacts_oauth_generations
for each row execute function crm_private.retire_erased_google_contacts_stage();

-- Only acknowledged writes can become terminal cleanup candidates. An unknown
-- put response never establishes completion, even after a long timeout.
create or replace function public.claim_abandoned_google_contacts_credentials(p_limit integer)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_result jsonb;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts staging is backend-only' using errcode='42501';
  end if;
  if p_limit is null or p_limit<1 or p_limit>4 then
    raise exception 'Google Contacts stage cleanup limit invalid' using errcode='22023';
  end if;
  with eligible as (
    select s.generation from crm_private.google_contacts_credential_stages s
    where s.state in ('written','abandoned') and s.written_at is not null
      and (s.cleanup_next_attempt_at is not null or coalesce(s.terminal_at,s.written_at)<=clock_timestamp()-interval '24 hours')
      and s.cleanup_completed_at is null
      and (s.cleanup_next_attempt_at is null or s.cleanup_next_attempt_at<=clock_timestamp())
      and not exists(select 1 from crm_private.google_contacts_oauth_generations g where g.generation=s.generation)
    order by coalesce(s.terminal_at,s.written_at),s.generation limit p_limit for update skip locked
  ), claimed as (
    update crm_private.google_contacts_credential_stages s set state='abandoned',
      terminal_at=coalesce(s.terminal_at,clock_timestamp()),account_hash=null,
      expected_integration_id=null,expected_binding_updated_at=null,expected_previous_generation=null,
      cleanup_next_attempt_at=clock_timestamp()+interval '10 minutes'
    from eligible e where s.generation=e.generation returning s.artist_id,s.generation
  )
  select coalesce(jsonb_agg(jsonb_build_object('artistId',artist_id,'generation',generation)),'[]'::jsonb)
    into v_result from claimed;
  return v_result;
end;
$$;
create or replace function public.ack_abandoned_google_contacts_credential(p_artist_id uuid,p_generation uuid)
returns boolean language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts staging is backend-only' using errcode='42501';
  end if;
  update crm_private.google_contacts_credential_stages s
    set cleanup_completed_at=coalesce(s.cleanup_completed_at,clock_timestamp())
    where s.artist_id=p_artist_id and s.generation=p_generation and s.state='abandoned'
      and s.cleanup_next_attempt_at is not null
      and not exists(select 1 from crm_private.google_contacts_oauth_generations g where g.generation=s.generation);
  return found;
end;
$$;
revoke all on function crm_private.guard_staged_google_contacts_generation(),crm_private.retire_erased_google_contacts_stage()
  from public,anon,authenticated,service_role;
revoke all on function public.reserve_google_contacts_credential(uuid,text,text,uuid,timestamptz,uuid,uuid),
  public.record_google_contacts_credential_written(uuid,uuid),
  public.finalize_google_contacts_credential(uuid,text,text,uuid,timestamptz,uuid,uuid),
  public.claim_abandoned_google_contacts_credentials(integer),public.ack_abandoned_google_contacts_credential(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.reserve_google_contacts_credential(uuid,text,text,uuid,timestamptz,uuid,uuid),
  public.record_google_contacts_credential_written(uuid,uuid),
  public.finalize_google_contacts_credential(uuid,text,text,uuid,timestamptz,uuid,uuid),
  public.claim_abandoned_google_contacts_credentials(integer),public.ack_abandoned_google_contacts_credential(uuid,uuid)
  to service_role;
