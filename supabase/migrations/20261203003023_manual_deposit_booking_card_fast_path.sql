-- Candidate only: validate on disposable CI before migration promotion.
-- Fixes #1417 and accelerates the initial atomic manual-deposit card.
-- No data backfill, provider calls, new privileges, or cron change.

CREATE OR REPLACE FUNCTION public.record_session_receipt(p_session_id uuid, p_request_id uuid, p_purpose text, p_amount numeric, p_method text, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_session public.sessions%rowtype;
  v_project public.projects%rowtype;
  v_request public.payment_requests%rowtype;
  v_existing public.payment_transactions%rowtype;
  v_open_ids uuid[];
  v_open_balance numeric;
  v_finance jsonb;
  v_receipt jsonb;
  v_due numeric;
  v_paid numeric;
  v_when timestamptz := coalesce(p_occurred_at, now());
  v_note text := 'session_receipt_' || p_method;
  v_status public.payment_status;
  v_invoice_id uuid;
  v_fresh_deposit_card boolean := false;
begin
  if p_request_id is null or p_purpose is null or p_purpose not in ('deposit','session_balance')
     or p_method is null or p_method not in ('cash','bank_transfer','card','studio_direct','other')
     or p_amount is null or not (p_amount between 0.01 and 100000)
     or p_amount <> round(p_amount, 2) or not isfinite(v_when) or v_when > clock_timestamp() then
    raise exception 'invalid receipt details' using errcode = '22023';
  end if;
  select * into v_session from public.sessions where id = p_session_id for update;
  if not found then
    raise exception 'appointment does not exist' using errcode = '23503';
  end if;
  perform crm_private.require_artist_access(v_session.artist_id, 'manage_finance');
  perform crm_private.require_active_artist(v_session.artist_id);
  select * into v_project from public.projects
  where id = v_session.project_id and artist_id = v_session.artist_id for update;
  if not found or v_project.client_id is distinct from v_session.client_id
     or v_project.currency is distinct from v_session.currency then
    raise exception 'a receipt requires an appointment linked to its client and project' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('session-receipt:' || p_request_id::text, 0));
  select * into v_existing from public.payment_transactions where idempotency_key = p_request_id;
  if found then
    select * into v_request from public.payment_requests where id = v_existing.payment_request_id;
    if v_request.artist_id is distinct from v_session.artist_id
       or v_request.session_id is distinct from p_session_id
       or v_request.purpose::text is distinct from p_purpose
       or v_existing.transaction_type <> 'manual_payment' or v_existing.direction <> 'credit'
       or v_existing.status <> 'succeeded' or v_existing.amount <> p_amount
       or v_existing.safe_note_code is distinct from v_note
       or (p_occurred_at is not null and v_existing.occurred_at is distinct from p_occurred_at) then
      raise exception 'receipt id was reused with different terms' using errcode = '22023';
    end if;
    return jsonb_build_object('payment_request_id', v_request.id, 'payment_transaction_id', v_existing.id,
      'amount', v_existing.amount, 'currency', v_existing.currency, 'confirmed', true,
      'payment_status', v_session.payment_status, 'replayed', true);
  end if;

  select * into v_request from public.payment_requests where idempotency_key = p_request_id;
  if found then
    select * into v_existing from public.payment_transactions
    where payment_request_id = v_request.id and transaction_type = 'manual_payment'
      and direction = 'credit' and status = 'succeeded' and safe_note_code = 'crm_invoice_payment';
    if p_purpose <> 'session_balance' or v_request.invoice_id is null
       or v_request.artist_id <> v_session.artist_id or v_request.project_id is distinct from v_session.project_id
       or v_request.payment_method_code is distinct from p_method
       or v_request.amount <> p_amount or v_existing.id is null
       or not exists (select 1 from public.invoice_line_items where invoice_id = v_request.invoice_id and session_id = p_session_id)
       or exists (select 1 from public.invoice_line_items where invoice_id = v_request.invoice_id and session_id is distinct from p_session_id)
       or (p_occurred_at is not null and v_existing.occurred_at is distinct from p_occurred_at) then
      raise exception 'receipt id was reused with different terms' using errcode = '22023';
    end if;
    return jsonb_build_object('payment_request_id', v_request.id, 'payment_transaction_id', v_existing.id,
      'amount', v_existing.amount, 'currency', v_existing.currency, 'confirmed', true,
      'payment_status', v_session.payment_status, 'replayed', true);
  end if;

  if v_project.archived_at is not null or v_project.status = 'cancelled'
     or v_session.appointment_type not in ('tattoo_session','touch_up')
     or v_session.status not in ('proposed','confirmed','completed')
     or (p_purpose = 'session_balance'
       and (v_session.start_at > now() or v_session.status = 'proposed')) then
    raise exception 'appointment cannot receive this payment' using errcode = '22023';
  end if;
  if v_session.payment_status = 'refunded'
     or (p_purpose = 'session_balance' and v_session.payment_status = 'paid') then
    raise exception 'this appointment already has a terminal payment status' using errcode = '23514';
  end if;

  v_finance := crm_private.visit_session_finance(p_session_id);
  -- Capture the pre-receipt facts while the session/project locks are held.
  -- A backdated historical receipt must not become a new customer message.
  v_fresh_deposit_card := p_purpose = 'deposit'
    and v_session.appointment_type = 'tattoo_session'
    and v_session.status = 'confirmed'
    and v_session.start_at > clock_timestamp()
    and v_when >= now() - interval '10 minutes'
    and v_session.payment_status::text not in ('deposit_paid','part_paid','paid','refunded')
    and coalesce((v_finance->>'deposit_paid')::numeric,0) = 0
    and coalesce(v_finance->'warnings','[]'::jsonb) = '[]'::jsonb
    and not exists (
      select 1 from crm_private.booking_cards b where b.session_id = p_session_id
    );
  if p_purpose = 'session_balance' then
    if (v_finance -> 'warnings') - 'unallocated_deposit' <> '[]'::jsonb then
      raise exception 'existing invoices or payment conflicts need review before recording this receipt'
        using errcode = '23514';
    end if;
    v_due := coalesce((v_finance ->> 'due')::numeric,
      v_session.price - (v_finance ->> 'deposit_paid')::numeric - (v_finance ->> 'invoiced_paid')::numeric);
    v_invoice_id := (v_finance ->> 'payable_invoice_id')::uuid;
    if (v_finance ->> 'session_invoice_count')::integer > 0 and v_invoice_id is null then
      raise exception 'existing invoices need review before recording this receipt' using errcode = '23514';
    end if;
    if v_due is null or p_amount > v_due then
      raise exception 'the amount received is more than the remaining balance or the session price is missing'
        using errcode = '23514';
    end if;
  end if;

  if p_purpose = 'deposit' and exists (
    select 1 from public.session_deposit_group_members m where m.session_id = p_session_id and m.released_at is null
  ) then
    raise exception 'record this receipt on the existing grouped deposit request' using errcode = '23514';
  end if;
  if v_invoice_id is not null then
    v_receipt := public.record_invoice_payment(v_invoice_id, p_request_id, p_amount, v_when, p_method, null);
  else
    select array_agg(r.id order by r.id) into v_open_ids
    from public.payment_requests r
    where r.session_id = p_session_id and r.purpose::text = p_purpose
      and r.currency = v_session.currency and r.invoice_id is null
      and r.status in ('pending','partially_paid')
      and (r.purpose <> 'deposit' or r.expires_at is null or r.expires_at > now());
    if cardinality(v_open_ids) > 1 then
      raise exception 'choose the exact existing payment request before recording the receipt' using errcode = '23514';
    elsif cardinality(v_open_ids) = 1 then
      select * into v_request from public.payment_requests where id = v_open_ids[1] for update;
      v_open_balance := v_request.amount - crm_private.payment_request_net_paid(v_request.id);
      if v_request.status not in ('pending','partially_paid') or p_amount > v_open_balance then
        raise exception 'the amount received is more than the remaining balance on the existing request' using errcode = '23514';
      end if;
    else
      if p_purpose = 'deposit' and v_session.price is not null
         and p_amount + (v_finance ->> 'deposit_paid')::numeric + (v_finance ->> 'invoiced_paid')::numeric > v_session.price then
        raise exception 'the amount received is more than the remaining balance' using errcode = '23514';
      end if;
      insert into public.payment_requests (
        idempotency_key, artist_id, client_id, project_id, session_id, purpose,
        amount, currency, policy_snapshot, payment_method_code, created_by
      ) values (
        md5(p_request_id::text || ':session-receipt-request')::uuid, v_session.artist_id,
        v_session.client_id, v_session.project_id, v_session.id, p_purpose::public.payment_request_purpose,
        p_amount, v_session.currency, jsonb_build_object('origin','manual_session_receipt'), p_method, auth.uid()
      ) returning * into v_request;
    end if;

    v_receipt := public.record_manual_payment(v_request.id, p_request_id, p_amount, v_when, v_note);
  end if;
  v_finance := crm_private.visit_session_finance(p_session_id);
  v_due := (v_finance ->> 'due')::numeric;
  v_paid := (v_finance ->> 'deposit_paid')::numeric + (v_finance ->> 'invoiced_paid')::numeric;
  v_status := case
    when v_session.payment_status = 'paid' or v_due = 0 then 'paid'
    when v_session.payment_status = 'part_paid' or (v_paid > 0 and p_purpose = 'session_balance') then 'part_paid'
    when v_paid > 0 then 'deposit_paid'
    else v_session.payment_status
  end;
  update public.sessions set payment_status = v_status
  where id = p_session_id and payment_status is distinct from v_status;

  -- The generic payment trigger deliberately ignores manual receipt origins
  -- because the same route also records historical payments. For a first live
  -- deposit only, synchronize AFTER the ledger and session facts are final.
  -- Preserve the existing canonical eligibility, dedupe and dispatch guards.
  -- A notification error must not roll back the money receipt.
  if v_fresh_deposit_card
     and v_request.policy_snapshot->>'origin' = 'manual_session_receipt'
     and exists (
       select 1 from public.payment_requests r
       where r.id = v_request.id and r.session_id = p_session_id and r.status = 'paid'
     ) then
    begin
      perform crm_private.sync_booking_card(p_session_id);
    exception when others then
      raise warning 'live manual deposit booking card sync failed, sqlstate=%', sqlstate;
    end;
  end if;

  return v_receipt || jsonb_build_object('amount', p_amount, 'currency', v_session.currency,
    'confirmed', true, 'payment_status', v_status, 'outstanding', v_due,
    'balance_needs_review', jsonb_array_length(v_finance -> 'warnings') > 0);
end;
$function$;

CREATE OR REPLACE FUNCTION crm_private.delay_booking_card_outbox()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_card_id_text text;
  v_card_kind text;
  v_card_revision integer;
  v_session_id uuid;
  v_artist_id uuid;
  v_deposit_paid numeric;
  v_currency text;
  v_delay interval := interval '2 minutes';
begin
  if new.dedupe_key like 'email:booking_card:%'
     or new.dedupe_key like 'whatsapp:booking_card:%' then
    v_card_id_text := substring(
      new.dedupe_key
      from '^[^:]+:booking_card:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$'
    );

    if v_card_id_text is not null then
      select b.card_kind,b.revision,b.session_id,b.artist_id,b.deposit_paid,b.currency
        into v_card_kind,v_card_revision,v_session_id,v_artist_id,v_deposit_paid,v_currency
      from crm_private.booking_cards b
      where b.id = v_card_id_text::uuid;
    end if;

    if v_card_kind = 'consultation_booked' then
      v_delay := interval '10 seconds';
    elsif v_card_kind = 'tattoo_deposit_paid' and v_card_revision = 1
      and exists (
        select 1 from public.payment_requests r
        join public.payment_transactions t on t.payment_request_id = r.id
        where r.session_id = v_session_id and r.artist_id = v_artist_id
          and r.purpose = 'deposit' and r.status = 'paid'
          and r.policy_snapshot->>'origin' = 'manual_session_receipt'
          and r.amount = v_deposit_paid and r.currency = v_currency
          and t.artist_id = v_artist_id and t.currency = v_currency
          and t.transaction_type = 'manual_payment' and t.direction = 'credit'
          and t.status = 'succeeded' and t.amount = v_deposit_paid
          and t.created_at >= now() - interval '10 minutes'
          and t.occurred_at >= now() - interval '10 minutes'
          and t.occurred_at <= clock_timestamp()
      ) then
      -- First card backed by one newly committed direct manual deposit.
      -- Preserve 120 seconds for subsequent price/time revisions, non-atomic
      -- edits and unknown/malformed card identifiers.
      v_delay := interval '10 seconds';
    end if;

    new.next_attempt_at := greatest(
      coalesce(new.next_attempt_at, now()),
      now() + v_delay
    );
  end if;

  return new;
end;
$function$;

