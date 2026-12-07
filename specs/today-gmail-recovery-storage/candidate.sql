-- For a disposable database only. No migration, app RPC, or live writer.
create table crm_private.today_gmail_recovery_candidate (
  artist_id uuid not null,
  integration_id uuid not null,
  binding_generation uuid not null default gen_random_uuid(),
  provider_read_seq bigint check (provider_read_seq >= 0),
  inbox_commit_seq bigint,
  primary key (artist_id, integration_id),
  check (inbox_commit_seq is null or
    (provider_read_seq is not null and inbox_commit_seq > provider_read_seq))
);

-- Compare-and-swap against the previous verified binding. Generate an opaque
-- fresh value internally, so a later binding cannot reuse an old generation.
create function crm_private.begin_today_gmail_recovery_candidate(
  p_artist uuid, p_integration uuid, p_previous uuid
) returns uuid language plpgsql set search_path = pg_catalog
as $$
declare generation uuid;
begin
  if p_artist is null or p_integration is null then return null; end if;
  if p_previous is null then
    insert into crm_private.today_gmail_recovery_candidate(artist_id, integration_id)
    values(p_artist, p_integration)
    on conflict (artist_id, integration_id) do nothing
    returning binding_generation into generation;
  else
    update crm_private.today_gmail_recovery_candidate
    set binding_generation = gen_random_uuid(), provider_read_seq = null, inbox_commit_seq = null
    where artist_id = p_artist and integration_id = p_integration and binding_generation = p_previous
    returning binding_generation into generation;
  end if;
  return generation;
end $$;

-- Sequences must come from the same authoritative current-binding writer.
-- A provider read is not a commit. Only the first confirmed read is the anchor;
-- later routine reads do not move it and cannot reopen completed recovery.
create function crm_private.record_today_gmail_evidence_candidate(
  p_artist uuid, p_integration uuid, p_generation uuid, p_kind text, p_seq bigint
) returns boolean language plpgsql set search_path = pg_catalog
as $$
begin
  if p_seq is null or p_seq < 0 then return false; end if;
  if p_kind = 'provider_read' then
    update crm_private.today_gmail_recovery_candidate
    set provider_read_seq = p_seq
    where artist_id = p_artist and integration_id = p_integration
      and binding_generation = p_generation and provider_read_seq is null;
    return found;
  elsif p_kind = 'inbox_committed' then
    update crm_private.today_gmail_recovery_candidate
    set inbox_commit_seq = p_seq
    where artist_id = p_artist and integration_id = p_integration
      and binding_generation = p_generation
      and provider_read_seq is not null and p_seq > provider_read_seq and inbox_commit_seq is null;
    return found;
  end if;
  return false;
end $$;

create function crm_private.today_gmail_reconciled_candidate(
  p_artist uuid, p_integration uuid, p_generation uuid
) returns boolean language sql stable set search_path = pg_catalog
as $$
  select exists (select 1 from crm_private.today_gmail_recovery_candidate
    where artist_id = p_artist and integration_id = p_integration
      and binding_generation = p_generation and inbox_commit_seq is not null);
$$;

revoke all on table crm_private.today_gmail_recovery_candidate
  from public, anon, authenticated, service_role;
revoke all on function crm_private.begin_today_gmail_recovery_candidate(uuid,uuid,uuid),
  crm_private.record_today_gmail_evidence_candidate(uuid,uuid,uuid,text,bigint),
  crm_private.today_gmail_reconciled_candidate(uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
