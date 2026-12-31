-- Transfer-proof activation preparation (forward-only, after 20261231160000).
-- Does NOT modify 20261231140000_communication_transfer_proofs.sql.
-- Feature remains dormant/OFF until explicitly activated.

-- ---------------------------------------------------------------------------
-- 1. Non-financial image category on communication_messages
-- ---------------------------------------------------------------------------
alter table public.communication_messages
  add column if not exists image_category text not null default 'unknown'
    check (image_category in ('unknown', 'reference', 'transfer_proof'));

-- ---------------------------------------------------------------------------
-- 2. Dedupe hash, recipient evidence, and private audit trail
-- ---------------------------------------------------------------------------
alter table public.communication_transfer_proofs
  add column if not exists content_sha256 text
    check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists recipient_evidence text not null default 'awaiting_bank'
    check (recipient_evidence in ('unverified', 'awaiting_bank', 'studio_account_matched'));

create index if not exists communication_transfer_proofs_sha_idx
  on public.communication_transfer_proofs (artist_id, content_sha256)
  where content_sha256 is not null and classification = 'receipt';

create table if not exists crm_private.transfer_proof_audit (
  id                          uuid primary key default gen_random_uuid(),
  proof_id                    uuid not null references public.communication_transfer_proofs(id) on delete cascade,
  artist_id                   uuid not null references public.artists(id) on delete restrict,
  actor_id                    uuid,
  action                      text not null check (action in ('assigned', 'unlinked', 'rejected')),
  previous_payment_request_id uuid,
  next_payment_request_id     uuid,
  note                        text check (note is null or char_length(note) <= 500),
  created_at                  timestamptz not null default now()
);

alter table crm_private.transfer_proof_audit enable row level security;
revoke all on crm_private.transfer_proof_audit from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Atomic daily inference budget (default 0 / OFF)
-- ---------------------------------------------------------------------------
create table if not exists crm_private.transfer_proof_daily_budgets (
  budget_date          date primary key,
  reserved_count       integer not null default 0 check (reserved_count >= 0),
  quota_deferred_count integer not null default 0 check (quota_deferred_count >= 0),
  updated_at           timestamptz not null default now()
);

alter table crm_private.transfer_proof_daily_budgets enable row level security;
revoke all on crm_private.transfer_proof_daily_budgets from public, anon, authenticated, service_role;

create or replace function public.service_reserve_transfer_proof_inference(
  p_job_id uuid,
  p_worker_id text,
  p_daily_limit integer default 0
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_job crm_private.transfer_proof_classification_jobs%rowtype;
  v_today date := (now() at time zone 'UTC')::date;
  v_reserved integer;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if coalesce(p_daily_limit, 0) <= 0 or p_daily_limit > 100 then
    return jsonb_build_object('status', 'budget_disabled');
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

  insert into crm_private.transfer_proof_daily_budgets (budget_date, reserved_count)
  values (v_today, 0)
  on conflict (budget_date) do nothing;

  update crm_private.transfer_proof_daily_budgets
  set reserved_count = reserved_count + 1,
      updated_at = now()
  where budget_date = v_today
    and reserved_count < p_daily_limit
  returning reserved_count into v_reserved;

  if not found then
    return jsonb_build_object('status', 'budget_exhausted', 'budget_date', v_today);
  end if;

  return jsonb_build_object(
    'status', 'reserved',
    'budget_date', v_today,
    'reserved_count', v_reserved,
    'daily_limit', p_daily_limit
  );
end;
$function$;

create or replace function public.service_defer_transfer_proof_quota(
  p_job_id uuid,
  p_worker_id text,
  p_reason text default 'ai_quota_exhausted'
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_job crm_private.transfer_proof_classification_jobs%rowtype;
  v_next_utc timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
                            + interval '1 day' + interval '5 minutes';
  v_today date := (now() at time zone 'UTC')::date;
  v_reason text := case when p_reason in ('ai_quota_exhausted', 'budget_exhausted') then p_reason else 'ai_quota_exhausted' end;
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

  update crm_private.transfer_proof_classification_jobs
  set state = 'pending',
      attempts = greatest(attempts - 1, 0),
      next_attempt_at = v_next_utc,
      lease_owner = null,
      lease_expires_at = null,
      error_code = v_reason,
      updated_at = now()
  where id = p_job_id;

  insert into crm_private.transfer_proof_daily_budgets (budget_date, quota_deferred_count)
  values (v_today, 1)
  on conflict (budget_date) do update
    set quota_deferred_count = crm_private.transfer_proof_daily_budgets.quota_deferred_count + 1,
        updated_at = now();

  return jsonb_build_object('deferred', true, 'reason', v_reason, 'next_attempt_at', v_next_utc);
end;
$function$;

revoke all on function public.service_reserve_transfer_proof_inference(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.service_defer_transfer_proof_quota(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.service_reserve_transfer_proof_inference(uuid, text, integer) to service_role;
grant execute on function public.service_defer_transfer_proof_quota(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Drop old overloads so there is NO ambiguous signature or bypass grant
-- ---------------------------------------------------------------------------
drop function if exists public.service_record_transfer_proof_classification(uuid, text, numeric, text, date, text);
drop function if exists public.service_complete_transfer_proof_job(uuid, text, text, numeric, text, date, text, boolean);
drop function if exists public.assign_transfer_proof_payment_request(uuid, uuid);

-- Single canonical classification writer (service_role only).
create or replace function public.service_record_transfer_proof_classification(
  p_message_id uuid,
  p_classification text,
  p_amount numeric default null,
  p_currency text default null,
  p_transfer_date date default null,
  p_classifier_source text default 'vision',
  p_content_sha256 text default null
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
  v_duplicate_sha boolean := false;
  v_inserted public.communication_transfer_proofs%rowtype;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if coalesce(p_classification, '') not in ('receipt', 'reference', 'uncertain') then
    raise exception 'invalid transfer proof classification' using errcode = '22023';
  end if;
  if p_content_sha256 is not null and p_content_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid content sha256' using errcode = '22023';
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

  perform pg_advisory_xact_lock(hashtextextended('transfer-proof:' || v_msg.artist_id::text, 0));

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

    if p_content_sha256 is not null then
      select exists (
        select 1 from public.communication_transfer_proofs tp
        where tp.artist_id = v_msg.artist_id
          and tp.content_sha256 = p_content_sha256
          and tp.classification = 'receipt'
      ) into v_duplicate_sha;
    end if;

    if not v_duplicate_sha
       and v_conv.client_id is not null
       and v_amount is not null
       and v_currency is not null
       and v_transfer_date is not null
       and v_transfer_date <= (v_msg.created_at at time zone 'UTC')::date then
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
          and pr.purpose::text = 'deposit'
          and pr.status = 'pending'
          and (pr.expires_at is null or pr.expires_at > now())
          and v_transfer_date >= (pr.created_at at time zone 'UTC')::date
          and pr.currency = v_currency
          and crm_private.payment_request_net_paid(pr.id) = 0
          and greatest(pr.amount - crm_private.payment_request_net_paid(pr.id), 0::numeric) = v_amount
          and not exists (
            select 1 from public.communication_transfer_proofs tp
            where tp.payment_request_id = pr.id
              and tp.evidence_status <> 'rejected'
          );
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
    match_status, extracted_amount, extracted_currency, extracted_transfer_date,
    classifier_source, content_sha256, recipient_evidence
  ) values (
    v_msg.artist_id, v_msg.id, v_conv.id, v_conv.client_id, v_conv.enquiry_id, v_project_id,
    v_payment_request_id, v_msg.media_path, v_msg.channel::text, p_classification, 'sender_submitted',
    v_match_status, v_amount, v_currency, v_transfer_date,
    p_classifier_source, p_content_sha256, 'awaiting_bank'
  )
  on conflict (communication_message_id) do nothing
  returning * into v_inserted;

  if found then
    update public.communication_messages
    set image_category = case
      when p_classification = 'receipt' then 'transfer_proof'
      when p_classification = 'reference' then 'reference'
      else 'unknown'
    end
    where id = v_msg.id;
  else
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
    'payment_request_id', v_inserted.payment_request_id,
    'recipient_evidence', v_inserted.recipient_evidence
  );
end;
$function$;

-- Single canonical job completion RPC forwarding content_sha256 (service_role only).
create or replace function public.service_complete_transfer_proof_job(
  p_job_id uuid,
  p_worker_id text,
  p_classification text default null,
  p_amount numeric default null,
  p_currency text default null,
  p_transfer_date date default null,
  p_error_code text default null,
  p_retry boolean default true,
  p_content_sha256 text default null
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
      'vision',
      p_content_sha256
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

revoke all on function public.service_record_transfer_proof_classification(uuid, text, numeric, text, date, text, text)
  from public, anon, authenticated;
revoke all on function public.service_complete_transfer_proof_job(uuid, text, text, numeric, text, date, text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.service_record_transfer_proof_classification(uuid, text, numeric, text, date, text, text)
  to service_role;
grant execute on function public.service_complete_transfer_proof_job(uuid, text, text, numeric, text, date, text, boolean, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5. Manual assign / unlink / reject (can_manage_artist_finance + audit)
-- ---------------------------------------------------------------------------
create or replace function public.assign_transfer_proof_payment_request(
  p_proof_id uuid,
  p_payment_request_id uuid,
  p_note text default null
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

  perform pg_advisory_xact_lock(hashtextextended('transfer-proof:' || v_proof.artist_id::text, 0));

  select * into v_request
  from public.payment_requests
  where id = p_payment_request_id and artist_id = v_proof.artist_id
  for update;
  if not found then
    raise exception 'payment request not found for artist' using errcode = '22023';
  end if;
  if v_request.client_id <> v_proof.client_id then
    raise exception 'payment request belongs to another client' using errcode = '22023';
  end if;
  if v_proof.project_id is not null and v_request.project_id is distinct from v_proof.project_id then
    raise exception 'payment request belongs to another project' using errcode = '22023';
  end if;
  if v_request.purpose::text <> 'deposit' then
    raise exception 'only open deposit requests can be linked' using errcode = '22023';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'payment request is not open' using errcode = '22023';
  end if;
  if v_request.expires_at is not null and v_request.expires_at <= now() then
    raise exception 'payment request is expired' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.communication_transfer_proofs tp
    where tp.payment_request_id = v_request.id
      and tp.id <> v_proof.id
      and tp.evidence_status <> 'rejected'
  ) then
    raise exception 'payment request already has an active transfer proof' using errcode = '23505';
  end if;
  if v_proof.content_sha256 is not null and exists (
    select 1 from public.communication_transfer_proofs tp
    where tp.artist_id = v_proof.artist_id
      and tp.content_sha256 = v_proof.content_sha256
      and tp.id <> v_proof.id
      and tp.payment_request_id is not null
      and tp.evidence_status <> 'rejected'
  ) then
    raise exception 'duplicate transfer proof image is already linked to another deposit' using errcode = '23505';
  end if;

  update public.communication_transfer_proofs
  set project_id = v_request.project_id,
      payment_request_id = v_request.id,
      match_status = 'manually_matched',
      evidence_status = 'sender_submitted',
      updated_at = now()
  where id = v_proof.id;

  insert into crm_private.transfer_proof_audit
    (proof_id, artist_id, actor_id, action, previous_payment_request_id, next_payment_request_id, note)
  values (v_proof.id, v_proof.artist_id, auth.uid(), 'assigned', v_proof.payment_request_id, v_request.id, left(p_note, 500));

  return jsonb_build_object(
    'id', v_proof.id,
    'payment_request_id', v_request.id,
    'project_id', v_request.project_id,
    'match_status', 'manually_matched',
    'evidence_status', 'sender_submitted'
  );
end;
$function$;

create or replace function public.unlink_transfer_proof_payment_request(
  p_proof_id uuid,
  p_note text default null
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_proof public.communication_transfer_proofs%rowtype;
begin
  select * into v_proof
  from public.communication_transfer_proofs
  where id = p_proof_id
  for update;
  if not found or not public.can_manage_artist_finance(v_proof.artist_id) then
    raise exception 'transfer proof not found' using errcode = '42501';
  end if;

  update public.communication_transfer_proofs
  set payment_request_id = null,
      project_id = null,
      match_status = case when classification = 'receipt' then 'needs_manual_match' else 'not_applicable' end,
      updated_at = now()
  where id = v_proof.id;

  insert into crm_private.transfer_proof_audit
    (proof_id, artist_id, actor_id, action, previous_payment_request_id, next_payment_request_id, note)
  values (v_proof.id, v_proof.artist_id, auth.uid(), 'unlinked', v_proof.payment_request_id, null, left(p_note, 500));

  return jsonb_build_object('id', v_proof.id, 'payment_request_id', null, 'match_status', 'needs_manual_match');
end;
$function$;

create or replace function public.reject_transfer_proof(
  p_proof_id uuid,
  p_note text default null
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_proof public.communication_transfer_proofs%rowtype;
begin
  select * into v_proof
  from public.communication_transfer_proofs
  where id = p_proof_id
  for update;
  if not found or not public.can_manage_artist_finance(v_proof.artist_id) then
    raise exception 'transfer proof not found' using errcode = '42501';
  end if;

  update public.communication_transfer_proofs
  set payment_request_id = null,
      evidence_status = 'rejected',
      match_status = case when classification = 'receipt' then 'needs_manual_match' else 'not_applicable' end,
      updated_at = now()
  where id = v_proof.id;

  insert into crm_private.transfer_proof_audit
    (proof_id, artist_id, actor_id, action, previous_payment_request_id, next_payment_request_id, note)
  values (v_proof.id, v_proof.artist_id, auth.uid(), 'rejected', v_proof.payment_request_id, null, left(p_note, 500));

  return jsonb_build_object('id', v_proof.id, 'payment_request_id', null, 'evidence_status', 'rejected');
end;
$function$;

revoke all on function public.assign_transfer_proof_payment_request(uuid, uuid, text) from public, anon, service_role;
revoke all on function public.unlink_transfer_proof_payment_request(uuid, text) from public, anon, service_role;
revoke all on function public.reject_transfer_proof(uuid, text) from public, anon, service_role;
grant execute on function public.assign_transfer_proof_payment_request(uuid, uuid, text) to authenticated;
grant execute on function public.unlink_transfer_proof_payment_request(uuid, text) to authenticated;
grant execute on function public.reject_transfer_proof(uuid, text) to authenticated;
