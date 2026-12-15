-- Gmail connection generation and reconciliation receipts (#1572).
--
-- One server-side generation per Gmail integration row. Every authorization
-- transition rotates it (reconnect or disable). A complete inbox reconciliation
-- is recorded only through service_commit_gmail_inbox_reconciliation, in one
-- transaction with the snapshot rows, and only for the current generation.
-- Reconnect alone never recovers health; partial or stale scans never recover.
-- Notification dismissal on reconnect is unchanged.

create table crm_private.gmail_connection_generation (
  integration_id uuid primary key references public.artist_integrations(id) on delete cascade,
  artist_id uuid not null references public.artists(id) on delete cascade,
  generation uuid not null default gen_random_uuid(),
  rotated_at timestamptz not null default now()
);

create table crm_private.gmail_reconciliation_receipts (
  integration_id uuid primary key references public.artist_integrations(id) on delete cascade,
  artist_id uuid not null,
  generation uuid not null,
  row_count integer not null check (row_count >= 0),
  reconciled_at timestamptz not null
);

alter table crm_private.gmail_connection_generation enable row level security;
alter table crm_private.gmail_reconciliation_receipts enable row level security;
revoke all on table crm_private.gmail_connection_generation,
  crm_private.gmail_reconciliation_receipts
  from public, anon, authenticated, service_role;

create or replace function crm_private.rotate_gmail_connection_generation(p_integration uuid, p_artist uuid)
returns uuid
language sql
security definer
set search_path = pg_catalog, crm_private
as $$
  insert into crm_private.gmail_connection_generation (integration_id, artist_id)
  values (p_integration, p_artist)
  on conflict (integration_id) do update
    set generation = gen_random_uuid(), rotated_at = now()
  returning generation;
$$;

revoke all on function crm_private.rotate_gmail_connection_generation(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Backend-only: the Worker reads the current generation before it scans.
create or replace function public.service_begin_gmail_scan(p_artist_id uuid, p_integration_key text)
returns table (connection_id uuid, binding_generation uuid)
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_id uuid;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Gmail scan begin is backend-only' using errcode = '42501';
  end if;
  select i.id into v_id
  from public.artist_integrations i
  where i.artist_id = p_artist_id
    and i.integration_type = 'email'::public.artist_integration_type
    and i.provider = 'google'
    and i.integration_key = p_integration_key
    and i.is_enabled;
  if v_id is null then
    return;
  end if;
  insert into crm_private.gmail_connection_generation (integration_id, artist_id)
  values (v_id, p_artist_id)
  on conflict (integration_id) do nothing;
  return query
    select g.integration_id, g.generation
    from crm_private.gmail_connection_generation g
    where g.integration_id = v_id;
end;
$$;

revoke all on function public.service_begin_gmail_scan(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_begin_gmail_scan(uuid, text) to service_role;

-- Backend-only, one transaction: snapshot rows, receipt and health recovery.
-- Returns false, and writes nothing, unless the scan was complete and the
-- generation is still the current one for this exact connection.
create or replace function public.service_commit_gmail_inbox_reconciliation(
  p_artist_id uuid,
  p_integration_key text,
  p_generation uuid,
  p_scan_complete boolean,
  p_rows jsonb
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_id uuid;
  v_current uuid;
  v_count integer;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Gmail reconciliation commit is backend-only' using errcode = '42501';
  end if;
  if p_scan_complete is distinct from true
    or p_generation is null
    or jsonb_typeof(p_rows) is distinct from 'array'
    or jsonb_array_length(p_rows) > 500 then
    return false;
  end if;
  select i.id into v_id
  from public.artist_integrations i
  where i.artist_id = p_artist_id
    and i.integration_type = 'email'::public.artist_integration_type
    and i.provider = 'google'
    and i.integration_key = p_integration_key
    and i.is_enabled
  for update;
  if v_id is null then
    return false;
  end if;
  select g.generation into v_current
  from crm_private.gmail_connection_generation g
  where g.integration_id = v_id
  for update;
  if v_current is distinct from p_generation then
    return false;
  end if;
  select count(*) into v_count
  from jsonb_to_recordset(p_rows) as r(client_id uuid, subject text, last_message_at timestamptz, direction text);
  if v_count <> jsonb_array_length(p_rows) then
    return false;
  end if;
  if (select count(distinct r.client_id)
      from jsonb_to_recordset(p_rows) as r(client_id uuid, subject text, last_message_at timestamptz, direction text))
     <> v_count then
    return false;
  end if;

  insert into public.gmail_client_metadata_snapshots
    (artist_id, client_id, subject, last_message_at, direction, refreshed_at)
  select p_artist_id, r.client_id, coalesce(r.subject, ''), r.last_message_at, r.direction, now()
  from jsonb_to_recordset(p_rows) as r(client_id uuid, subject text, last_message_at timestamptz, direction text)
  on conflict (artist_id, client_id) do update
    set subject = excluded.subject,
        last_message_at = excluded.last_message_at,
        direction = excluded.direction,
        refreshed_at = excluded.refreshed_at;
  delete from public.gmail_client_metadata_snapshots s
  where s.artist_id = p_artist_id
    and s.last_message_at < now() - interval '30 days';

  insert into crm_private.gmail_reconciliation_receipts
    (integration_id, artist_id, generation, row_count, reconciled_at)
  values (v_id, p_artist_id, p_generation, v_count, now())
  on conflict (integration_id) do update
    set generation = excluded.generation,
        row_count = excluded.row_count,
        reconciled_at = excluded.reconciled_at;

  update public.artist_integrations i
  set last_success_at = now(),
      last_error_at = null,
      last_error_category = 'none'::public.integration_error_category
  where i.id = v_id;
  return true;
end;
$$;

revoke all on function public.service_commit_gmail_inbox_reconciliation(uuid, text, uuid, boolean, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.service_commit_gmail_inbox_reconciliation(uuid, text, uuid, boolean, jsonb)
  to service_role;

-- Surface revoked Google Gmail authorization to the affected artist.
-- No provider request, token access, client message, or historical replay.
-- The existing Gmail Worker remains the authority on invalid_grant.
--
-- Transition-only trigger: a manual disconnect has no revoked-token alert.
-- Successful OAuth reconnection dismisses its previous alert.

create or replace function crm_private.handle_gmail_authorization_transition()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_recipient uuid;
  v_event_key text;
begin
  if new.integration_type <> 'email'::public.artist_integration_type
     or new.provider <> 'google'
     or old.is_enabled is not distinct from new.is_enabled then
    return new;
  end if;

  -- Every authorization transition starts a new binding generation. A receipt
  -- from an earlier generation can never recover this connection.
  perform crm_private.rotate_gmail_connection_generation(new.id, new.artist_id);

  if old.is_enabled and not new.is_enabled
     and new.configuration ->> 'disabled_reason' = 'gmail_refresh_token_revoked' then
    -- The existing service_disable_gmail_integration RPC only wrote a safe
    -- configuration reason; expose the authorization failure in status metadata.
    update public.artist_integrations i
    set last_error_at = now(),
        last_error_category = 'permission_revoked'::public.integration_error_category
    where i.id = new.id
      and i.is_enabled = false;

    -- Never prevent a token-revocation state update if notification delivery
    -- fails; the client must still see the disabled Gmail state.
    begin
      v_event_key := 'gmail_reconnect:' || new.id::text || ':'
        || to_char(new.updated_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS');
      for v_recipient in
        select r.profile_id
        from crm_private.artist_notification_recipients(new.artist_id) r
      loop
        insert into public.notifications (
          recipient_profile_id, artist_id, notification_type, title, body,
          entity_type, entity_id, priority, status, dedupe_key,
          scheduled_at, delivered_at
        ) values (
          v_recipient, new.artist_id, 'system.google_reconnect_required',
          case when crm_private.profile_language(v_recipient) = 'ru'
            then 'Gmail отключён: переподключи Google'
            else 'Gmail disconnected: reconnect Google' end,
          case when crm_private.profile_language(v_recipient) = 'ru'
            then 'Доступ Google к Gmail был отозван. Открой «Интеграции» и нажми «Переподключить Gmail».'
            else 'Google Gmail authorization was revoked. Open Integrations and select Reconnect Gmail.' end,
          'integration', new.id, 'high', 'delivered',
          v_event_key || ':' || v_recipient::text, now(), now()
        )
        on conflict (dedupe_key) do nothing;
      end loop;
    exception when others then
      raise warning 'gmail reconnect notification failed for integration % (SQLSTATE %)', new.id, sqlstate;
    end;

  elsif not old.is_enabled and new.is_enabled then
    -- Reconnect is not recovery. The permission_revoked health stays until
    -- service_commit_gmail_inbox_reconciliation records a complete scan for
    -- this generation. Notification dismissal below is unchanged.
    update public.notifications n
    set status = 'dismissed'
    where n.artist_id = new.artist_id
      and n.entity_type = 'integration'
      and n.entity_id = new.id
      and n.notification_type = 'system.google_reconnect_required'
      and n.status <> 'dismissed';
  end if;

  return new;
end;
$function$;

revoke all on function crm_private.handle_gmail_authorization_transition()
  from public, anon, authenticated, service_role;

drop trigger if exists artist_integrations_gmail_auth_transition on public.artist_integrations;
create trigger artist_integrations_gmail_auth_transition
after update of is_enabled on public.artist_integrations
for each row
when (old.is_enabled is distinct from new.is_enabled)
execute function crm_private.handle_gmail_authorization_transition();

comment on function crm_private.handle_gmail_authorization_transition() is
  'On Gmail invalid_grant create one personal in-app reconnection notice per active artist-facing recipient; after successful verified OAuth dismiss it. No credentials or provider calls.';
