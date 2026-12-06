-- Draft: one received transfer, explicit session allocations, canonical ledger.
-- Preserve all policy-created groups. Manual receipts are not payment requests
-- sent to a provider, and must not claim a policy version they did not use.
ALTER TABLE public.session_deposit_groups
  ADD COLUMN allocation_source text NOT NULL DEFAULT 'policy',
  ALTER COLUMN policy_id DROP NOT NULL,
  ALTER COLUMN policy_version DROP NOT NULL,
  ADD CONSTRAINT session_deposit_groups_allocation_source_check CHECK (
    (allocation_source='policy' AND policy_id IS NOT NULL AND policy_version IS NOT NULL)
    OR (allocation_source='manual_receipt' AND policy_id IS NULL AND policy_version IS NULL)
  );

CREATE OR REPLACE FUNCTION public.record_grouped_session_deposit_receipt(
  p_request_id uuid,
  p_allocations jsonb,
  p_amount numeric,
  p_method text,
  p_occurred_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, crm_private
AS $function$
DECLARE
  v_ids uuid[];
  v_normalized jsonb;
  v_sum numeric;
  v_first public.sessions%rowtype;
  v_session public.sessions%rowtype;
  v_project public.projects%rowtype;
  v_group public.session_deposit_groups%rowtype;
  v_request public.payment_requests%rowtype;
  v_transaction public.payment_transactions%rowtype;
  v_member record;
  v_finance jsonb;
  v_receipt jsonb;
  v_when timestamptz := coalesce(p_occurred_at,now());
  v_note text := 'grouped_session_receipt_' || p_method;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_request_id IS NULL
     OR p_method IS NULL OR p_method NOT IN ('cash','bank_transfer','card','studio_direct','other')
     OR p_amount IS NULL OR NOT (p_amount BETWEEN 0.01 AND 100000)
     OR p_amount<>round(p_amount,2) OR NOT isfinite(v_when) OR v_when>clock_timestamp()
     OR jsonb_typeof(p_allocations) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid grouped receipt details' USING errcode='22023';
  END IF;
  IF jsonb_array_length(p_allocations) NOT BETWEEN 2 AND 12 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_allocations) a
    WHERE jsonb_typeof(a) IS DISTINCT FROM 'object'
      OR jsonb_typeof(a->'session_id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(a->'amount') IS DISTINCT FROM 'number'
  ) THEN
    RAISE EXCEPTION 'provide 2 to 12 explicit session allocations' USING errcode='22023';
  END IF;

  SELECT array_agg(x.session_id ORDER BY x.session_id),
         jsonb_agg(jsonb_build_object('session_id',x.session_id,'amount',round(x.amount,2)) ORDER BY x.session_id),
         sum(x.amount)
    INTO v_ids,v_normalized,v_sum
  FROM jsonb_to_recordset(p_allocations) x(session_id uuid,amount numeric)
  WHERE x.session_id IS NOT NULL AND x.amount BETWEEN 0.01 AND 100000 AND x.amount=round(x.amount,2);

  IF cardinality(v_ids) IS DISTINCT FROM jsonb_array_length(p_allocations)
     OR cardinality(v_ids) IS DISTINCT FROM (SELECT count(DISTINCT id)::int FROM unnest(v_ids) id)
     OR v_sum IS DISTINCT FROM p_amount THEN
    RAISE EXCEPTION 'distinct positive session allocations must add up to the received total' USING errcode='22023';
  END IF;

  -- This namespace is only used by this grouped operation. Canonical
  -- transaction-id locking remains in record_manual_payment after row locks.
  PERFORM pg_advisory_xact_lock(hashtextextended('grouped-manual-receipt:'||p_request_id::text,0));
  SELECT * INTO v_group FROM public.session_deposit_groups WHERE idempotency_key=p_request_id;
  IF FOUND THEN
    PERFORM crm_private.require_artist_access(v_group.artist_id,'manage_finance');
    SELECT * INTO v_request FROM public.payment_requests WHERE id=v_group.payment_request_id;
    SELECT * INTO v_transaction FROM public.payment_transactions WHERE idempotency_key=p_request_id;
    IF v_group.allocation_source<>'manual_receipt'
       OR v_request.policy_snapshot->'allocations' IS DISTINCT FROM v_normalized
       OR v_group.total_amount IS DISTINCT FROM p_amount
       OR v_request.payment_method_code IS DISTINCT FROM p_method
       OR v_transaction.payment_request_id IS DISTINCT FROM v_request.id
       OR v_transaction.transaction_type IS DISTINCT FROM 'manual_payment'
       OR v_transaction.direction IS DISTINCT FROM 'credit'
       OR v_transaction.status IS DISTINCT FROM 'succeeded'
       OR v_transaction.amount IS DISTINCT FROM p_amount
       OR v_transaction.safe_note_code IS DISTINCT FROM v_note
       OR (p_occurred_at IS NOT NULL AND v_transaction.occurred_at IS DISTINCT FROM p_occurred_at) THEN
      RAISE EXCEPTION 'grouped receipt id was reused with different terms' USING errcode='22023';
    END IF;
    RETURN jsonb_build_object('deposit_group_id',v_group.id,'payment_request_id',v_request.id,
      'payment_transaction_id',v_transaction.id,'amount',p_amount,'currency',v_group.currency,
      'session_count',v_group.session_count,'confirmed',true,'replayed',true);
  END IF;

  SELECT * INTO v_first FROM public.sessions WHERE id=v_ids[1];
  IF NOT FOUND THEN RAISE EXCEPTION 'appointment does not exist' USING errcode='23503'; END IF;
  PERFORM crm_private.require_artist_access(v_first.artist_id,'manage_finance');
  PERFORM crm_private.require_active_artist(v_first.artist_id);

  -- Match the existing receipt path: session locks before the project lock.
  -- UUID order matches the existing grouped payment-request path.
  FOR v_member IN SELECT * FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric) ORDER BY session_id LOOP
    SELECT * INTO v_session FROM public.sessions WHERE id=v_member.session_id FOR UPDATE;
    IF NOT FOUND OR v_session.artist_id IS DISTINCT FROM v_first.artist_id
       OR v_session.client_id IS DISTINCT FROM v_first.client_id
       OR v_session.project_id IS NULL OR v_session.project_id IS DISTINCT FROM v_first.project_id THEN
      RAISE EXCEPTION 'grouped receipts require one artist, client and project' USING errcode='22023';
    END IF;
  END LOOP;

  SELECT * INTO v_project FROM public.projects WHERE id=v_first.project_id AND artist_id=v_first.artist_id FOR UPDATE;
  IF NOT FOUND OR v_project.client_id IS DISTINCT FROM v_first.client_id
     OR v_project.archived_at IS NOT NULL OR v_project.status NOT IN ('draft','active','on_hold')
     OR v_project.currency IS DISTINCT FROM 'GBP'
     OR v_project.deposit_status IN ('refunded','forfeited') THEN
    RAISE EXCEPTION 'project cannot receive this grouped GBP deposit' USING errcode='22023';
  END IF;

  -- Never duplicate an unallocated project deposit or its outstanding request.
  IF EXISTS (
    SELECT 1 FROM public.payment_requests r
    WHERE r.project_id=v_project.id AND r.purpose='deposit' AND r.session_id IS NULL
      AND r.status IN ('pending','partially_paid','paid')
      AND NOT EXISTS (SELECT 1 FROM public.session_deposit_groups g WHERE g.payment_request_id=r.id)
  ) OR (v_project.deposit_status='paid' AND coalesce(v_project.deposit_amount,0)>
    coalesce((SELECT sum(r.amount) FROM public.payment_requests r
      WHERE r.project_id=v_project.id AND r.purpose='deposit' AND r.status='paid'
        AND r.currency='GBP'),0)) THEN
    RAISE EXCEPTION 'existing unallocated project deposit needs review' USING errcode='23514';
  END IF;

  FOR v_member IN SELECT * FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric) ORDER BY session_id LOOP
    SELECT * INTO v_session FROM public.sessions WHERE id=v_member.session_id;
    IF v_session.appointment_type<>'tattoo_session' OR v_session.status<>'confirmed'
       OR v_session.start_at<=clock_timestamp() OR v_session.price IS NULL
       OR v_session.currency IS DISTINCT FROM 'GBP' OR v_session.payment_status<>'unpaid'
       OR v_member.amount>v_session.price
       OR EXISTS (SELECT 1 FROM public.session_deposit_group_members m WHERE m.session_id=v_session.id AND m.released_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.payment_requests r WHERE r.session_id=v_session.id
          AND r.purpose='deposit' AND r.status IN ('pending','partially_paid','paid'))
       OR EXISTS (SELECT 1 FROM crm_private.booking_cards b WHERE b.session_id=v_session.id) THEN
      RAISE EXCEPTION 'appointment already covered, not eligible, or has no agreed price' USING errcode='23514';
    END IF;
    v_finance := crm_private.visit_session_finance(v_session.id);
    IF coalesce(v_finance->'warnings','[]'::jsonb)<>'[]'::jsonb
       OR coalesce((v_finance->>'deposit_paid')::numeric,0)<>0
       OR coalesce((v_finance->>'invoiced_paid')::numeric,0)<>0
       OR coalesce((v_finance->>'session_invoice_count')::int,0)<>0 THEN
      RAISE EXCEPTION 'existing session payment or invoice needs review' USING errcode='23514';
    END IF;
  END LOOP;

  -- The origin is the existing manual-session receipt family: it suppresses
  -- the legacy generic deposit email and direct payment trigger. The explicit
  -- scope and group allocation_source distinguish manual grouping from solo
  -- receipts and policy-generated requests. No provider or payment link.
  INSERT INTO public.payment_requests (
    idempotency_key,artist_id,client_id,project_id,purpose,amount,currency,
    policy_snapshot,payment_method_code,created_by
  ) VALUES (
    md5(p_request_id::text||':grouped-session-receipt-request')::uuid,
    v_first.artist_id,v_first.client_id,v_project.id,'deposit',p_amount,'GBP',
    jsonb_build_object('origin','manual_session_receipt','scope','grouped','allocations',v_normalized),
    p_method,auth.uid()
  ) RETURNING * INTO v_request;

  INSERT INTO public.session_deposit_groups (
    artist_id,client_id,project_id,payment_request_id,idempotency_key,currency,
    total_amount,session_count,allocation_source,created_by
  ) VALUES (
    v_first.artist_id,v_first.client_id,v_project.id,v_request.id,p_request_id,'GBP',
    p_amount,cardinality(v_ids),'manual_receipt',auth.uid()
  ) RETURNING * INTO v_group;

  INSERT INTO public.session_deposit_group_members(group_id,session_id,artist_id,amount,currency,duration_minutes)
  SELECT v_group.id,s.id,s.artist_id,x.amount,s.currency,
    ceil(extract(epoch FROM s.end_at-s.start_at)/60)::integer
  FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric)
  JOIN public.sessions s ON s.id=x.session_id;

  -- All members exist before the single immutable credit makes the request
  -- paid. Group-anchor creation can only happen after every member is ready.
  v_receipt := public.record_manual_payment(v_request.id,p_request_id,p_amount,v_when,v_note);

  FOR v_member IN SELECT * FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric) ORDER BY session_id LOOP
    UPDATE public.sessions SET payment_status=CASE WHEN price=v_member.amount THEN 'paid'::public.payment_status
      ELSE 'deposit_paid'::public.payment_status END
    WHERE id=v_member.session_id AND payment_status='unpaid';
    BEGIN
      PERFORM crm_private.sync_booking_card(v_member.session_id);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'grouped manual deposit booking-card sync failed, sqlstate=%',sqlstate;
    END;
  END LOOP;

  RETURN v_receipt || jsonb_build_object('deposit_group_id',v_group.id,
    'amount',p_amount,'currency','GBP','session_count',cardinality(v_ids),'confirmed',true);
END;
$function$;

REVOKE ALL ON FUNCTION public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  TO authenticated;

-- GPT adapter: derive Artist from the authenticated OAuth context, never the
-- caller. Lock the same receipt key and sessions in the same order as the
-- canonical finance operation, so transfer/replay cannot cross artist scope.
CREATE OR REPLACE FUNCTION public.gpt_record_grouped_session_deposit_receipt(
  p_request_id uuid, p_allocations jsonb, p_amount numeric, p_method text,
  p_occurred_at timestamptz DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
DECLARE
  v_ctx record;
  v_id uuid;
  v_artist uuid;
  v_existing_artist uuid;
BEGIN
  SELECT * INTO v_ctx FROM crm_private.require_gpt_domain_context('finance','manage_finance');
  IF p_request_id IS NULL OR jsonb_typeof(p_allocations) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid grouped receipt details' USING errcode='22023';
  END IF;
  IF jsonb_array_length(p_allocations) NOT BETWEEN 2 AND 12 THEN
    RAISE EXCEPTION 'provide 2 to 12 explicit session allocations' USING errcode='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('grouped-manual-receipt:'||p_request_id::text,0));
  SELECT g.artist_id INTO v_existing_artist FROM public.session_deposit_groups g
    WHERE g.idempotency_key=p_request_id;
  IF FOUND THEN
    PERFORM crm_private.require_gpt_record_artist(v_existing_artist,v_ctx.artist_id,'deposit group');
  END IF;
  FOR v_id IN SELECT DISTINCT a.session_id FROM jsonb_to_recordset(p_allocations) a(session_id uuid) ORDER BY 1 LOOP
    SELECT s.artist_id INTO v_artist FROM public.sessions s WHERE s.id=v_id FOR UPDATE;
    PERFORM crm_private.require_gpt_record_artist(v_artist,v_ctx.artist_id,'session');
  END LOOP;
  RETURN public.record_grouped_session_deposit_receipt(p_request_id,p_allocations,p_amount,p_method,p_occurred_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.gpt_record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gpt_record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  TO authenticated;
