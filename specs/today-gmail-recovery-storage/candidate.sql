-- For a disposable database only. No migration, app RPC, or live writer.
create table crm_private.today_gmail_recovery_candidate (
  artist_id uuid not null,
  integration_id uuid not null,
  binding_generation uuid not null default gen_random_uuid(),
  recovery_window uuid not null default gen_random_uuid(),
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
    set binding_generation = gen_random_uuid(), recovery_window = gen_random_uuid(),
      provider_read_seq = null, inbox_commit_seq = null
    where artist_id = p_artist and integration_id = p_integration and binding_generation = p_previous
    returning binding_generation into generation;
  end if;
  return generation;
end $$;

-- Rotate only the expected active, unreconciled window. A new scan must
-- establish its own provider-read evidence under the same binding.
create function crm_private.rotate_today_gmail_window_candidate(
  p_artist uuid, p_integration uuid, p_generation uuid, p_previous_window uuid
) returns uuid language sql set search_path = pg_catalog
as $$
  update crm_private.today_gmail_recovery_candidate
  set recovery_window = gen_random_uuid(), provider_read_seq = null
  where artist_id = p_artist and integration_id = p_integration
    and binding_generation = p_generation and recovery_window = p_previous_window
    and inbox_commit_seq is null
  returning recovery_window;
$$;

-- Sequences must come from the same authoritative current-binding writer.
-- A provider read is not a commit. Only the first confirmed read is the anchor;
-- later routine reads do not move it and cannot reopen completed recovery.
create function crm_private.record_today_gmail_evidence_candidate(
  p_artist uuid, p_integration uuid, p_generation uuid, p_window uuid, p_kind text, p_seq bigint
) returns boolean language plpgsql set search_path = pg_catalog
as $$
begin
  -- Recovery completion belongs exclusively to the atomic snapshot finalizer.
  if p_kind is distinct from 'provider_read' or p_seq is null or p_seq < 0 then
    return false;
  end if;
  update crm_private.today_gmail_recovery_candidate
  set provider_read_seq = p_seq
  where artist_id = p_artist and integration_id = p_integration
    and binding_generation = p_generation and recovery_window = p_window
    and provider_read_seq is null;
  return found;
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
  crm_private.rotate_today_gmail_window_candidate(uuid,uuid,uuid,uuid),
  crm_private.record_today_gmail_evidence_candidate(uuid,uuid,uuid,uuid,text,bigint),
  crm_private.today_gmail_reconciled_candidate(uuid,uuid,uuid)
  from public, anon, authenticated, service_role;

-- Disposable stand-in for the Today-visible snapshot, not production data.
-- No provider IDs, subject, body, or address are needed for this proof.
create table crm_private.today_gmail_fixture_clients (
  artist_id uuid not null,
  client_id uuid not null,
  primary key (artist_id, client_id)
);
create table crm_private.today_gmail_fixture_snapshot (
  artist_id uuid not null,
  integration_id uuid not null,
  binding_generation uuid not null,
  client_id uuid not null,
  last_message_at timestamptz not null check (isfinite(last_message_at)),
  direction text not null check (direction in ('inbound','outbound')),
  primary key (artist_id, integration_id, binding_generation, client_id),
  foreign key (artist_id, client_id) references crm_private.today_gmail_fixture_clients(artist_id,client_id)
);

-- Only the trusted snapshot worker may attest to a complete scan. Pair the
-- durable receipt with the snapshot rows in one statement/transaction; any
-- row error rolls the receipt back too. The generation and window filters fence writes
-- from a delayed worker even after the provider read succeeded.
create function crm_private.commit_today_gmail_snapshot_candidate(
  p_artist uuid, p_integration uuid, p_generation uuid, p_window uuid, p_seq bigint,
  p_scan_complete boolean, p_rows jsonb
) returns boolean language plpgsql set search_path = pg_catalog
as $$
begin
  if p_scan_complete is distinct from true
    or jsonb_typeof(p_rows) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_rows) > 500 then return false; end if;
  if p_seq is null or p_seq < 0 then return false; end if;
  -- Claim the current unreconciled binding by updating its row. This holds
  -- the row lock through snapshot insertion and transaction completion.
  update crm_private.today_gmail_recovery_candidate
  set inbox_commit_seq = p_seq
  where artist_id = p_artist and integration_id = p_integration
    and binding_generation = p_generation and recovery_window = p_window
    and provider_read_seq is not null and p_seq > provider_read_seq
    and inbox_commit_seq is null;
  if not found then return false; end if;

  insert into crm_private.today_gmail_fixture_snapshot
    (artist_id,integration_id,binding_generation,client_id,last_message_at,direction)
  select p_artist,p_integration,p_generation,r.client_id,r.last_message_at,r.direction
  from jsonb_to_recordset(p_rows) as r(client_id uuid,last_message_at timestamptz,direction text);
  return true;
end $$;

revoke all on table crm_private.today_gmail_fixture_snapshot, crm_private.today_gmail_fixture_clients
  from public, anon, authenticated, service_role;
revoke all on function crm_private.commit_today_gmail_snapshot_candidate(uuid,uuid,uuid,uuid,bigint,boolean,jsonb)
  from public, anon, authenticated, service_role;
