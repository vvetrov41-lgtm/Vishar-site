-- Communication transfer proofs: classify stored client images as deposit/transfer
-- proofs without duplicating the private communication-media object.
--
-- Slot: later than 20261231134353 (reserved by WebPush task).
-- Forward-only. Does not alter any previously applied migration.
-- Never marks a payment request as paid and never books an appointment.

create table public.communication_transfer_proofs (
  id                       uuid primary key default gen_random_uuid(),
  artist_id                uuid not null references public.artists(id) on delete restrict,
  communication_message_id uuid not null unique
    references public.communication_messages(id) on delete cascade,
  conversation_id          uuid not null
    references public.communication_conversations(id) on delete cascade,
  client_id                uuid references public.clients(id) on delete set null,
  enquiry_id               uuid references public.enquiries(id) on delete set null,
  project_id               uuid references public.projects(id) on delete set null,
  payment_request_id       uuid,
  media_path               text not null,
  source_channel           text not null check (source_channel in ('whatsapp', 'instagram', 'email')),
  classification           text not null check (classification in ('receipt', 'reference', 'uncertain')),
  evidence_status          text not null default 'sender_submitted'
    check (evidence_status in ('sender_submitted', 'verified_received', 'rejected')),
  match_status             text not null default 'not_applicable'
    check (match_status in ('auto_matched', 'needs_manual_match', 'manually_matched', 'not_applicable')),
  extracted_amount         numeric(12,2) check (extracted_amount is null or (extracted_amount > 0 and extracted_amount <= 100000)),
  extracted_currency       text check (extracted_currency is null or extracted_currency ~ '^[A-Z]{3}$'),
  extracted_transfer_date  date,
  classifier_source        text not null default 'dormant'
    check (classifier_source in ('dormant', 'vision', 'manual')),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),

  constraint communication_transfer_proofs_media_path_shape check (
    media_path ~ ('^artists/' || artist_id::text || '/messages/' || communication_message_id::text || '\.(jpg|png|webp)$')
  ),
  constraint communication_transfer_proofs_amount_currency_pair check (
    (extracted_amount is null and extracted_currency is null)
    or (extracted_amount is not null and extracted_currency is not null)
  ),
  constraint communication_transfer_proofs_non_receipt_no_money check (
    classification = 'receipt'
    or (extracted_amount is null and extracted_currency is null and extracted_transfer_date is null)
  ),
  constraint communication_transfer_proofs_receipt_match_state check (
    (classification = 'receipt' and match_status <> 'not_applicable')
    or (classification <> 'receipt' and match_status = 'not_applicable' and payment_request_id is null)
  ),
  constraint communication_transfer_proofs_payment_requires_client check (
    payment_request_id is null or client_id is not null
  ),
  constraint communication_transfer_proofs_payment_request_artist_fkey
    foreign key (payment_request_id, artist_id)
    references public.payment_requests(id, artist_id)
    on delete restrict
);

create index communication_transfer_proofs_artist_client_idx
  on public.communication_transfer_proofs (artist_id, client_id, created_at desc)
  where classification = 'receipt';

create index communication_transfer_proofs_project_idx
  on public.communication_transfer_proofs (project_id, created_at desc)
  where project_id is not null and classification = 'receipt';

create index communication_transfer_proofs_payment_request_idx
  on public.communication_transfer_proofs (payment_request_id)
  where payment_request_id is not null;

comment on table public.communication_transfer_proofs is
  'Classification and optional payment-request link for private communication-media images. No raw OCR or bank details stored. Sender screenshots never prove funds received.';

alter table public.communication_transfer_proofs enable row level security;
alter table public.communication_transfer_proofs force row level security;

revoke all on public.communication_transfer_proofs from public, anon, authenticated, service_role;
grant select on public.communication_transfer_proofs to authenticated, service_role;

-- Financial fields (extracted_amount, extracted_currency, payment_request_id)
-- require explicit finance read access for the artist.
create policy communication_transfer_proofs_select on public.communication_transfer_proofs
  for select to authenticated
  using (public.can_view_artist_finance(artist_id));

create policy communication_transfer_proofs_service_select on public.communication_transfer_proofs
  for select to service_role
  using (crm_private.is_service_backend());

-- ---------------------------------------------------------------------------
-- Private durable classification job queue (inbound contact images only)
-- ---------------------------------------------------------------------------
create table crm_private.transfer_proof_classification_jobs (
  id                       uuid primary key default gen_random_uuid(),
  communication_message_id uuid not null unique
    references public.communication_messages(id) on delete cascade,
  artist_id                uuid not null references public.artists(id) on delete restrict,
  media_path               text not null,
  state                    text not null default 'pending'
    check (state in ('pending', 'processing', 'done', 'failed')),
  attempts                 integer not null default 0 check (attempts between 0 and 5),
  next_attempt_at          timestamptz not null default now(),
  lease_owner              text,
  lease_expires_at         timestamptz,
  error_code               text check (error_code is null or error_code ~ '^[a-z][a-z0-9_]{2,63}$'),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  finished_at              timestamptz,

  constraint transfer_proof_jobs_media_path_shape check (
    media_path ~ ('^artists/' || artist_id::text || '/messages/' || communication_message_id::text || '\.(jpg|png|webp)$')
  ),
  constraint transfer_proof_jobs_lease_shape check (
    (state = 'processing' and lease_owner is not null and lease_expires_at is not null)
    or (state <> 'processing' and lease_owner is null and lease_expires_at is null)
  )
);

create index transfer_proof_jobs_open_idx
  on crm_private.transfer_proof_classification_jobs (next_attempt_at, created_at)
  where state in ('pending', 'processing');

alter table crm_private.transfer_proof_classification_jobs enable row level security;
revoke all on crm_private.transfer_proof_classification_jobs from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Service-only classification writer
-- ---------------------------------------------------------------------------
-- Records a validated classification for one already-stored inbound contact
-- image. Deduplicates by communication_message_id and never overwrites manual
-- matches or verified statuses.
create or replace function public.service_record_transfer_proof_classification(
  p_message_id uuid,
  p_classification text,
  p_amount numeric default null,
  p_currency text default null,
  p_transfer_date date default null,
  p_classifier_source text default 'vision'
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_msg public.communication_messages%rowtype;
  v_conv public.communication_conversations%rowtype;
  v_existing public.communication_transfer_proofs%rowtype;
  v_match_status text := 'not_applicable';
  v_payment_request_id uuid := null;
  v_project_id uuid := null;
  v_conv_project_id uuid := null;
  v_candidate_count integer := 0;
  v_amount numeric(12,2) := null;
  v_currency text := null;
  v_transfer_date date := null;
  v_inserted public.communication_transfer_proofs%rowtype;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if coalesce(p_classification, '') not in ('receipt', 'reference', 'uncertain') then
    raise exception 'invalid transfer proof classification' using errcode = '22023';
  end if;
  if coalesce(p_classifier_source, '') not in ('dormant', 'vision', 'manual') then
    raise exception 'invalid classifier source' using errcode = '22023';
  end if;

  select * into v_msg
  from public.communication_messages
  where id = p_message_id;
  if not found
     or v_msg.message_type <> 'image'
     or v_msg.direction::text <> 'inbound'
     or v_msg.origin::text <> 'contact'
     or v_msg.channel::text not in ('whatsapp', 'instagram', 'email')
     or v_msg.media_state <> 'stored'
     or v_msg.media_path is null then
    raise exception 'stored inbound contact image message not found' using errcode = '22023';
  end if;

  select * into v_existing
  from public.communication_transfer_proofs
  where communication_message_id = v_msg.id;
  if found then
    return jsonb_build_object(
      'id', v_existing.id,
      'deduplicated', true,
      'classification', v_existing.classification,
      'evidence_status', v_existing.evidence_status,
      'match_status', v_existing.match_status,
      'payment_request_id', v_existing.payment_request_id
    );
  end if;

  select * into v_conv
  from public.communication_conversations
  where id = v_msg.conversation_id and artist_id = v_msg.artist_id;
  if not found then
    raise exception 'conversation not found for artist' using errcode = '22023';
  end if;

  if p_classification = 'receipt' then
    if (p_amount is null) <> (p_currency is null) then
      raise exception 'amount and currency must be provided together' using errcode = '22023';
    end if;
    if p_amount is not null then
      if p_amount <= 0 or p_amount > 100000 or p_currency !~ '^[A-Z]{3}$' then
        raise exception 'invalid extracted amount or currency' using errcode = '22023';
      end if;
      v_amount := round(p_amount, 2);
      v_currency := p_currency;
    end if;
    v_transfer_date := p_transfer_date;

    -- Auto-match ONLY when amount/currency/transfer_date are known, client is
    -- linked, and there is exactly one current, unexpired, unpaid ('pending')
    -- request for the same artist, client (and authoritative enquiry project
    -- when linked) with exact remaining balance and transfer_date not before
    -- the request's UTC creation date.
    if v_conv.client_id is not null
       and v_amount is not null
       and v_currency is not null
       and v_transfer_date is not null then
      if v_conv.enquiry_id is not null then
        select p.id into v_conv_project_id
        from public.projects p
        where p.enquiry_id = v_conv.enquiry_id
          and p.artist_id = v_msg.artist_id
          and p.client_id = v_conv.client_id;
      end if;

      if v_conv.enquiry_id is not null and v_conv_project_id is null then
        v_match_status := 'needs_manual_match';
      else
        select count(*), (array_agg(pr.id))[1], (array_agg(pr.project_id))[1]
          into v_candidate_count, v_payment_request_id, v_project_id
        from public.payment_requests pr
        where pr.artist_id = v_msg.artist_id
          and pr.client_id = v_conv.client_id
          and (v_conv_project_id is null or pr.project_id = v_conv_project_id)
          and pr.status = 'pending'
          and (pr.expires_at is null or pr.expires_at > now())
          and v_transfer_date >= (pr.created_at at time zone 'UTC')::date
          and pr.currency = v_currency
          and crm_private.payment_request_net_paid(pr.id) = 0
          and greatest(pr.amount - crm_private.payment_request_net_paid(pr.id), 0::numeric) = v_amount;
        if v_candidate_count = 1 then
          v_match_status := 'auto_matched';
        else
          v_payment_request_id := null;
          v_project_id := null;
          v_match_status := 'needs_manual_match';
        end if;
      end if;
    else
      v_match_status := 'needs_manual_match';
    end if;
  end if;

  insert into public.communication_transfer_proofs (
    artist_id, communication_message_id, conversation_id, client_id, enquiry_id, project_id,
    payment_request_id, media_path, source_channel, classification, evidence_status,
    match_status, extracted_amount, extracted_currency, extracted_transfer_date, classifier_source
  ) values (
    v_msg.artist_id, v_msg.id, v_conv.id, v_conv.client_id, v_conv.enquiry_id, v_project_id,
    v_payment_request_id, v_msg.media_path, v_msg.channel::text, p_classification, 'sender_submitted',
    v_match_status, v_amount, v_currency, v_transfer_date, p_classifier_source
  )
  on conflict (communication_message_id) do nothing
  returning * into v_inserted;

  if not found then
    select * into v_existing
    from public.communication_transfer_proofs
    where communication_message_id = v_msg.id;
    return jsonb_build_object(
      'id', v_existing.id,
      'deduplicated', true,
      'classification', v_existing.classification,
      'evidence_status', v_existing.evidence_status,
      'match_status', v_existing.match_status,
      'payment_request_id', v_existing.payment_request_id
    );
  end if;

  return jsonb_build_object(
    'id', v_inserted.id,
    'deduplicated', false,
    'classification', v_inserted.classification,
    'evidence_status', v_inserted.evidence_status,
    'match_status', v_inserted.match_status,
    'payment_request_id', v_inserted.payment_request_id
  );
end;
$function$;

revoke all on function public.service_record_transfer_proof_classification(uuid, text, numeric, text, date, text)
  from public, anon, authenticated;
grant execute on function public.service_record_transfer_proof_classification(uuid, text, numeric, text, date, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- Service-only durable job RPCs
-- ---------------------------------------------------------------------------
create or replace function public.service_enqueue_transfer_proof_job(
  p_message_id uuid,
  p_activated_at timestamptz default null
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_msg public.communication_messages%rowtype;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  -- Fail closed: never enqueue without an explicit activation cutoff.
  if p_activated_at is null then
    return jsonb_build_object('queued', false, 'reason', 'activation_cutoff_missing');
  end if;

  select * into v_msg
  from public.communication_messages
  where id = p_message_id;
  if not found then
    return jsonb_build_object('queued', false, 'reason', 'message_not_found');
  end if;

  -- Strictly new inbound contact images at or after the activation cutoff.
  if v_msg.message_type <> 'image'
     or v_msg.direction::text <> 'inbound'
     or v_msg.origin::text <> 'contact'
     or v_msg.channel::text not in ('whatsapp', 'instagram')
     or v_msg.media_state <> 'stored'
     or v_msg.media_path is null then
    return jsonb_build_object('queued', false, 'reason', 'not_eligible');
  end if;
  if v_msg.created_at < p_activated_at then
    return jsonb_build_object('queued', false, 'reason', 'before_activation_cutoff');
  end if;

  -- Never schedule inference for a message that already has a classification.
  if exists (
    select 1 from public.communication_transfer_proofs tp
    where tp.communication_message_id = v_msg.id
  ) then
    return jsonb_build_object('queued', false, 'reason', 'already_classified');
  end if;

  insert into crm_private.transfer_proof_classification_jobs
    (communication_message_id, artist_id, media_path)
  values (v_msg.id, v_msg.artist_id, v_msg.media_path)
  on conflict (communication_message_id) do nothing;

  return jsonb_build_object('queued', found);
end;
$function$;

create or replace function public.service_claim_transfer_proof_jobs(
  p_worker_id text,
  p_limit integer default 2,
  p_lease_seconds integer default 180,
  p_activated_at timestamptz default null
)
returns table (
  job_id uuid,
  message_id uuid,
  artist_id uuid,
  media_path text
)
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$'
     or coalesce(p_limit, 0) not between 1 and 5
     or coalesce(p_lease_seconds, 0) not between 60 and 600 then
    raise exception 'invalid lease' using errcode = '22023';
  end if;
  -- Fail closed: claim/reconciliation requires an explicit activation cutoff.
  if p_activated_at is null then
    return;
  end if;

  -- Mark done without inference if a classification already exists (including
  -- expired processing leases), before sweeping exhausted attempts.
  update crm_private.transfer_proof_classification_jobs j
  set state = 'done', error_code = null,
      lease_owner = null, lease_expires_at = null, finished_at = now(), updated_at = now()
  where j.state in ('pending', 'processing')
    and exists (
      select 1 from public.communication_transfer_proofs tp
      where tp.communication_message_id = j.communication_message_id
    );

  update crm_private.transfer_proof_classification_jobs j
  set state = 'failed', error_code = 'attempts_exhausted',
      lease_owner = null, lease_expires_at = null, finished_at = now(), updated_at = now()
  where j.state = 'processing' and j.attempts >= 5 and j.lease_expires_at < now();

  -- Bounded reconciliation ONLY for messages created at/after p_activated_at
  -- (never scans historical or imported messages).
  insert into crm_private.transfer_proof_classification_jobs
    (communication_message_id, artist_id, media_path)
  select m.id, m.artist_id, m.media_path
  from public.communication_messages m
  where m.message_type = 'image'
    and m.direction::text = 'inbound'
    and m.origin::text = 'contact'
    and m.channel::text in ('whatsapp', 'instagram')
    and m.media_state = 'stored'
    and m.media_path is not null
    and m.created_at >= p_activated_at
    and not exists (
      select 1 from crm_private.transfer_proof_classification_jobs j
      where j.communication_message_id = m.id
    )
    and not exists (
      select 1 from public.communication_transfer_proofs tp
      where tp.communication_message_id = m.id
    )
  order by m.created_at desc, m.id
  limit p_limit
  on conflict (communication_message_id) do nothing;

  return query
  with candidate as (
    select j.id
    from crm_private.transfer_proof_classification_jobs j
    where (
      (j.state = 'pending' and j.next_attempt_at <= now())
      or (j.state = 'processing' and j.lease_expires_at < now() and j.attempts < 5)
    )
      and exists (
        select 1
        from public.communication_messages m
        where m.id = j.communication_message_id
          and m.artist_id = j.artist_id
          and m.media_path = j.media_path
          and m.message_type = 'image'
          and m.direction::text = 'inbound'
          and m.origin::text = 'contact'
          and m.channel::text in ('whatsapp', 'instagram')
          and m.media_state = 'stored'
          and m.created_at >= p_activated_at
      )
    order by j.created_at, j.id
    limit p_limit for update skip locked
  )
  update crm_private.transfer_proof_classification_jobs j
  set state = 'processing',
      attempts = j.attempts + 1,
      lease_owner = p_worker_id,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  from candidate c
  where j.id = c.id
  returning j.id, j.communication_message_id, j.artist_id, j.media_path;
end;
$function$;

create or replace function public.service_complete_transfer_proof_job(
  p_job_id uuid,
  p_worker_id text,
  p_classification text default null,
  p_amount numeric default null,
  p_currency text default null,
  p_transfer_date date default null,
  p_error_code text default null,
  p_retry boolean default true
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_job crm_private.transfer_proof_classification_jobs%rowtype;
  v_recorded jsonb;
  v_final boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  select * into v_job
  from crm_private.transfer_proof_classification_jobs
  where id = p_job_id
  for update;
  if not found or v_job.state <> 'processing'
     or v_job.lease_owner is distinct from p_worker_id
     or v_job.lease_expires_at <= now() then
    raise exception 'lease no longer owned' using errcode = '23514';
  end if;
  if (p_classification is not null)::int + (p_error_code is not null)::int <> 1 then
    raise exception 'exactly one outcome' using errcode = '22023';
  end if;

  if p_classification is not null then
    v_recorded := public.service_record_transfer_proof_classification(
      v_job.communication_message_id,
      p_classification,
      p_amount,
      p_currency,
      p_transfer_date,
      'vision'
    );
    update crm_private.transfer_proof_classification_jobs
    set state = 'done', lease_owner = null, lease_expires_at = null,
        finished_at = now(), updated_at = now(), error_code = null
    where id = p_job_id;
    return jsonb_build_object('completed', true, 'result', v_recorded);
  end if;

  if p_error_code !~ '^[a-z][a-z0-9_]{2,63}$' then
    raise exception 'invalid error code' using errcode = '22023';
  end if;
  v_final := not coalesce(p_retry, true) or v_job.attempts >= 5;
  update crm_private.transfer_proof_classification_jobs
  set state = case when v_final then 'failed' else 'pending' end,
      next_attempt_at = now() + make_interval(mins => least(30, attempts * 3)),
      lease_owner = null, lease_expires_at = null, updated_at = now(),
      finished_at = case when v_final then now() else null end,
      error_code = p_error_code
  where id = p_job_id;
  return jsonb_build_object('completed', false, 'final', v_final);
end;
$function$;

revoke all on function public.service_enqueue_transfer_proof_job(uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.service_claim_transfer_proof_jobs(text, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.service_complete_transfer_proof_job(uuid, text, text, numeric, text, date, text, boolean)
  from public, anon, authenticated;
grant execute on function public.service_enqueue_transfer_proof_job(uuid, timestamptz) to service_role;
grant execute on function public.service_claim_transfer_proof_jobs(text, integer, integer, timestamptz) to service_role;
grant execute on function public.service_complete_transfer_proof_job(uuid, text, text, numeric, text, date, text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Operator manual assignment
-- ---------------------------------------------------------------------------
-- Requires finance management permission for the artist. Never invents or
-- overwrites client_id for an unlinked proof and never marks the request paid.
create or replace function public.assign_transfer_proof_payment_request(
  p_proof_id uuid,
  p_payment_request_id uuid
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_proof public.communication_transfer_proofs%rowtype;
  v_request public.payment_requests%rowtype;
begin
  select * into v_proof
  from public.communication_transfer_proofs
  where id = p_proof_id
  for update;
  if not found or not public.can_manage_artist_finance(v_proof.artist_id) then
    raise exception 'transfer proof not found' using errcode = '42501';
  end if;
  if v_proof.classification <> 'receipt' then
    raise exception 'only receipts can be linked to a payment request' using errcode = '22023';
  end if;
  if v_proof.client_id is null then
    raise exception 'transfer proof has no linked client' using errcode = '22023';
  end if;

  select * into v_request
  from public.payment_requests
  where id = p_payment_request_id and artist_id = v_proof.artist_id;
  if not found then
    raise exception 'payment request not found for artist' using errcode = '22023';
  end if;
  if v_request.client_id <> v_proof.client_id then
    raise exception 'payment request belongs to another client' using errcode = '22023';
  end if;
  if v_proof.project_id is not null and v_request.project_id is distinct from v_proof.project_id then
    raise exception 'payment request belongs to another project' using errcode = '22023';
  end if;

  update public.communication_transfer_proofs
  set project_id = v_request.project_id,
      payment_request_id = v_request.id,
      match_status = 'manually_matched',
      updated_at = now()
  where id = v_proof.id;

  return jsonb_build_object(
    'id', v_proof.id,
    'payment_request_id', v_request.id,
    'project_id', v_request.project_id,
    'match_status', 'manually_matched',
    'evidence_status', v_proof.evidence_status
  );
end;
$function$;

revoke all on function public.assign_transfer_proof_payment_request(uuid, uuid)
  from public, anon, service_role;
grant execute on function public.assign_transfer_proof_payment_request(uuid, uuid)
  to authenticated;
