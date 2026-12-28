-- Private arrival guides: personal read-only links for bookings created after a
-- managed cutover. Everything is OFF until an owner fills one private row.
--
-- Contract: specs/private-arrival-guides/spec.md
--   * no row, or no cutover, or cutover still ahead: messages are unchanged;
--   * admitted booking: personal link, or the message is held. Never the shared URL;
--   * earlier booking with a pre-cutover snapshot: shared URL until the finite cutoff;
--   * anything else: held.
-- No provider call, no message, no backfill. No address, path or token is stored here.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

-- ---------------------------------------------------------------------------
-- Private configuration and custody
-- ---------------------------------------------------------------------------
create table crm_private.private_arrival_settings (
  artist_id uuid primary key references public.artists(id) on delete restrict,
  -- Issuing and serving switch. Turning it off holds new-cohort messages and
  -- closes every personal link for good. It never brings the shared URL back.
  enabled boolean not null default false,
  -- Raised by the guard on every switch-off. A link of an earlier epoch stays
  -- dead after the switch is turned on again.
  link_epoch integer not null default 1 check (link_epoch > 0),
  link_base_url text
    check (link_base_url ~ '^https://[a-z0-9.-]+/appointments/arrival/$'
           and char_length(link_base_url) <= 120),
  cutover_at timestamptz,
  legacy_cutoff_at timestamptz,
  grace_minutes integer not null default 120 check (grace_minutes between 0 and 360),
  -- Random storage prefix; says nothing about the artist or the venue.
  guide_ref text not null unique default encode(extensions.gen_random_bytes(16), 'hex')
    check (guide_ref ~ '^[0-9a-f]{32}$'),
  -- Bumped by a venue change. Content must be published again for that version.
  config_version integer not null default 1 check (config_version > 0),
  content_version integer,
  image_count integer not null default 0 check (image_count between 0 and 20),
  updated_at timestamptz not null default now(),
  constraint private_arrival_window_is_finite check (
    cutover_at is null
    or (legacy_cutoff_at is not null and link_base_url is not null
        and legacy_cutoff_at > cutover_at
        and legacy_cutoff_at <= cutover_at + interval '18 months')
  )
);

create table crm_private.private_arrival_admissions (
  session_id uuid primary key references public.sessions(id) on delete cascade,
  artist_id uuid not null references public.artists(id) on delete restrict,
  cutover_at timestamptz not null,
  admitted_at timestamptz not null default now()
);

create table crm_private.private_arrival_capabilities (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  artist_id uuid not null references public.artists(id) on delete restrict,
  client_id uuid not null references public.clients(id) on delete cascade,
  config_version integer not null,
  link_epoch integer not null,
  -- Visits the link was issued for. Losing one of them closes the link.
  member_count integer not null check (member_count between 1 and 12),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint private_arrival_capability_expiry check (expires_at > created_at)
);

-- Exact visits named by the message the link was minted for.
create table crm_private.private_arrival_capability_sessions (
  capability_id uuid not null
    references crm_private.private_arrival_capabilities(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  calendar_version integer not null,
  end_at timestamptz not null,
  primary key (capability_id, session_id)
);
create index private_arrival_capability_sessions_session_idx
  on crm_private.private_arrival_capability_sessions(session_id);

alter table crm_private.private_arrival_settings enable row level security;
alter table crm_private.private_arrival_admissions enable row level security;
alter table crm_private.private_arrival_capabilities enable row level security;
alter table crm_private.private_arrival_capability_sessions enable row level security;
revoke all on crm_private.private_arrival_settings,
  crm_private.private_arrival_admissions,
  crm_private.private_arrival_capabilities,
  crm_private.private_arrival_capability_sessions
  from public, anon, authenticated, service_role;

-- The cutover is one-way. It is set once, slightly ahead, so a booking that is
-- being inserted while it is set cannot fall between the two cohorts.
create function crm_private.guard_private_arrival_settings()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
begin
  if tg_op = 'DELETE' then
    if old.cutover_at is not null then
      raise exception 'private arrival cutover cannot be removed' using errcode = '23514';
    end if;
    return old;
  end if;
  new.updated_at := now();
  new.link_epoch := 1;
  if tg_op = 'UPDATE' then
    new.link_epoch := old.link_epoch
      + case when old.enabled and not new.enabled then 1 else 0 end;
    if new.artist_id is distinct from old.artist_id
       or new.guide_ref is distinct from old.guide_ref
       or new.config_version < old.config_version then
      raise exception 'private arrival identity is immutable' using errcode = '23514';
    end if;
    if old.cutover_at is not null then
      if new.cutover_at is distinct from old.cutover_at then
        raise exception 'private arrival cutover is already set' using errcode = '23514';
      end if;
      return new;
    end if;
  end if;
  if new.cutover_at is not null
     and (not new.enabled
          or new.content_version is distinct from new.config_version
          or new.cutover_at < now() + interval '5 minutes') then
    raise exception 'private arrival cutover needs published content and a future time'
      using errcode = '23514';
  end if;
  return new;
end;
$function$;
create trigger private_arrival_settings_guard
  before insert or update or delete on crm_private.private_arrival_settings
  for each row execute function crm_private.guard_private_arrival_settings();

-- A venue change invalidates every issued link and unpublishes the content.
create function crm_private.bump_private_arrival_config()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
begin
  update crm_private.private_arrival_settings
  set config_version = config_version + 1
  where artist_id = new.artist_id;
  return new;
end;
$function$;
create trigger booking_card_settings_private_arrival_venue
  after update of studio_name, studio_address, studio_map_url
  on crm_private.booking_card_artist_settings
  for each row
  when ((old.studio_name, old.studio_address, old.studio_map_url)
        is distinct from (new.studio_name, new.studio_address, new.studio_map_url))
  execute function crm_private.bump_private_arrival_config();

-- ---------------------------------------------------------------------------
-- Cohort
-- ---------------------------------------------------------------------------
create function crm_private.admit_private_arrival_booking()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
begin
  -- Creation time decides, never the appointment date. An old created_at on a
  -- row inserted after the cutover does not make the booking an earlier one.
  insert into crm_private.private_arrival_admissions(session_id, artist_id, cutover_at)
  select new.id, new.artist_id, p.cutover_at
  from crm_private.private_arrival_settings p
  where p.artist_id = new.artist_id
    and p.cutover_at <= greatest(new.created_at, now())
  on conflict (session_id) do nothing;
  return new;
end;
$function$;
-- Runs before sessions_refresh_booking_card: AFTER triggers fire by name, and a
-- card may be dispatched inside that trigger.
create trigger sessions_admit_private_arrival
  after insert on public.sessions
  for each row execute function crm_private.admit_private_arrival_booking();

-- 'shared'  current behaviour, shared URL
-- 'private' personal link only
-- 'hold'    neither may be sent
create function crm_private.private_arrival_cohort(p_artist_id uuid, p_session_ids uuid[])
returns text
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
declare
  p crm_private.private_arrival_settings%rowtype;
begin
  select * into p from crm_private.private_arrival_settings where artist_id = p_artist_id;
  if not found or p.cutover_at is null or p.cutover_at > now() then
    return 'shared';
  end if;
  if coalesce(cardinality(p_session_ids), 0) = 0 then return 'hold'; end if;
  -- One new booking in a grouped message is enough: it must not carry the shared URL.
  if exists (select 1 from crm_private.private_arrival_admissions a
             where a.session_id = any(p_session_ids)) then
    return 'private';
  end if;
  -- Earlier bookings keep the shared URL only on evidence that predates the
  -- cutover, and only when the visit ends inside the finite window.
  if not exists (
    select 1 from unnest(p_session_ids) x(id)
    left join public.sessions s on s.id = x.id and s.artist_id = p_artist_id
    where s.id is null
      or s.end_at + make_interval(mins => p.grace_minutes) > p.legacy_cutoff_at
      or not (
        exists (select 1 from crm_private.booking_cards b
                where b.session_id = s.id and b.created_at < p.cutover_at)
        or exists (select 1 from crm_private.lifecycle_email_snapshots e
                   where e.session_id = s.id and e.created_at < p.cutover_at)
        or exists (select 1 from crm_private.lifecycle_whatsapp_payloads w
                   where w.session_id = s.id and w.created_at < p.cutover_at)
        or exists (select 1 from crm_private.lifecycle_instagram_payloads i
                   where i.session_id = s.id and i.created_at < p.cutover_at)
      )
  ) then
    return 'shared';
  end if;
  return 'hold';
end;
$function$;

-- Visits a message speaks about: the paid group behind an anchor card, the
-- current block of a tattoo reminder, or the single appointment.
create function crm_private.private_arrival_message_sessions(
  p_session_id uuid, p_booking_card_id uuid, p_purpose text)
returns uuid[]
language sql
stable
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
  select case
    when exists (select 1 from crm_private.booking_card_groups g
                 where g.anchor_card_id = p_booking_card_id) then
      -- A group whose snapshot no longer holds yields no visits at all.
      (select array_agg((m->>'session_id')::uuid order by m->>'session_id')
       from crm_private.booking_card_groups g,
            jsonb_array_elements(g.member_snapshot) m
       where g.anchor_card_id = p_booking_card_id
         and crm_private.booking_group_card_valid(p_booking_card_id))
    when p_booking_card_id is not null then
      (select array[b.session_id] from crm_private.booking_cards b
       join public.sessions s on s.id = b.session_id
        and s.calendar_version = b.calendar_version
       where b.id = p_booking_card_id and b.superseded_at is null)
    when p_purpose in ('session_reminder_72h', 'session_reminder_24h') then
      (select array_agg(b.session_id order by b.session_id)
       from crm_private.session_lifecycle_block(p_session_id) b)
    else array[p_session_id]
  end;
$function$;

-- ---------------------------------------------------------------------------
-- Issuance
-- ---------------------------------------------------------------------------
create function crm_private.issue_private_arrival_link(p_artist_id uuid, p_session_ids uuid[])
returns text
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private', 'extensions'
as $function$
declare
  p crm_private.private_arrival_settings%rowtype;
  v_client_id uuid;
  v_clients integer;
  v_members integer;
  v_confirmed integer;
  v_end timestamptz;
  v_live integer;
  v_raw text;
  v_id uuid;
begin
  -- The visit lock does not change the visit row, so a fixed snapshot would wait for
  -- another issuer and still not see its link in the count below.
  if current_setting('transaction_isolation') <> 'read committed' then
    return null;
  end if;

  select * into p from crm_private.private_arrival_settings
  where artist_id = p_artist_id;
  if not found or not p.enabled or p.link_base_url is null
     or p.content_version is distinct from p.config_version
     or coalesce(cardinality(p_session_ids), 0) not between 1 and 12 then
    return null;
  end if;

  -- Sorted visit locks, held to the end of the transaction. Everything below reads
  -- the same rows: no visit can move, and no other link for it can be counted or
  -- issued, between the check and the binding.
  perform 1 from public.sessions s
  where s.id = any(p_session_ids) order by s.id for no key update;
  select count(*), count(distinct s.client_id), (array_agg(s.client_id))[1],
         count(*) filter (where s.status = 'confirmed' and s.end_at > now()),
         max(s.end_at)
    into v_members, v_clients, v_client_id, v_confirmed, v_end
  from public.sessions s
  join public.clients c on c.id = s.client_id and c.archived_at is null
  join crm_private.artist_state st on st.artist_id = s.artist_id and st.is_active
  where s.id = any(p_session_ids)
    and s.artist_id = p_artist_id
    and s.status in ('confirmed', 'completed')
    and s.appointment_type <> 'video_consultation';
  if v_members <> cardinality(p_session_ids) or v_clients <> 1 or v_confirmed = 0 then
    return null;
  end if;

  -- Bounded: one booking message plus its reminders, with room for reschedules.
  select coalesce(max(x.live), 0) into v_live from (
    select count(*) as live
    from crm_private.private_arrival_capabilities k
    join crm_private.private_arrival_capability_sessions m on m.capability_id = k.id
    where m.session_id = any(p_session_ids)
      and k.config_version = p.config_version and k.link_epoch = p.link_epoch
      and k.revoked_at is null and k.expires_at > now()
    group by m.session_id) x;
  -- At the bound nothing is issued. Links already sent are never closed to make room.
  if v_live >= 12 then return null; end if;

  v_raw := encode(extensions.gen_random_bytes(32), 'hex');
  insert into crm_private.private_arrival_capabilities(
    token_hash, artist_id, client_id, config_version, link_epoch, member_count, expires_at)
  values (encode(extensions.digest(v_raw, 'sha256'), 'hex'), p_artist_id, v_client_id,
          p.config_version, p.link_epoch, v_members, v_end + make_interval(mins => p.grace_minutes))
  returning id into v_id;
  insert into crm_private.private_arrival_capability_sessions(
    capability_id, session_id, calendar_version, end_at)
  select v_id, s.id, s.calendar_version, s.end_at
  from public.sessions s where s.id = any(p_session_ids);
  return p.link_base_url || v_raw;
end;
$function$;

-- The single decision point for every channel. Returns the URL to print, or
-- NULL when the message must not be sent on this route. A map or any other URL
-- that is not the artist's shared arrival guide passes through untouched.
create function crm_private.arrival_link_for_message(
  p_artist_id uuid, p_session_id uuid, p_booking_card_id uuid, p_purpose text, p_url text)
returns text
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
declare
  v_sessions uuid[];
  v_cohort text;
begin
  if p_url is null or not (
    p_url ~ '^https://[a-z0-9.-]+/arrival/[0-9a-f]{32}/?$'
    or p_url = (select s.arrival_guide_url from crm_private.booking_card_artist_settings s
                where s.artist_id = p_artist_id)) then
    return p_url;
  end if;
  v_sessions := crm_private.private_arrival_message_sessions(
    p_session_id, p_booking_card_id, p_purpose);
  v_cohort := crm_private.private_arrival_cohort(p_artist_id, v_sessions);
  if v_cohort = 'shared' then return p_url; end if;
  if v_cohort = 'private' then
    -- Lock first, then derive the visits again: a group, block or card that changed
    -- while waiting must not get a link for its old membership.
    perform 1 from public.sessions s
    where s.id = any(v_sessions) order by s.id for no key update;
    if crm_private.private_arrival_message_sessions(p_session_id, p_booking_card_id, p_purpose)
       is distinct from v_sessions then
      return null;
    end if;
    return crm_private.issue_private_arrival_link(p_artist_id, v_sessions);
  end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Email: booking card, 24h and in-person consultation. 72h carries no arrival URL.
-- ---------------------------------------------------------------------------
create function crm_private.apply_private_arrival_link_to_email()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
declare
  c_shared constant text := 'https://[a-z0-9.-]+/arrival/[0-9a-f]{32}/?';
  v_session_id uuid;
  v_configured text;
  v_found text;
  v_link text;
begin
  if new.created_by_kind is distinct from 'system'
     or (new.booking_card_id is null and new.automation_job_id is null)
     or not exists (select 1 from crm_private.private_arrival_settings p
                    where p.artist_id = new.artist_id and p.cutover_at <= now()) then
    return new;
  end if;
  -- The stored message wins on a retry; ON CONFLICT must not mint again.
  if exists (select 1 from public.email_messages m
             where m.booking_card_id = new.booking_card_id
                or m.automation_job_id = new.automation_job_id) then
    return new;
  end if;
  select s.arrival_guide_url into v_configured
  from crm_private.booking_card_artist_settings s where s.artist_id = new.artist_id;
  v_found := case
    when position(v_configured in concat_ws(' ', new.body, new.html_body)) > 0 then v_configured
    else substring(concat_ws(' ', new.body, new.html_body) from c_shared) end;
  if v_found is null then return new; end if;

  select coalesce(
    (select b.session_id from crm_private.booking_cards b where b.id = new.booking_card_id),
    (select j.session_id from public.automation_jobs j where j.id = new.automation_job_id))
    into v_session_id;
  v_link := crm_private.arrival_link_for_message(
    new.artist_id, v_session_id, new.booking_card_id, new.template_key, v_found);
  if v_link is null then
    raise exception 'private arrival link unavailable' using errcode = '23514';
  end if;
  if v_link <> v_found then
    new.body := regexp_replace(replace(new.body, v_found, v_link), c_shared, v_link, 'g');
    new.html_body := regexp_replace(replace(new.html_body, v_found, v_link), c_shared, v_link, 'g');
  end if;
  return new;
end;
$function$;
-- 'z' keeps it after the HTML decorators.
create trigger email_messages_z_private_arrival_link
  before insert on public.email_messages
  for each row execute function crm_private.apply_private_arrival_link_to_email();

-- ---------------------------------------------------------------------------
-- WhatsApp: approved templates are immutable and carry the shared URL.
-- ---------------------------------------------------------------------------
-- Allow-list, so an unknown future template counts as carrying the shared URL.
create function crm_private.whatsapp_template_has_no_shared_arrival(p_template_name text)
returns boolean
language sql
immutable
set search_path to 'pg_catalog'
as $function$
  select coalesce(p_template_name = any(array[
    'booking_card_consultation_v3', 'booking_card_consultation_v4',
    'booking_card_video_consultation_v2',
    'vishar_lifecycle_reminder_72h_v3', 'vishar_lifecycle_reminder_72h_v4',
    'vishar_lifecycle_reminder_72h_v5',
    'vishar_lifecycle_consultation_v3', 'vishar_lifecycle_consultation_v4',
    'vishar_lifecycle_consultation_v6', 'vishar_lifecycle_consultation_v7',
    'vishar_lifecycle_consultation_video_v1', 'vishar_lifecycle_consultation_video_v2',
    'vishar_lifecycle_aftercare_v2', 'vishar_lifecycle_checkin_v2'
  ]), false);
$function$;

-- A reminder that cannot use the approved template takes the existing Email fallback.
create function crm_private.lifecycle_whatsapp_arrival_blocked(p_job_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
  select coalesce((
    select not crm_private.whatsapp_template_has_no_shared_arrival(t.template_name)
      and crm_private.private_arrival_cohort(j.artist_id,
        crm_private.private_arrival_message_sessions(j.session_id, null, j.message_purpose))
          <> 'shared'
    from public.automation_jobs j
    join public.sessions s on s.id = j.session_id
    join crm_private.lifecycle_whatsapp_template_registry t
      on t.artist_id = j.artist_id and t.purpose = j.message_purpose
    where j.id = p_job_id and s.appointment_type <> 'video_consultation'), false);
$function$;

-- Last line for both WhatsApp routes. For a booking card the dispatcher records
-- delivery_unavailable: there is no approved second channel for a card.
create function crm_private.guard_whatsapp_shared_arrival()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
declare
  v_artist_id uuid;
  v_sessions uuid[];
begin
  if crm_private.whatsapp_template_has_no_shared_arrival(new.template_name) then
    return new;
  end if;
  if tg_table_name = 'booking_card_whatsapp_payloads' then
    select b.artist_id into v_artist_id
    from crm_private.booking_cards b where b.id = new.booking_card_id;
    v_sessions := crm_private.private_arrival_message_sessions(null, new.booking_card_id, null);
  else
    v_artist_id := new.artist_id;
    v_sessions := crm_private.private_arrival_message_sessions(new.session_id, null, new.purpose);
  end if;
  if crm_private.private_arrival_cohort(v_artist_id, v_sessions) <> 'shared' then
    raise exception 'approved WhatsApp template carries the shared arrival link'
      using errcode = '23514';
  end if;
  return new;
end;
$function$;
create trigger booking_card_whatsapp_shared_arrival_guard
  before insert on crm_private.booking_card_whatsapp_payloads
  for each row execute function crm_private.guard_whatsapp_shared_arrival();
create trigger lifecycle_whatsapp_shared_arrival_guard
  before insert on crm_private.lifecycle_whatsapp_payloads
  for each row execute function crm_private.guard_whatsapp_shared_arrival();

-- ---------------------------------------------------------------------------
-- Three one-fragment patches. Each fails closed if the definition moved.
-- ---------------------------------------------------------------------------
do $migration$
declare
  r record;
  v_definition text;
begin
  for r in select * from (values
    -- Instagram card: before the text is built, so the length check and the
    -- compact group copy see the real URL.
    ('crm_private.create_booking_card_instagram(uuid,text,text,text)',
     $old$  v_first_name := split_part(btrim(v_client.full_name), ' ', 1);$old$,
     $new$  if not v_video and v_settings.arrival_guide_url is not null then
    v_settings.arrival_guide_url := crm_private.arrival_link_for_message(
      v_card.artist_id, v_card.session_id, v_card.id, null, v_settings.arrival_guide_url);
    if v_settings.arrival_guide_url is null then return null; end if;
  end if;
$new$),
    -- Instagram reminder: 'unavailable' takes the existing Email fallback.
    ('crm_private.queue_lifecycle_instagram_job(uuid)',
     $old$ IF j.message_purpose='session_reminder_72h' THEN
   v_text:=$old$,
     $new$ IF j.message_purpose IN ('session_reminder_72h','session_reminder_24h','consultation_reminder')
    AND s.appointment_type<>'video_consultation' AND cfg.arrival_guide_url IS NOT NULL THEN
   cfg.arrival_guide_url:=crm_private.arrival_link_for_message(
     j.artist_id,s.id,NULL,j.message_purpose,cfg.arrival_guide_url);
   IF cfg.arrival_guide_url IS NULL THEN RETURN 'unavailable'; END IF;
 END IF;
$new$),
    ('crm_private.execute_client_lifecycle_job(uuid)',
     $old$  -- Resolve at the scheduled execution time, not only on enrolment.$old$,
     $new$  -- An approved WhatsApp template with the shared arrival URL cannot serve a
  -- booking of the new cohort. Same Email fallback; an existing payload still wins.
  if crm_private.lifecycle_selected_channel(
       v_session.client_id,v_job.artist_id)='whatsapp'
     and crm_private.lifecycle_whatsapp_arrival_blocked(v_job.id)
     and not exists (select 1 from crm_private.lifecycle_whatsapp_payloads p
                     where p.automation_job_id=v_job.id) then
    insert into crm_private.lifecycle_email_fallbacks (
      job_id,artist_id,client_id,reason
    ) values (
      v_job.id,v_job.artist_id,v_session.client_id,'whatsapp_unavailable'
    ) on conflict(job_id) do nothing;
  end if;

$new$)
  ) x(fn, old_text, new_text) loop
    v_definition := pg_get_functiondef(r.fn::regprocedure);
    if length(v_definition) - length(replace(v_definition, r.old_text, ''))
       <> length(r.old_text) then
      raise exception 'Expected exactly one fragment in %', r.fn;
    end if;
    execute replace(v_definition, r.old_text, r.new_text || r.old_text);
  end loop;
end;
$migration$;

-- ---------------------------------------------------------------------------
-- Revocation and resolution
-- ---------------------------------------------------------------------------
create function crm_private.revoke_private_arrival_links()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
declare
  v_session_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
begin
  update crm_private.private_arrival_capabilities k
  set revoked_at = now()
  from crm_private.private_arrival_capability_sessions m
  where m.session_id = v_session_id and k.id = m.capability_id and k.revoked_at is null;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;
-- Named to run before sessions_refresh_booking_card, which may already issue the
-- link of the rescheduled card in the same statement.
create trigger sessions_private_arrival_revoke
  after update on public.sessions
  for each row
  when (new.status not in ('confirmed', 'completed')
        or (old.start_at, old.end_at, old.calendar_version, old.artist_id,
            old.client_id, old.appointment_type)
           is distinct from
           (new.start_at, new.end_at, new.calendar_version, new.artist_id,
            new.client_id, new.appointment_type))
  execute function crm_private.revoke_private_arrival_links();
-- BEFORE: the delete cascades to the membership row that names the link.
create trigger sessions_private_arrival_delete
  before delete on public.sessions
  for each row execute function crm_private.revoke_private_arrival_links();

-- Read-only and repeatable: a scanner opening the link changes nothing. Every
-- refusal is the same error. The result names no client, artist or appointment.
create function public.service_resolve_private_arrival_guide(p_token text, p_image integer default null)
returns table(guide_ref text, content_version integer, image_count integer)
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public', 'crm_private', 'extensions'
as $function$
begin
  if not crm_private.is_service_backend() then
    raise exception 'private arrival guide resolution is backend-only' using errcode = '42501';
  end if;
  if p_token is not null and p_token ~ '^[0-9a-f]{64}$' then
    return query
    select p.guide_ref, p.content_version, p.image_count
    from crm_private.private_arrival_capabilities k
    join crm_private.private_arrival_settings p on p.artist_id = k.artist_id
    join crm_private.artist_state st on st.artist_id = k.artist_id and st.is_active
    join public.clients c on c.id = k.client_id and c.archived_at is null
    where k.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
      and k.revoked_at is null
      and k.expires_at > now()
      and p.enabled
      and p.cutover_at <= now()
      and k.config_version = p.config_version
      and k.link_epoch = p.link_epoch
      and p.content_version = p.config_version
      and (p_image is null or p_image between 1 and p.image_count)
      -- At least one visit is still ahead of its own grace, and every visit the link
      -- was issued for is still there and has not moved.
      and exists (
        select 1 from crm_private.private_arrival_capability_sessions m
        join public.sessions s on s.id = m.session_id
        where m.capability_id = k.id and s.status = 'confirmed'
          and s.end_at + make_interval(mins => p.grace_minutes) > now())
      and k.member_count = (
        select count(*) from crm_private.private_arrival_capability_sessions m
        join public.sessions s on s.id = m.session_id
        where m.capability_id = k.id
          and s.status in ('confirmed', 'completed')
          and s.artist_id = k.artist_id and s.client_id = k.client_id
          and s.calendar_version = m.calendar_version
          and s.end_at = m.end_at);
  end if;
  if not found then
    raise exception 'private arrival guide is unavailable' using errcode = '42501';
  end if;
end;
$function$;

-- Aggregates for choosing the cutover and the finite cutoff. No identifiers.
create function crm_private.private_arrival_preflight(p_artist_id uuid)
returns table(legacy_bookings bigint, legacy_cutoff_not_before timestamptz,
              bookings_without_snapshot bigint)
language sql
stable
security definer
set search_path to 'pg_catalog', 'public', 'crm_private'
as $function$
  with upcoming as (
    select s.end_at,
      exists (select 1 from crm_private.booking_cards b where b.session_id = s.id)
      or exists (select 1 from crm_private.lifecycle_email_snapshots e where e.session_id = s.id)
      or exists (select 1 from crm_private.lifecycle_whatsapp_payloads w where w.session_id = s.id)
      or exists (select 1 from crm_private.lifecycle_instagram_payloads i where i.session_id = s.id)
        as has_snapshot
    from public.sessions s
    where s.artist_id = p_artist_id and s.end_at > now()
      and s.status in ('draft', 'proposed', 'confirmed')
      and s.appointment_type <> 'video_consultation'
      and not exists (select 1 from crm_private.private_arrival_admissions a
                      where a.session_id = s.id)
  )
  select count(*) filter (where has_snapshot),
    max(end_at) filter (where has_snapshot) + make_interval(mins => coalesce(
      (select p.grace_minutes from crm_private.private_arrival_settings p
       where p.artist_id = p_artist_id), 120)),
    count(*) filter (where not has_snapshot)
  from upcoming;
$function$;

revoke all on function
  crm_private.guard_private_arrival_settings(),
  crm_private.bump_private_arrival_config(),
  crm_private.admit_private_arrival_booking(),
  crm_private.private_arrival_cohort(uuid, uuid[]),
  crm_private.private_arrival_message_sessions(uuid, uuid, text),
  crm_private.issue_private_arrival_link(uuid, uuid[]),
  crm_private.arrival_link_for_message(uuid, uuid, uuid, text, text),
  crm_private.apply_private_arrival_link_to_email(),
  crm_private.whatsapp_template_has_no_shared_arrival(text),
  crm_private.lifecycle_whatsapp_arrival_blocked(uuid),
  crm_private.guard_whatsapp_shared_arrival(),
  crm_private.revoke_private_arrival_links(),
  crm_private.private_arrival_preflight(uuid),
  public.service_resolve_private_arrival_guide(text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.service_resolve_private_arrival_guide(text, integer) to service_role;
