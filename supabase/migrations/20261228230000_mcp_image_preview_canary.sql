-- Source candidate for the two-image preview canary. Applying it admits nobody:
-- the gate starts CLOSED and no permit exists. No Storage object is read or
-- written, and the global preview switch is unrelated.
--
-- Contract: specs/mcp-photo-preview-canary/plan.md
--   * one gate row; admit, consume, verify and stop lock it first;
--   * two slots ever, at most one active, STOPPED is permanent;
--   * permits and events are append-only.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.mcp_image_preview_canary_gate (
  singleton   boolean primary key default true check (singleton),
  state       text not null default 'CLOSED'
              check (state in ('CLOSED','READY','CLAIMED','STOPPED')),
  active_slot smallint check (active_slot in (1,2)),
  check ((state = 'CLOSED' and active_slot is null)
      or (state in ('READY','CLAIMED') and active_slot is not null)
      or state = 'STOPPED')
);

create table crm_private.mcp_image_preview_canary_permit (
  slot              smallint primary key check (slot in (1,2)),
  actor_profile_id  uuid not null references public.profiles(id) on delete restrict,
  oauth_client_id   text not null,
  source            text not null check (source in ('enquiry','project','message')),
  parent_id         uuid not null,
  image_id          uuid not null,
  object_id         uuid not null unique,
  object_updated_at timestamptz not null,
  object_version    text not null check (object_version <> ''),
  byte_size         bigint not null check (byte_size > 1048576 and byte_size <= 4194304),
  mime_type         text not null check (mime_type in ('image/jpeg','image/png')),
  admitted_at       timestamptz not null default clock_timestamp(),
  expires_at        timestamptz not null,
  check (expires_at > admitted_at and expires_at <= admitted_at + interval '30 minutes')
);

create table crm_private.mcp_image_preview_canary_event (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('admitted','claimed','verified','stopped')),
  slot         smallint references crm_private.mcp_image_preview_canary_permit(slot),
  -- Public review or comment reference of an owner decision. Never a CRM ID.
  decision_ref text unique check (decision_ref ~ '^[A-Za-z0-9._#/-]{8,80}$'),
  at           timestamptz not null default clock_timestamp(),
  unique (slot, kind),
  check ((kind in ('admitted','verified')) = (decision_ref is not null)),
  check ((kind = 'stopped') = (slot is null))
);

alter table crm_private.mcp_image_preview_canary_gate enable row level security;
alter table crm_private.mcp_image_preview_canary_permit enable row level security;
alter table crm_private.mcp_image_preview_canary_event enable row level security;
revoke all on table crm_private.mcp_image_preview_canary_gate,
  crm_private.mcp_image_preview_canary_permit,
  crm_private.mcp_image_preview_canary_event
  from public, anon, authenticated, service_role;

insert into crm_private.mcp_image_preview_canary_gate default values;

create function crm_private.guard_image_preview_canary()
returns trigger
language plpgsql
set search_path = pg_catalog, crm_private
as $$
begin
  if tg_table_name = 'mcp_image_preview_canary_gate' and tg_op = 'UPDATE' then
    if old.state <> 'STOPPED' and (
         new.state = 'STOPPED' and new.active_slot is not distinct from old.active_slot
      or old.state = 'CLOSED' and new.state = 'READY' and new.active_slot = 1
      or old.state = 'READY' and new.state = 'CLAIMED' and new.active_slot = old.active_slot
      or old.state = 'CLAIMED' and new.state = 'READY'
         and old.active_slot = 1 and new.active_slot = 2
    ) then
      return new;
    end if;
  end if;
  raise exception 'preview canary history cannot be changed' using errcode = '55000';
end;
$$;
revoke all on function crm_private.guard_image_preview_canary()
  from public, anon, authenticated, service_role;

create trigger guard_row before update or delete on crm_private.mcp_image_preview_canary_gate
  for each row execute function crm_private.guard_image_preview_canary();
create trigger guard_truncate before truncate on crm_private.mcp_image_preview_canary_gate
  for each statement execute function crm_private.guard_image_preview_canary();
create trigger guard_row before update or delete on crm_private.mcp_image_preview_canary_permit
  for each row execute function crm_private.guard_image_preview_canary();
create trigger guard_truncate before truncate on crm_private.mcp_image_preview_canary_permit
  for each statement execute function crm_private.guard_image_preview_canary();
create trigger guard_row before update or delete on crm_private.mcp_image_preview_canary_event
  for each row execute function crm_private.guard_image_preview_canary();
create trigger guard_truncate before truncate on crm_private.mcp_image_preview_canary_event
  for each statement execute function crm_private.guard_image_preview_canary();

-- Actor path: the caller's own JWT. The resolver re-runs today's GPT client,
-- Artist scope, parent and Storage checks; the permit then has to name the same
-- object. false means nothing was changed.
create function public.gpt_consume_image_preview_permit(
  p_source text, p_parent_id uuid, p_image_id uuid, p_object_id uuid,
  p_object_updated_at timestamptz, p_object_version text,
  p_byte_size bigint, p_mime_type text
) returns boolean
language plpgsql volatile security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_gate crm_private.mcp_image_preview_canary_gate%rowtype;
  v_permit crm_private.mcp_image_preview_canary_permit%rowtype;
  v_now jsonb;
begin
  select * into v_gate from crm_private.mcp_image_preview_canary_gate for update;
  if not found or v_gate.state <> 'READY' then return false; end if;
  select * into v_permit from crm_private.mcp_image_preview_canary_permit
   where slot = v_gate.active_slot for update;
  if not found
     or v_permit.actor_profile_id is distinct from auth.uid()
     or v_permit.oauth_client_id is distinct from (auth.jwt() ->> 'client_id')
     or v_permit.source is distinct from p_source
     or v_permit.parent_id is distinct from p_parent_id
     or v_permit.image_id is distinct from p_image_id
     or v_permit.object_id is distinct from p_object_id
     or v_permit.object_updated_at is distinct from p_object_updated_at
     or v_permit.object_version is distinct from p_object_version
     or v_permit.byte_size is distinct from p_byte_size
     or v_permit.mime_type is distinct from p_mime_type
     or not exists (select 1 from public.profiles p
                     where p.id = auth.uid() and p.role = 'owner' and p.is_active) then
    return false;
  end if;
  begin
    v_now := public.gpt_resolve_private_image(p_source, p_parent_id, p_image_id);
  exception when insufficient_privilege then
    return false;
  end;
  if (v_now ->> 'object_id')::uuid is distinct from v_permit.object_id
     or (v_now ->> 'updated_at')::timestamptz is distinct from v_permit.object_updated_at
     or v_now ->> 'version' is distinct from v_permit.object_version
     or (v_now ->> 'byte_size')::bigint is distinct from v_permit.byte_size
     or v_now ->> 'mime_type' is distinct from v_permit.mime_type
     or v_permit.expires_at <= clock_timestamp() then
    return false;
  end if;
  update crm_private.mcp_image_preview_canary_gate set state = 'CLAIMED';
  insert into crm_private.mcp_image_preview_canary_event(kind, slot)
  values ('claimed', v_permit.slot);
  return true;
end;
$$;
revoke all on function public.gpt_consume_image_preview_permit(text,uuid,uuid,uuid,timestamptz,text,bigint,text)
  from public, anon, authenticated, service_role;
grant execute on function public.gpt_consume_image_preview_permit(text,uuid,uuid,uuid,timestamptz,text,bigint,text)
  to authenticated;

-- Protected operator path. The object facts are read here from the CRM record
-- and its Storage row; the operator cannot supply them.
create function public.service_admit_image_preview_canary(
  p_slot integer, p_actor_profile_id uuid, p_oauth_client_id text, p_source text,
  p_parent_id uuid, p_image_id uuid, p_expires_at timestamptz, p_decision_ref text
) returns void
language plpgsql volatile security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_gate crm_private.mcp_image_preview_canary_gate%rowtype;
  v_bucket text := 'crm-files';
  v_path text;
  v_object record;
begin
  select * into v_gate from crm_private.mcp_image_preview_canary_gate for update;
  if not found or p_slot is null or p_decision_ref is null
     or not (p_slot = 1 and v_gate.state = 'CLOSED'
          or p_slot = 2 and v_gate.state = 'CLAIMED' and v_gate.active_slot = 1
             and exists (select 1 from crm_private.mcp_image_preview_canary_event
                          where slot = 1 and kind = 'verified')) then
    raise exception 'preview canary admission refused' using errcode = '55000';
  end if;
  if not exists (select 1 from public.profiles p
                  where p.id = p_actor_profile_id and p.role = 'owner' and p.is_active)
     or not exists (select 1 from crm_private.gpt_action_clients c
                     where c.oauth_client_id = p_oauth_client_id and c.is_active) then
    raise exception 'preview canary actor or client is not admissible' using errcode = '42501';
  end if;
  if p_source = 'enquiry' then
    select f.storage_path into v_path from public.enquiry_files f
     where f.id = p_image_id and f.enquiry_id = p_parent_id and f.upload_state = 'ready';
  elsif p_source = 'project' then
    select f.storage_path into v_path from public.project_files f
     where f.id = p_image_id and f.project_id = p_parent_id and f.upload_state = 'ready';
  elsif p_source = 'message' then
    v_bucket := 'communication-media';
    select m.media_path into v_path from public.communication_messages m
     where m.id = p_image_id and m.conversation_id = p_parent_id
       and m.media_state = 'stored' and m.message_type = 'image';
  end if;
  select o.id, o.updated_at, to_jsonb(o) ->> 'version' as version,
         o.metadata ->> 'size' as size, o.metadata ->> 'mimetype' as mime
    into v_object
    from storage.objects o where o.bucket_id = v_bucket and o.name = v_path;
  if v_object.id is null or v_object.updated_at is null
     or coalesce(v_object.version, '') = ''
     or v_object.size is null or v_object.size !~ '^[0-9]{1,8}$' or v_object.mime is null then
    raise exception 'preview canary object identity is unavailable' using errcode = '42501';
  end if;
  -- The table checks refuse size, type, slot reuse, object reuse and expiry.
  insert into crm_private.mcp_image_preview_canary_permit(
    slot, actor_profile_id, oauth_client_id, source, parent_id, image_id,
    object_id, object_updated_at, object_version, byte_size, mime_type, expires_at)
  values (p_slot, p_actor_profile_id, p_oauth_client_id, p_source, p_parent_id, p_image_id,
    v_object.id, v_object.updated_at, v_object.version, v_object.size::bigint, v_object.mime,
    p_expires_at);
  insert into crm_private.mcp_image_preview_canary_event(kind, slot, decision_ref)
  values ('admitted', p_slot, p_decision_ref);
  update crm_private.mcp_image_preview_canary_gate set state = 'READY', active_slot = p_slot;
end;
$$;

-- Records that the operator saw the claimed call finish inside its budget. The
-- database cannot observe the Worker; this is the audited statement that it did.
create function public.service_verify_image_preview_canary(p_slot integer, p_decision_ref text)
returns void
language plpgsql volatile security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_gate crm_private.mcp_image_preview_canary_gate%rowtype;
begin
  select * into v_gate from crm_private.mcp_image_preview_canary_gate for update;
  if not found or v_gate.state <> 'CLAIMED' or v_gate.active_slot is distinct from p_slot
     or p_decision_ref is null then
    raise exception 'preview canary verification refused' using errcode = '55000';
  end if;
  insert into crm_private.mcp_image_preview_canary_event(kind, slot, decision_ref)
  values ('verified', p_slot, p_decision_ref);
end;
$$;

create function public.service_stop_image_preview_canary()
returns text
language plpgsql volatile security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_state text;
begin
  select state into v_state from crm_private.mcp_image_preview_canary_gate for update;
  if v_state is null then
    raise exception 'preview canary gate is missing' using errcode = '55000';
  end if;
  if v_state <> 'STOPPED' then
    update crm_private.mcp_image_preview_canary_gate set state = 'STOPPED';
    insert into crm_private.mcp_image_preview_canary_event(kind) values ('stopped');
  end if;
  return 'STOPPED';
end;
$$;

-- Readback for reconciliation: state and history, no actor or object IDs.
create function public.service_read_image_preview_canary()
returns jsonb
language sql stable security definer
set search_path = pg_catalog, public, crm_private
as $$
  select jsonb_build_object(
    'state', g.state, 'active_slot', g.active_slot,
    'events', coalesce((select jsonb_agg(jsonb_build_object(
        'kind', e.kind, 'slot', e.slot, 'decision_ref', e.decision_ref, 'at', e.at) order by e.id)
      from crm_private.mcp_image_preview_canary_event e), '[]'::jsonb))
  from crm_private.mcp_image_preview_canary_gate g;
$$;

revoke all on function public.service_admit_image_preview_canary(integer,uuid,text,text,uuid,uuid,timestamptz,text),
  public.service_verify_image_preview_canary(integer,text),
  public.service_stop_image_preview_canary(),
  public.service_read_image_preview_canary()
  from public, anon, authenticated, service_role;
grant execute on function public.service_admit_image_preview_canary(integer,uuid,text,text,uuid,uuid,timestamptz,text),
  public.service_verify_image_preview_canary(integer,text),
  public.service_stop_image_preview_canary(),
  public.service_read_image_preview_canary()
  to service_role;
