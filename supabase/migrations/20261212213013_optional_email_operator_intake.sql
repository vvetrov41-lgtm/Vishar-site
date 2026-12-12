-- 20261209220000_optional_email_operator_intake.sql
--
-- #1587:
--   1. Website self-service (public.create_enquiry_intake) always requires a
--      valid email (including Booking Form v2 WhatsApp), while preserving
--      idempotent replay for historically accepted v2 WhatsApp receipts.
--   2. Authenticated operator intake (create_manual_enquiry,
--      create_enquiry_from_communication, and their GPT/MCP wrappers) permits
--      absent email when a valid phone/WhatsApp, Instagram, or verified linked
--      conversation/client contact route is present.
--   3. Operator channels do not require or fabricate privacy consent on
--      enquiries or client_privacy_acknowledgements.

-- ---------------------------------------------------------------------------
-- 1. Table constraints on public.enquiries
-- ---------------------------------------------------------------------------

alter table public.enquiries
  alter column privacy_notice_version drop not null,
  alter column privacy_acknowledged_at drop not null;

alter table public.enquiries
  drop constraint if exists enquiries_privacy_required_for_public;
alter table public.enquiries
  add constraint enquiries_privacy_required_for_public
  check (
    (source = 'crm_manual' and booking_source_id is null)
    or (privacy_notice_version is not null and privacy_acknowledged_at is not null)
  );

alter table public.enquiries
  drop constraint if exists enquiries_submitted_contact_present;
alter table public.enquiries
  add constraint enquiries_submitted_contact_present
  check (
    submitted_email is not null
    or (submitted_preferred_contact = 'WhatsApp' and submitted_phone is not null)
    or (
      source = 'crm_manual'
      and booking_source_id is null
      and (
        submitted_phone is not null
        or submitted_instagram is not null
        or communication_conversation_id is not null
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Public intake: require valid email on all new public submissions
-- ---------------------------------------------------------------------------

do $migration$
declare
  v_signature constant regprocedure :=
    'public.create_enquiry_intake(uuid,jsonb,jsonb,jsonb)'::regprocedure;
  v_definition text;
  v_old_email_check constant text := $old$  if v_email_norm is null then
    if v_email_raw is not null
       or coalesce(p_client ->> 'preferred_contact', '') <> 'WhatsApp'
       or v_phone_norm is null then
      raise exception 'a valid client email is required' using errcode = '22023';
    end if;
  end if;$old$;
  v_new_email_check constant text := $new$  if v_email_norm is null
     or v_email_raw !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception 'a valid client email is required' using errcode = '22023';
  end if;$new$;
begin
  v_definition := pg_get_functiondef(v_signature);
  if strpos(v_definition, v_old_email_check) = 0 then
    if strpos(v_definition, v_new_email_check) > 0 then
      return;
    end if;
    raise exception 'create_enquiry_intake email check changed; manual review required'
      using errcode = '23514';
  end if;
  execute replace(v_definition, v_old_email_check, v_new_email_check);
end;
$migration$;

-- ---------------------------------------------------------------------------
-- 3. Operator manual intake core (never directly callable by clients)
-- ---------------------------------------------------------------------------

create or replace function crm_private.create_manual_enquiry_core(
  p_idempotency_key uuid,
  p_artist_id uuid,
  p_client jsonb,
  p_enquiry jsonb,
  p_privacy_acknowledged boolean default false,
  p_linked_client_id uuid default null,
  p_linked_channel public.communication_channel default null,
  p_linked_contact_id text default null,
  p_linked_username text default null,
  p_conversation_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_existing public.enquiries%rowtype;
  v_linked_client public.clients%rowtype;
  v_workspace_id uuid;
  v_fingerprint text;
  v_full_name text;
  v_email text;
  v_email_norm text;
  v_phone text;
  v_phone_norm text;
  v_effective_phone text;
  v_effective_phone_norm text;
  v_instagram text;
  v_legacy_instagram_url boolean := false;
  v_effective_instagram text;
  v_has_instagram boolean := false;
  v_has_linked_contact boolean := false;
  v_preferred_contact text;
  v_travelling_from text;
  v_project_type text;
  v_placement text;
  v_approximate_size text;
  v_cover_up text;
  v_preferred_timing text;
  v_idea text;
  v_client_id uuid;
  v_email_client uuid;
  v_phone_client uuid;
  v_enquiry_id uuid;
  v_reference text;
  v_match_method text := 'created';
  v_conflict boolean := false;
  v_client_created boolean := false;
  v_actor_kind text;
  v_privacy_ack boolean := coalesce(p_privacy_acknowledged, false);
  v_privacy_version constant text := '2026-07-29';
begin
  perform crm_private.require_role('owner', 'booking_manager');
  perform crm_private.require_active_artist(p_artist_id);
  perform crm_private.require_artist_access(p_artist_id, 'manage');
  v_actor_kind := case when public.is_owner() then 'owner' else 'staff' end;

  select a.workspace_id into v_workspace_id
  from public.artists a
  where a.id = p_artist_id and a.is_active;
  if v_workspace_id is null then
    raise exception 'artist workspace is unavailable' using errcode = '23503';
  end if;

  if p_idempotency_key is null then
    raise exception 'idempotency key is required' using errcode = '22023';
  end if;
  if p_client is null or jsonb_typeof(p_client) <> 'object' then
    raise exception 'client payload must be an object' using errcode = '22023';
  end if;
  if p_enquiry is null or jsonb_typeof(p_enquiry) <> 'object' then
    raise exception 'enquiry payload must be an object' using errcode = '22023';
  end if;

  v_full_name := left(btrim(coalesce(p_client ->> 'full_name', '')), 160);
  v_email := left(nullif(btrim(coalesce(p_client ->> 'email', '')), ''), 320);
  v_phone := left(nullif(btrim(coalesce(p_client ->> 'phone', '')), ''), 80);
  v_instagram := left(nullif(btrim(coalesce(p_client ->> 'instagram', '')), ''), 80);
  v_preferred_contact := nullif(btrim(coalesce(p_client ->> 'preferred_contact', '')), '');
  v_travelling_from := left(nullif(btrim(coalesce(p_client ->> 'travelling_from', '')), ''), 160);

  v_project_type := left(nullif(btrim(coalesce(p_enquiry ->> 'project_type', '')), ''), 100);
  v_placement := left(nullif(btrim(coalesce(p_enquiry ->> 'placement', '')), ''), 160);
  v_approximate_size := left(nullif(btrim(coalesce(p_enquiry ->> 'approximate_size', '')), ''), 120);
  v_cover_up := left(nullif(btrim(coalesce(p_enquiry ->> 'cover_up', '')), ''), 40);
  v_preferred_timing := left(nullif(btrim(coalesce(p_enquiry ->> 'preferred_timing', '')), ''), 160);
  v_idea := left(nullif(btrim(coalesce(p_enquiry ->> 'idea', '')), ''), 4000);

  if v_full_name = '' then
    raise exception 'client full_name is required' using errcode = '22023';
  end if;

  if v_email is not null then
    v_email_norm := public.normalize_email(v_email);
    if v_email_norm is null
       or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
      raise exception 'a valid client email is required' using errcode = '22023';
    end if;
  end if;

  v_phone_norm := crm_private.client_phone_e164(v_phone, v_travelling_from);
  if v_instagram is not null and v_instagram !~ '^@?[A-Za-z0-9._]{1,30}$' then
    v_legacy_instagram_url := v_email is not null and v_privacy_ack
      and p_conversation_id is null and p_linked_client_id is null and p_linked_channel is null
      and v_instagram ~ '^https://(www[.])?instagram[.]com/[A-Za-z0-9._]{1,30}/?$';
    if not v_legacy_instagram_url then
      raise exception 'a valid instagram handle is required' using errcode = '22023';
    end if;
  end if;
  if v_preferred_contact is not null
     and v_preferred_contact not in ('Email', 'WhatsApp', 'Instagram') then
    raise exception 'preferred contact is not permitted' using errcode = '22023';
  end if;

  -- Preserve exact historical fingerprint when email and privacy_acknowledged=true
  -- are supplied; for absent email or privacy_acknowledged=false, fingerprint only
  -- immutable request fields (never mutable client contact fields).
  v_fingerprint := encode(
    extensions.digest(
      convert_to(
        jsonb_build_object(
          'artist_id', p_artist_id,
          'client', jsonb_build_object(
            'full_name', v_full_name,
            'email', v_email,
            'phone', v_phone,
            'instagram', v_instagram,
            'preferred_contact', v_preferred_contact,
            'travelling_from', v_travelling_from
          ),
          'enquiry', jsonb_build_object(
            'project_type', v_project_type,
            'placement', v_placement,
            'approximate_size', v_approximate_size,
            'cover_up', v_cover_up,
            'preferred_timing', v_preferred_timing,
            'idea', v_idea
          ),
          'privacy_notice_version', case when v_privacy_ack then v_privacy_version else null end,
          'privacy_acknowledged', v_privacy_ack
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));

  select e.* into v_existing
  from public.enquiries e
  where e.idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_existing.intake_fingerprint <> v_fingerprint
       or v_existing.artist_id <> p_artist_id
       or v_existing.source is distinct from 'crm_manual'
       or v_existing.booking_source_id is not null
       or v_existing.created_from_communication is distinct from (p_conversation_id is not null)
       or v_existing.communication_conversation_id is distinct from p_conversation_id
       or (p_conversation_id is not null and p_linked_client_id is distinct from v_existing.client_id) then
      raise exception 'idempotency key was reused with a different manual intake payload'
        using errcode = '22023';
    end if;

    if not exists (
      select 1
      from public.clients c
      where c.id = v_existing.client_id
        and c.workspace_id = v_workspace_id
        and c.archived_at is null
    ) then
      raise exception 'linked client is unavailable in this workspace'
        using errcode = '23503';
    end if;

    if v_legacy_instagram_url and (
      v_existing.intake_fingerprint is null
      or v_existing.intake_fingerprint is distinct from v_fingerprint
      or v_existing.submitted_instagram is distinct from v_instagram
      or auth.uid() is null
      or not coalesce((
        select count(*) = 1 and bool_and(a.actor_profile_id is not distinct from auth.uid())
        from public.activity_log a
        where a.event_type = 'enquiry.manual_created'
          and a.artist_id = p_artist_id and a.enquiry_id = v_existing.id
          and a.client_id = v_existing.client_id
      ), false)
    ) then
      raise exception 'a valid instagram handle is required' using errcode = '22023';
    end if;

    return jsonb_build_object(
      'enquiry_id', v_existing.id,
      'client_id', v_existing.client_id,
      'reference_number', v_existing.reference_number,
      'intake_state', v_existing.intake_state,
      'replayed', true,
      'client_conflict', v_existing.client_identifier_conflict,
      'client_match_method', 'replay'
    );
  end if;

  if v_legacy_instagram_url then
    raise exception 'a valid instagram handle is required' using errcode = '22023';
  end if;

  if p_linked_client_id is not null then
    select c.* into v_linked_client
    from public.clients c
    where c.id = p_linked_client_id
      and c.workspace_id = v_workspace_id
      and c.archived_at is null
    for update;
    if not found then
      raise exception 'linked client is unavailable in this workspace' using errcode = '23503';
    end if;
    v_has_linked_contact := (
      v_linked_client.email_normalized is not null
      or v_linked_client.phone_normalized is not null
      or nullif(btrim(coalesce(v_linked_client.phone, '')), '') is not null
      or nullif(btrim(coalesce(v_linked_client.instagram, '')), '') is not null
      or p_linked_channel in ('whatsapp', 'instagram')
    );
  end if;

  v_effective_instagram := v_instagram;
  if v_effective_instagram is null
     and p_linked_channel = 'instagram'
     and nullif(btrim(coalesce(p_linked_username, '')), '') is not null then
    v_effective_instagram := left('@' || btrim(p_linked_username), 80);
  end if;
  v_has_instagram := v_effective_instagram is not null
    and v_effective_instagram ~ '^@?[A-Za-z0-9._]{1,30}$';

  v_effective_phone := v_phone;
  v_effective_phone_norm := v_phone_norm;
  if v_effective_phone is null
     and p_linked_channel = 'whatsapp'
     and p_linked_contact_id ~ '^[1-9][0-9]{6,14}$' then
    v_effective_phone := '+' || p_linked_contact_id;
    v_effective_phone_norm := '+' || p_linked_contact_id;
  end if;

  if v_email_norm is null
     and v_effective_phone_norm is null
     and not v_has_instagram
     and not v_has_linked_contact then
    raise exception 'at least one contact route (email, phone, or instagram) is required'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(identifier, 0))
  from unnest(array[
    case when v_email_norm is not null
      then 'workspace:' || v_workspace_id::text || ':email:' || v_email_norm end,
    case when v_effective_phone_norm is not null
      then 'workspace:' || v_workspace_id::text || ':phone:' || v_effective_phone_norm end
  ]) as identifiers(identifier)
  where identifier is not null
  order by identifier;

  if v_email_norm is not null then
    select c.id into v_email_client
    from public.clients c
    where c.workspace_id = v_workspace_id
      and c.email_normalized = v_email_norm
      and c.archived_at is null
    order by c.created_at, c.id
    limit 1
    for update;
  end if;

  if v_effective_phone_norm is not null then
    select c.id into v_phone_client
    from public.clients c
    where c.workspace_id = v_workspace_id
      and c.phone_normalized = v_effective_phone_norm
      and c.archived_at is null
    order by c.created_at, c.id
    limit 1
    for update;
  end if;

  if p_linked_client_id is not null then
    if (v_email_client is not null and v_email_client <> p_linked_client_id)
       or (v_phone_client is not null and v_phone_client <> p_linked_client_id)
       or (v_email_norm is not null and v_linked_client.email_normalized is not null and v_linked_client.email_normalized <> v_email_norm)
       or (v_effective_phone_norm is not null and v_linked_client.phone_normalized is not null and v_linked_client.phone_normalized <> v_effective_phone_norm) then
      raise exception 'the enquiry details match a different client than this conversation'
        using errcode = '23514';
    end if;
    v_client_id := p_linked_client_id;
    v_match_method := 'linked_conversation';
  elsif v_email_client is not null
     and v_phone_client is not null
     and v_email_client <> v_phone_client then
    raise exception 'the enquiry email and phone match different clients'
      using errcode = '23514';
  elsif v_email_client is not null then
    v_client_id := v_email_client;
    v_match_method := 'email';
  elsif v_phone_client is not null then
    v_client_id := v_phone_client;
    v_match_method := 'phone';
  end if;

  if v_client_id is null then
    insert into public.clients (
      workspace_id, full_name, email, phone, instagram, preferred_contact, travelling_from
    ) values (
      v_workspace_id, v_full_name, v_email, v_effective_phone, v_effective_instagram, v_preferred_contact, v_travelling_from
    ) returning id into v_client_id;
    v_client_created := true;
  elsif not v_conflict then
    update public.clients c
    set email = coalesce(c.email, v_email),
        phone = coalesce(c.phone, v_effective_phone),
        instagram = coalesce(c.instagram, v_effective_instagram),
        preferred_contact = coalesce(c.preferred_contact, v_preferred_contact),
        travelling_from = coalesce(c.travelling_from, v_travelling_from)
    where c.id = v_client_id;
  end if;

  insert into public.enquiries (
    client_id, reference_number, idempotency_key, intake_fingerprint,
    status, intake_state, client_identifier_conflict,
    submitted_full_name, submitted_email, submitted_phone,
    submitted_instagram, submitted_preferred_contact, submitted_travelling_from,
    project_type, placement, approximate_size, cover_up, preferred_timing, idea,
    source, privacy_notice_version, privacy_acknowledged_at,
    artist_id, booking_source_id,
    communication_conversation_id, communication_channel, created_from_communication
  ) values (
    v_client_id, 'PENDING', p_idempotency_key, v_fingerprint,
    'new', 'complete', v_conflict,
    v_full_name, v_email, v_effective_phone, v_effective_instagram, v_preferred_contact, v_travelling_from,
    v_project_type, v_placement, v_approximate_size, v_cover_up, v_preferred_timing, v_idea,
    'crm_manual',
    case when v_privacy_ack then v_privacy_version else null end,
    case when v_privacy_ack then now() else null end,
    p_artist_id, null,
    p_conversation_id, p_linked_channel, (p_conversation_id is not null)
  ) returning id, reference_number into v_enquiry_id, v_reference;

  if v_client_created then
    perform crm_private.log_artist_activity(
      p_artist_id, 'client.created', v_actor_kind, auth.uid(),
      v_client_id, v_enquiry_id, null, null, null,
      jsonb_build_object('match_method', v_match_method, 'source', 'crm_manual')
    );
  end if;

  if v_conflict then
    perform crm_private.log_artist_activity(
      p_artist_id, 'client.identifier_conflict', v_actor_kind, auth.uid(),
      v_client_id, v_enquiry_id, null, null, null,
      jsonb_build_object(
        'attached_to', 'email_match',
        'other_client_id', v_phone_client,
        'requires_review', true,
        'source', 'crm_manual'
      )
    );
  end if;

  perform crm_private.log_artist_activity(
    p_artist_id, 'enquiry.manual_created', v_actor_kind, auth.uid(),
    v_client_id, v_enquiry_id, null, null, null,
    jsonb_build_object(
      'reference_number', v_reference,
      'client_match_method', v_match_method,
      'privacy_notice_version', case when v_privacy_ack then v_privacy_version else null end,
      'privacy_acknowledgement_recorded_by_staff', v_privacy_ack
    )
  );

  return jsonb_build_object(
    'enquiry_id', v_enquiry_id,
    'client_id', v_client_id,
    'reference_number', v_reference,
    'intake_state', 'complete',
    'replayed', false,
    'client_conflict', v_conflict,
    'client_match_method', v_match_method
  );
end;
$$;

revoke all on function crm_private.create_manual_enquiry_core(
  uuid, uuid, jsonb, jsonb, boolean, uuid, public.communication_channel, text, text, uuid
) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Public operator RPCs and GPT wrappers
-- ---------------------------------------------------------------------------

create or replace function public.create_manual_enquiry(
  p_idempotency_key uuid,
  p_artist_id uuid,
  p_client jsonb,
  p_enquiry jsonb,
  p_privacy_acknowledged boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  return crm_private.create_manual_enquiry_core(
    p_idempotency_key,
    p_artist_id,
    p_client,
    p_enquiry,
    coalesce(p_privacy_acknowledged, false)
  );
end;
$$;

revoke all on function public.create_manual_enquiry(uuid, uuid, jsonb, jsonb, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.create_manual_enquiry(uuid, uuid, jsonb, jsonb, boolean)
  to authenticated;

create or replace function public.create_enquiry_from_communication(
  p_conversation_id uuid,
  p_idempotency_key uuid,
  p_client jsonb,
  p_enquiry jsonb,
  p_privacy_acknowledged boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_conversation public.communication_conversations%rowtype;
  v_result jsonb;
  v_enquiry_id uuid;
  v_client_id uuid;
begin
  if p_conversation_id is null then
    raise exception 'a conversation id is required' using errcode = '22023';
  end if;

  select c.* into v_conversation
  from public.communication_conversations c
  where c.id = p_conversation_id
  for update;
  if not found then
    raise exception 'conversation was not found' using errcode = '23503';
  end if;

  perform crm_private.require_active_artist(v_conversation.artist_id);
  perform crm_private.require_artist_access(v_conversation.artist_id, 'manage');

  v_result := crm_private.create_manual_enquiry_core(
    p_idempotency_key,
    v_conversation.artist_id,
    p_client,
    p_enquiry,
    coalesce(p_privacy_acknowledged, false),
    v_conversation.client_id,
    v_conversation.channel,
    v_conversation.external_contact_id,
    v_conversation.external_username,
    v_conversation.id
  );

  v_enquiry_id := (v_result ->> 'enquiry_id')::uuid;
  v_client_id := (v_result ->> 'client_id')::uuid;

  if v_conversation.client_id is not null and v_conversation.client_id <> v_client_id then
    raise exception 'the enquiry details match a different client than this conversation'
      using errcode = '23514';
  end if;

  if coalesce((v_result ->> 'replayed')::boolean, false) then
    return v_result
      || jsonb_build_object(
        'conversation_id', v_conversation.id,
        'channel', v_conversation.channel,
        'created_from_communication', true
      );
  end if;

  if coalesce((v_result ->> 'client_conflict')::boolean, false) then
    raise exception 'conflicting client contact identifiers; resolve the client link before creating an enquiry'
      using errcode = '23514';
  end if;

  update public.communication_conversations c
  set client_id = v_client_id,
      link_state = 'linked'::public.communication_link_state,
      enquiry_id = coalesce(c.enquiry_id, v_enquiry_id),
      auto_linked_at = null,
      updated_at = now()
  where c.id = v_conversation.id;

  perform crm_private.log_artist_activity(
    v_conversation.artist_id,
    'communication.enquiry_created',
    case when public.is_owner() then 'owner' else 'staff' end,
    auth.uid(),
    v_client_id,
    v_enquiry_id,
    null, null, null,
    jsonb_build_object(
      'channel', v_conversation.channel,
      'conversation', v_conversation.id
    )
  );

  return v_result
    || jsonb_build_object(
      'conversation_id', v_conversation.id,
      'channel', v_conversation.channel,
      'created_from_communication', true
    );
end;
$$;

revoke all on function public.create_enquiry_from_communication(uuid, uuid, jsonb, jsonb, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.create_enquiry_from_communication(uuid, uuid, jsonb, jsonb, boolean)
  to authenticated;

create or replace function public.gpt_create_manual_enquiry(
  p_idempotency_key uuid,
  p_client jsonb,
  p_enquiry jsonb,
  p_privacy_acknowledged boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_ctx record;
begin
  select * into v_ctx from crm_private.require_gpt_operational_context('crm');
  return public.create_manual_enquiry(
    p_idempotency_key,
    v_ctx.artist_id,
    p_client,
    p_enquiry,
    coalesce(p_privacy_acknowledged, false)
  );
end;
$$;

revoke all on function public.gpt_create_manual_enquiry(uuid, jsonb, jsonb, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.gpt_create_manual_enquiry(uuid, jsonb, jsonb, boolean)
  to authenticated;

create or replace function public.gpt_create_enquiry_from_communication(
  p_conversation_id uuid,
  p_idempotency_key uuid,
  p_client jsonb,
  p_enquiry jsonb,
  p_privacy_acknowledged boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_conversation public.communication_conversations%rowtype;
  v_crm_artist_id uuid;
begin
  v_conversation := crm_private.gpt_communication_conversation(p_conversation_id);
  select c.artist_id into v_crm_artist_id
  from crm_private.require_gpt_operational_context('crm') c;
  if v_crm_artist_id is distinct from v_conversation.artist_id then
    raise exception 'this conversation is outside the active GPT artist scope'
      using errcode = '42501';
  end if;
  return public.create_enquiry_from_communication(
    v_conversation.id,
    p_idempotency_key,
    p_client,
    p_enquiry,
    coalesce(p_privacy_acknowledged, false)
  );
end;
$$;

revoke all on function public.gpt_create_enquiry_from_communication(uuid, uuid, jsonb, jsonb, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.gpt_create_enquiry_from_communication(uuid, uuid, jsonb, jsonb, boolean)
  to authenticated;
