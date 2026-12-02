-- Resend transport for Vladimir's ordinary CRM correspondence.
--
-- * The route row below is the authoritative switch: off (Gmail as before),
--   test (only allow-listed owner recipients use Resend) or live (every
--   approved email of Vladimir's route uses Resend). It ships as 'off'.
-- * A Resend job is reserved under the existing outbox lease before any
--   provider call. Legacy claim/ack paths refuse reserved jobs, so a stale
--   Gmail worker can never send or acknowledge them, and an error never
--   falls back to Gmail.
-- * Provider receipts (Resend UUID) are kept apart from Gmail identifiers.
--   A blind copy in the authorized Gmail mailbox, identified by our own
--   X-Vishar-Email-ID header, supplies the real Gmail message/thread IDs and
--   the RFC Message-ID for history, thread linkage and reply matching.
-- * Kristina's route and the cover-up guide sender are untouched.

create table crm_private.resend_correspondence_routes (
  artist_id uuid primary key check (artist_id = 'a1111111-1111-4111-8111-111111111111'::uuid),
  integration_key text not null check (integration_key = 'google_gmail_vladimir'),
  -- Pinned here (a constraint, not a function body) so RPCs compare against
  -- the route row instead of embedding the owner mailbox.
  mailbox_email text not null check (mailbox_email = 'vvetrov41@gmail.com'),
  mode text not null check (mode in ('off','test','live')),
  -- Lower-case SHA-256 hex of each allow-listed test address, so personal
  -- test mailboxes never appear in the repository.
  test_recipient_sha256 text[] not null default '{}'::text[]
    check (cardinality(test_recipient_sha256) <= 5
      and array_position(test_recipient_sha256, null) is null
      and array_to_string(test_recipient_sha256, ',') ~ '^([0-9a-f]{64}(,|$))*$'
      and not (encode(sha256(convert_to('vvetrov41@gmail.com', 'UTF8')), 'hex') = any(test_recipient_sha256))
      and not (encode(sha256(convert_to('info@vishartattoo.com', 'UTF8')), 'hex') = any(test_recipient_sha256))),
  updated_at timestamptz not null default now()
);
alter table crm_private.resend_correspondence_routes enable row level security;
revoke all on crm_private.resend_correspondence_routes from public, anon, authenticated, service_role;
insert into crm_private.resend_correspondence_routes(artist_id, integration_key, mailbox_email, mode)
values ('a1111111-1111-4111-8111-111111111111', 'google_gmail_vladimir', 'vvetrov41@gmail.com', 'off');

create table crm_private.resend_correspondence_attempts (
  email_message_id uuid primary key references public.email_messages(id) on delete cascade,
  outbox_id uuid not null unique references public.integration_outbox(id) on delete cascade,
  artist_id uuid not null check (artist_id = 'a1111111-1111-4111-8111-111111111111'::uuid),
  route_mode text not null check (route_mode in ('test','live')),
  recipient text not null check (recipient = lower(btrim(recipient))
    and recipient ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and recipient not in ('vvetrov41@gmail.com','info@vishartattoo.com')),
  subject text not null check (btrim(subject) <> '' and char_length(subject) <= 300 and subject !~ '[\r\n]'),
  thread_context_id uuid,
  gmail_thread_id text check (gmail_thread_id ~ '^[A-Za-z0-9_-]{4,255}$'),
  payload_sha256 text not null check (payload_sha256 ~ '^[0-9a-f]{64}$'),
  prepared_at timestamptz not null default now(),
  state text not null default 'prepared' check (state in ('prepared','uncertain','accepted','rejected')),
  provider_message_id uuid unique,
  accepted_at timestamptz,
  copy_gmail_message_id text unique check (copy_gmail_message_id ~ '^[A-Za-z0-9_-]{4,255}$'),
  copy_gmail_thread_id text check (copy_gmail_thread_id ~ '^[A-Za-z0-9_-]{4,255}$'),
  rfc_message_id text check (rfc_message_id is null or (length(rfc_message_id) <= 998 and rfc_message_id ~ '^<[^[:space:]<>]+>$')),
  copy_recorded_at timestamptz,
  copy_checked_at timestamptz,
  copy_check_count integer not null default 0 check (copy_check_count >= 0),
  updated_at timestamptz not null default now(),
  check ((state = 'accepted') = (provider_message_id is not null)),
  check ((state = 'accepted') = (accepted_at is not null)),
  check ((copy_recorded_at is not null) = (copy_gmail_message_id is not null)),
  check ((copy_recorded_at is not null) = (copy_gmail_thread_id is not null)),
  check ((copy_recorded_at is not null) = (rfc_message_id is not null)),
  check (copy_recorded_at is null or state = 'accepted')
);
create index resend_correspondence_attempts_prepared_idx
  on crm_private.resend_correspondence_attempts(prepared_at) where state = 'prepared';
create index resend_correspondence_attempts_copy_idx
  on crm_private.resend_correspondence_attempts(accepted_at) where state = 'accepted' and copy_recorded_at is null;
alter table crm_private.resend_correspondence_attempts enable row level security;
revoke all on crm_private.resend_correspondence_attempts from public, anon, authenticated, service_role;

-- Signed delivery events (webhook phase). Kept unmatched until an exact
-- provider ID, sender and recipient can be bound; never inferred from subject.
create table crm_private.resend_correspondence_events (
  event_id text primary key check (event_id ~ '^[A-Za-z0-9_-]{8,200}$'),
  provider_message_id uuid not null,
  event_type text not null check (event_type in ('email.sent','email.delivered','email.delivery_delayed','email.bounced','email.complained','email.failed','email.suppressed')),
  sender text not null check (sender = 'info@vishartattoo.com'),
  recipient text not null check (recipient = lower(btrim(recipient)) and recipient ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  rfc_message_id text check (rfc_message_id is null or (length(rfc_message_id)<=998 and rfc_message_id ~ '^<[^[:space:]<>]+>$')),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  matched_email_message_id uuid references crm_private.resend_correspondence_attempts(email_message_id) on delete set null
);
create index resend_correspondence_events_provider_idx
 on crm_private.resend_correspondence_events(provider_message_id, occurred_at);
alter table crm_private.resend_correspondence_events enable row level security;
revoke all on crm_private.resend_correspondence_events from public, anon, authenticated, service_role;

-- Private operator diagnostics. A terminal negative event outranks a late
-- "sent"; accepted is distinct from delivered.
create view crm_private.resend_correspondence_delivery_state with (security_invoker=true) as
select a.email_message_id, a.outbox_id, a.artist_id, a.provider_message_id,
 a.state as acceptance_state, a.copy_recorded_at is not null as mailbox_copy_recorded,
 case
   when bool_or(e.event_type='email.complained') then 'complained'
   when bool_or(e.event_type='email.bounced') then 'bounced'
   when bool_or(e.event_type='email.suppressed') then 'suppressed'
   when bool_or(e.event_type='email.failed') then 'failed'
   when bool_or(e.event_type='email.delivered') then 'delivered'
   when bool_or(e.event_type='email.delivery_delayed') then 'delayed'
   when bool_or(e.event_type='email.sent') then 'sent'
   else a.state
 end as delivery_state
from crm_private.resend_correspondence_attempts a
left join crm_private.resend_correspondence_events e on
 e.matched_email_message_id=a.email_message_id and e.provider_message_id=a.provider_message_id
 and e.sender='info@vishartattoo.com' and e.recipient=a.recipient
group by a.email_message_id,a.outbox_id,a.artist_id,a.provider_message_id,a.state,a.copy_recorded_at;
revoke all on crm_private.resend_correspondence_delivery_state from public, anon, authenticated, service_role;

create or replace function public.claim_email_outbox(p_worker_id text, p_limit integer DEFAULT 10, p_lease_seconds integer DEFAULT 120)
 RETURNS TABLE(outbox_id uuid, artist_id uuid, email_message_id uuid, client_id uuid, enquiry_id uuid, integration_key text, mailbox_email text, to_email text, subject text, body text, html_body text, thread_context_id uuid, attempt_count integer, max_attempts integer, job_valid boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_limit integer := coalesce(p_limit, 10);
  v_lease_seconds integer := coalesce(p_lease_seconds, 120);
begin
  if not crm_private.is_service_backend() then
    raise exception 'email outbox claiming is backend-only' using errcode = '42501';
  end if;
  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$' then
    raise exception 'a safe worker id is required' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 20 or v_lease_seconds < 30 or v_lease_seconds > 600 then
    raise exception 'invalid email claim bounds' using errcode = '22023';
  end if;

  return query
  with candidates as (
    select o.id
    from public.integration_outbox o
    where o.kind = 'approved_email'::public.outbox_kind
      -- A reserved Resend job is owned by its receipt path, never by a Gmail lease.
      and not exists (select 1 from crm_private.resend_correspondence_attempts a where a.outbox_id = o.id)
      and o.attempt_count < o.max_attempts
      and (
        (o.status in ('pending'::public.outbox_status, 'failed'::public.outbox_status)
          and o.next_attempt_at <= now())
        or (o.status = 'leased'::public.outbox_status and o.lease_expires_at <= now())
      )
    order by o.next_attempt_at, o.created_at, o.id
    for update of o skip locked
    limit v_limit
  ), leased as (
    update public.integration_outbox o
    set status = 'leased'::public.outbox_status,
        leased_by = p_worker_id,
        leased_at = now(),
        lease_expires_at = now() + make_interval(secs => v_lease_seconds),
        updated_at = now()
    from candidates c
    where o.id = c.id
    returning o.*
  )
  select
    l.id, l.artist_id, l.email_message_id, l.client_id, l.enquiry_id,
    i.integration_key, lower(btrim(i.external_account_label)),
    m.to_email, m.subject, m.body, m.html_body, m.gmail_thread_context_id,
    l.attempt_count, l.max_attempts,
    (
      m.id is not null
      and m.artist_id = l.artist_id
      and m.client_id = l.client_id
      and m.status = 'approved'::public.email_message_status
      and lower(btrim(m.to_email)) = lower(btrim(cl.email))
      and i.id is not null
      and i.provider = 'google'
      and i.is_enabled
      and (
        m.booking_card_id is null
        or exists (
          select 1
          from crm_private.booking_cards bc
          join public.sessions s on s.id = bc.session_id
          where bc.id = m.booking_card_id
            and bc.superseded_at is null
            and crm_private.booking_group_card_valid(bc.id)
            and s.artist_id = bc.artist_id
            and s.client_id = bc.client_id
            and s.status = 'confirmed'::public.session_status
            and s.calendar_version = bc.calendar_version
            and s.start_at > now()
        )
      )
      and (m.gmail_thread_context_id is null or exists (
        select 1 from crm_private.gmail_thread_contexts gc
        where gc.id = m.gmail_thread_context_id
          and gc.artist_id = l.artist_id
          and gc.client_id = l.client_id
          and gc.enquiry_id = l.enquiry_id
      ))
    ) as job_valid
  from leased l
  left join public.email_messages m on m.id = l.email_message_id
  left join public.clients cl on cl.id = l.client_id
  left join public.artist_integrations i
    on i.artist_id = l.artist_id
   and i.integration_type = 'email'::public.artist_integration_type
   and i.provider = 'google'
   and i.is_enabled
  order by l.next_attempt_at, l.created_at, l.id;
end;
$function$;

create or replace function public.record_email_outbox_result(p_outbox_id uuid, p_worker_id text, p_succeeded boolean, p_provider_message_id text DEFAULT NULL::text, p_error_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_job public.integration_outbox%rowtype;
  v_status public.outbox_status;
  v_attempt_count integer;
  v_provider_message_id text := nullif(btrim(coalesce(p_provider_message_id, '')), '');
begin
  if not crm_private.is_service_backend() then
    raise exception 'email outbox acknowledgement is backend-only' using errcode = '42501';
  end if;
  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$' or p_succeeded is null then
    raise exception 'valid email worker result is required' using errcode = '22023';
  end if;
  if p_succeeded and (v_provider_message_id is null or v_provider_message_id !~ '^[A-Za-z0-9_-]{4,255}$') then
    raise exception 'successful Gmail send requires a provider message id' using errcode = '22023';
  end if;
  if not p_succeeded and coalesce(p_error_code, '') !~ '^[a-z][a-z0-9_]{2,63}$' then
    raise exception 'failed Gmail result requires a safe error code' using errcode = '22023';
  end if;

  select o.* into v_job
  from public.integration_outbox o
  where o.id = p_outbox_id and o.kind = 'approved_email'::public.outbox_kind
  for update;
  if not found then
    raise exception 'email outbox job is unavailable' using errcode = '22023';
  end if;

  if exists (select 1 from crm_private.resend_correspondence_attempts a where a.outbox_id = v_job.id) then
    raise exception 'Resend-reserved outbox requires Resend receipt' using errcode = '42501';
  end if;

  if v_job.status = 'succeeded'::public.outbox_status and p_succeeded then
    return jsonb_build_object('outbox_id', p_outbox_id, 'status', v_job.status, 'attempt_count', v_job.attempt_count, 'changed', false);
  end if;
  if v_job.status <> 'leased'::public.outbox_status or v_job.leased_by is distinct from p_worker_id then
    raise exception 'email outbox lease is not owned by this worker' using errcode = '42501';
  end if;

  v_attempt_count := v_job.attempt_count + 1;
  v_status := case
    when p_succeeded then 'succeeded'::public.outbox_status
    when p_error_code = 'gmail_deposit_email_obsolete'
      and crm_private.gmail_deposit_email_obsolete(v_job.email_message_id)
      then 'dead'::public.outbox_status
    -- The claim found the CRM record itself unsendable (status, recipient,
    -- integration, card or thread). Retrying the same record cannot help.
    when p_error_code = 'gmail_lifecycle_email_obsolete'
      and exists (select 1 from crm_private.lifecycle_email_snapshots snap where snap.email_message_id=v_job.email_message_id)
      and not crm_private.lifecycle_delivery_snapshot_current(v_job.email_message_id)
      then 'dead'::public.outbox_status
    when p_error_code = 'gmail_email_job_invalid' then 'dead'::public.outbox_status
    when v_attempt_count >= v_job.max_attempts then 'dead'::public.outbox_status
    else 'failed'::public.outbox_status
  end;

  update public.integration_outbox o
  set status = v_status,
      attempt_count = v_attempt_count,
      next_attempt_at = case
        when p_succeeded or v_status = 'dead'::public.outbox_status then o.next_attempt_at
        else now() + make_interval(secs => least((power(2, least(v_job.attempt_count, 7)) * 30)::integer, 3600))
      end,
      leased_by = null,
      leased_at = null,
      lease_expires_at = null,
      last_error_code = case when p_succeeded then null else p_error_code end,
      updated_at = now()
  where o.id = p_outbox_id;

  if p_succeeded then
    update public.email_messages m
    set status = 'sent'::public.email_message_status,
        sent_at = coalesce(m.sent_at, now()),
        failed_at = null,
        provider = 'google_gmail',
        provider_message_id = coalesce(m.provider_message_id, v_provider_message_id),
        error_code = null,
        updated_at = now()
    where m.id = v_job.email_message_id and m.artist_id = v_job.artist_id;
  elsif v_status = 'dead'::public.outbox_status
        and p_error_code = 'gmail_lifecycle_email_obsolete'
        and exists (select 1 from crm_private.lifecycle_email_snapshots snap where snap.email_message_id=v_job.email_message_id)
      and not crm_private.lifecycle_delivery_snapshot_current(v_job.email_message_id) then
    update public.email_messages m
    set status = 'cancelled'::public.email_message_status,
        error_code = p_error_code,
        updated_at = now()
    where m.id = v_job.email_message_id and m.artist_id = v_job.artist_id;
  elsif v_status = 'dead'::public.outbox_status then
    update public.email_messages m
    set status = 'failed'::public.email_message_status,
        failed_at = now(),
        error_code = p_error_code,
        updated_at = now()
    where m.id = v_job.email_message_id and m.artist_id = v_job.artist_id;
  end if;

  perform crm_private.log_activity(
    case when p_succeeded then 'outbox.succeeded' else 'outbox.failed' end,
    'worker', null,
    v_job.client_id, v_job.enquiry_id, v_job.project_id, v_job.session_id,
    null, null, null, p_outbox_id,
    jsonb_build_object(
      'channel', 'email',
      'provider', 'google_gmail',
      'attempt_count', v_attempt_count,
      'error_code', case when p_succeeded then null else p_error_code end,
      'worker_id', p_worker_id,
      'dead_letter', v_status = 'dead'::public.outbox_status
    )
  );

  return jsonb_build_object('outbox_id', p_outbox_id, 'status', v_status, 'attempt_count', v_attempt_count, 'changed', true);
end;
$function$;

-- Reserve one leased approved email for Resend before any provider call.
-- Returns routed=false only when the route does not apply (off, or a test
-- route and a recipient outside the allow-list): the caller then keeps Gmail.
create function public.service_reserve_resend_correspondence(
  p_outbox_id uuid, p_worker_id text, p_payload_sha256 text, p_subject text,
  p_thread_context_id uuid default null, p_gmail_thread_id text default null)
returns jsonb language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
as $function$
declare
  j public.integration_outbox%rowtype;
  m public.email_messages%rowtype;
  r crm_private.resend_correspondence_routes%rowtype;
  t record;
  a crm_private.resend_correspondence_attempts%rowtype;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  if coalesce(p_worker_id,'') !~ '^[a-z][a-z0-9_-]{2,127}$' or coalesce(p_payload_sha256,'') !~ '^[a-f0-9]{64}$'
    or p_subject is null or btrim(p_subject)='' or char_length(p_subject)>300 or p_subject ~ '[\r\n]'
    or (p_gmail_thread_id is not null and p_gmail_thread_id !~ '^[A-Za-z0-9_-]{4,255}$') then
    raise exception 'invalid Resend reservation' using errcode='22023';
  end if;
  select * into j from public.integration_outbox where id=p_outbox_id for update;
  if not found or j.kind<>'approved_email' or j.status<>'leased' or j.leased_by is distinct from p_worker_id
    or j.lease_expires_at<=now() then
    raise exception 'email outbox lease is not owned by this worker' using errcode='42501';
  end if;
  select * into r from crm_private.resend_correspondence_routes where artist_id=j.artist_id for share;
  if not found or r.mode='off' then return jsonb_build_object('routed',false); end if;
  select * into strict m from public.email_messages where id=j.email_message_id and artist_id=j.artist_id for update;
  select * into strict t from public.service_resolve_gmail_outbox_target(j.id,p_worker_id);
  if t.delivery_allowed is distinct from true or t.artist_id is distinct from j.artist_id
    or t.email_message_id is distinct from m.id or t.client_id is distinct from j.client_id
    or t.integration_key is distinct from r.integration_key or t.mailbox_email is distinct from r.mailbox_email
    or lower(btrim(m.to_email)) is distinct from t.client_email or m.status<>'approved'
    or m.provider_message_id is not null
    or p_thread_context_id is distinct from (case when p_thread_context_id is null then null else m.gmail_thread_context_id end)
    or (p_subject<>m.subject and coalesce(t.configuration->>'booking_card_reply_in_existing_thread','false')<>'true') then
      raise exception 'Resend route scope denied' using errcode='42501';
  end if;
  if r.mode='test' and not (encode(sha256(convert_to(t.client_email,'UTF8')),'hex') = any(r.test_recipient_sha256)) then
    return jsonb_build_object('routed',false);
  end if;
  insert into crm_private.resend_correspondence_attempts(email_message_id,outbox_id,artist_id,route_mode,recipient,
      subject,thread_context_id,gmail_thread_id,payload_sha256)
    values(m.id,j.id,j.artist_id,r.mode,t.client_email,p_subject,p_thread_context_id,p_gmail_thread_id,p_payload_sha256)
    on conflict(email_message_id) do nothing returning * into a;
  -- Never dispatch on any repeated reservation, including a lost RPC response.
  if not found then return jsonb_build_object('routed',true,'reserved',false); end if;
  return jsonb_build_object('routed',true,'reserved',true,'email_message_id',a.email_message_id,
    'prepared_at',a.prepared_at,'mode',a.route_mode);
end;
$function$;
revoke all on function public.service_reserve_resend_correspondence(uuid,text,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.service_reserve_resend_correspondence(uuid,text,text,text,uuid,text) to service_role;

-- Record the single provider outcome of a reserved job. Accepted becomes
-- sent; rejected and uncertain are terminal and never retried or rerouted.
create function public.service_record_resend_correspondence(p_outbox_id uuid,p_worker_id text,p_payload_sha256 text,p_state text,p_provider_message_id uuid default null)
returns jsonb language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
as $function$
declare
  j public.integration_outbox%rowtype;
  a crm_private.resend_correspondence_attempts%rowtype;
  m public.email_messages%rowtype;
  code text;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  if p_state is null or p_state not in ('accepted','rejected','uncertain') or
    (p_state='accepted') is distinct from (p_provider_message_id is not null) then
    raise exception 'invalid Resend receipt' using errcode='22023';
  end if;
  select * into strict j from public.integration_outbox where id=p_outbox_id for update;
  select * into strict a from crm_private.resend_correspondence_attempts where outbox_id=j.id for update;
  if a.artist_id is distinct from j.artist_id or a.email_message_id is distinct from j.email_message_id
    or a.payload_sha256 is distinct from p_payload_sha256 then raise exception 'Resend receipt scope mismatch' using errcode='42501'; end if;
  if a.state=p_state and a.provider_message_id is not distinct from p_provider_message_id then
    return jsonb_build_object('state',a.state,'changed',false);
  end if;
  if a.state<>'prepared' or j.status<>'leased' or j.leased_by is distinct from p_worker_id then
    raise exception 'Resend receipt lease mismatch' using errcode='42501';
  end if;
  select * into strict m from public.email_messages where id=a.email_message_id and artist_id=a.artist_id for update;
  if m.status<>'approved' or m.provider_message_id is not null then raise exception 'message changed' using errcode='42501'; end if;
  code:=case when p_state='accepted' then null when p_state='uncertain' then 'resend_correspondence_uncertain' else 'resend_correspondence_rejected' end;
  update crm_private.resend_correspondence_attempts set state=p_state,provider_message_id=p_provider_message_id,
    accepted_at=case when p_state='accepted' then now() else null end,updated_at=now() where email_message_id=a.email_message_id;
  update public.integration_outbox set status=case when p_state='accepted' then 'succeeded'::public.outbox_status else 'dead'::public.outbox_status end,
    attempt_count=attempt_count+1,leased_by=null,leased_at=null,lease_expires_at=null,last_error_code=code,updated_at=now() where id=j.id;
  update public.email_messages set status=case when p_state='accepted' then 'sent'::public.email_message_status else 'failed'::public.email_message_status end,
    provider=case when p_state='accepted' then 'resend' else m.provider end,
    provider_message_id=case when p_state='accepted' then p_provider_message_id::text else null end,
    sent_at=case when p_state='accepted' then now() else null end,failed_at=case when p_state='accepted' then null else now() end,
    error_code=code,updated_at=now() where id=m.id;
  perform crm_private.log_activity(case when p_state='accepted' then 'outbox.succeeded' else 'outbox.failed' end,
    'worker',null,j.client_id,j.enquiry_id,j.project_id,j.session_id,null,null,null,j.id,
    jsonb_build_object('channel','email','provider','resend','attempt_count',j.attempt_count+1,'error_code',code,'worker_id',p_worker_id,'dead_letter',p_state<>'accepted'));
  return jsonb_build_object('state',p_state,'changed',true);
end;
$function$;
revoke all on function public.service_record_resend_correspondence(uuid,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.service_record_resend_correspondence(uuid,text,text,text,uuid) to service_role;

-- A reservation whose worker vanished cannot be proven unsent. Mark it
-- uncertain and visible to the operator; never resend it automatically.
create function public.service_expire_resend_correspondence_reservations()
returns integer language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
as $function$
declare
  a crm_private.resend_correspondence_attempts%rowtype;
  j public.integration_outbox%rowtype;
  n integer := 0;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  for a in select * from crm_private.resend_correspondence_attempts
    where state='prepared' and prepared_at<now()-interval '10 minutes'
    order by prepared_at limit 10 for update skip locked
  loop
    select * into j from public.integration_outbox where id=a.outbox_id for update;
    if found and j.status='leased' and j.lease_expires_at<=now() then
      update crm_private.resend_correspondence_attempts set state='uncertain',updated_at=now() where email_message_id=a.email_message_id;
      update public.integration_outbox set status='dead',attempt_count=attempt_count+1,leased_by=null,leased_at=null,
        lease_expires_at=null,last_error_code='resend_correspondence_uncertain',updated_at=now() where id=j.id;
      update public.email_messages set status='failed',failed_at=now(),error_code='resend_correspondence_uncertain',updated_at=now()
        where id=a.email_message_id and artist_id=a.artist_id and status='approved';
      perform crm_private.log_activity('outbox.failed','worker',null,j.client_id,j.enquiry_id,j.project_id,j.session_id,null,null,null,j.id,
        jsonb_build_object('channel','email','provider','resend','attempt_count',j.attempt_count+1,'error_code','resend_correspondence_uncertain','dead_letter',true));
      n:=n+1;
    end if;
  end loop;
  return n;
end;
$function$;
revoke all on function public.service_expire_resend_correspondence_reservations() from public,anon,authenticated;
grant execute on function public.service_expire_resend_correspondence_reservations() to service_role;

-- Accepted messages still waiting for their Gmail mailbox copy. Bounded and
-- rate-limited; the worker only reads metadata of the pinned mailbox.
create function public.service_list_resend_copy_checks()
returns jsonb language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
as $function$
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('email_message_id',x.email_message_id,'client_email',x.recipient,
      'accepted_at',x.accepted_at)) from (
    select a.email_message_id,a.recipient,a.accepted_at from crm_private.resend_correspondence_attempts a
    where a.state='accepted' and a.copy_recorded_at is null and a.accepted_at>now()-interval '3 days'
      and a.copy_check_count<40 and (a.copy_checked_at is null or a.copy_checked_at<now()-interval '2 minutes')
    order by a.copy_checked_at nulls first,a.accepted_at limit 3) x),'[]'::jsonb);
end;
$function$;
revoke all on function public.service_list_resend_copy_checks() from public,anon,authenticated;
grant execute on function public.service_list_resend_copy_checks() to service_role;

-- Bind an accepted Resend message to its Gmail mailbox copy. Null IDs only
-- record a check. Review deliveries and thread contexts receive real Gmail
-- and RFC identifiers, never the Resend UUID.
create function public.service_record_resend_mailbox_copy(p_email_message_id uuid,p_gmail_message_id text,p_gmail_thread_id text,p_rfc_message_id text)
returns jsonb language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
as $function$
declare
  a crm_private.resend_correspondence_attempts%rowtype;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  select * into a from crm_private.resend_correspondence_attempts where email_message_id=p_email_message_id for update;
  if not found or a.state<>'accepted' then raise exception 'Resend copy target unavailable' using errcode='42501'; end if;
  if p_gmail_message_id is null then
    if p_gmail_thread_id is not null or p_rfc_message_id is not null then raise exception 'invalid empty copy check' using errcode='22023'; end if;
    update crm_private.resend_correspondence_attempts set copy_checked_at=now(),copy_check_count=copy_check_count+1,updated_at=now()
      where email_message_id=a.email_message_id and copy_recorded_at is null;
    return jsonb_build_object('recorded',false);
  end if;
  if p_gmail_message_id !~ '^[A-Za-z0-9_-]{4,255}$' or coalesce(p_gmail_thread_id,'') !~ '^[A-Za-z0-9_-]{4,255}$'
    or coalesce(p_rfc_message_id,'') !~ '^<[^[:space:]<>]+>$' or length(p_rfc_message_id)>998 then
    raise exception 'invalid Gmail copy identifiers' using errcode='22023';
  end if;
  if a.copy_recorded_at is not null then
    if a.copy_gmail_message_id=p_gmail_message_id and a.copy_gmail_thread_id=p_gmail_thread_id and a.rfc_message_id=p_rfc_message_id then
      return jsonb_build_object('recorded',true,'changed',false);
    end if;
    raise exception 'Resend copy mismatch' using errcode='23514';
  end if;
  update crm_private.resend_correspondence_attempts set copy_gmail_message_id=p_gmail_message_id,copy_gmail_thread_id=p_gmail_thread_id,
    rfc_message_id=p_rfc_message_id,copy_recorded_at=now(),copy_checked_at=now(),copy_check_count=copy_check_count+1,updated_at=now()
    where email_message_id=a.email_message_id;
  update crm_private.review_email_deliveries set provider_message_id=p_gmail_message_id,provider_thread_id=p_gmail_thread_id,
    rfc822_message_id=p_rfc_message_id
    where email_message_id=a.email_message_id and provider_message_id is null and provider_thread_id is null and rfc822_message_id is null
      and client_email=a.recipient and mailbox_email=(select r.mailbox_email from crm_private.resend_correspondence_routes r
        where r.artist_id=a.artist_id);
  if a.thread_context_id is not null then
    update crm_private.gmail_thread_contexts set last_provider_message_id=p_gmail_message_id,last_rfc822_message_id=p_rfc_message_id,updated_at=now()
      where id=a.thread_context_id and artist_id=a.artist_id and provider_thread_id=p_gmail_thread_id;
  end if;
  return jsonb_build_object('recorded',true,'changed',true);
end;
$function$;
revoke all on function public.service_record_resend_mailbox_copy(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.service_record_resend_mailbox_copy(uuid,text,text,text) to service_role;
