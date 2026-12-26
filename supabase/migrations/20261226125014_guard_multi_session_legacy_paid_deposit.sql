-- Forward-only: prevent legacy paid project markers from bypassing grouped session receipts.
-- Existing payments, cards, grants, and historical records are not changed.
CREATE OR REPLACE FUNCTION public.update_project_deposit(p_project_id uuid, p_deposit_amount numeric, p_deposit_status deposit_status, p_currency text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_previous public.deposit_status;
  v_client   uuid;
  v_artist   uuid;
  v_previous_amount numeric;
  v_previous_currency text;
begin
  perform crm_private.require_role('owner');

  if p_deposit_amount is not null and p_deposit_amount < 0 then
    raise exception 'deposit amount may not be negative' using errcode = '22023';
  end if;

  if p_deposit_status in ('requested', 'paid')
     and (p_deposit_amount is null or p_deposit_amount <= 0) then
    raise exception 'a requested or paid deposit requires a positive amount'
      using errcode = '22023';
  end if;

  if p_currency is not null and p_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency must be a three-letter ISO code' using errcode = '22023';
  end if;

  select p.deposit_status, p.client_id, p.artist_id, p.deposit_amount, p.currency
  into v_previous, v_client, v_artist, v_previous_amount, v_previous_currency
  from public.projects p
  where p.id = p_project_id
  for update;

  if v_client is null then
    raise exception 'project % does not exist', p_project_id using errcode = '23503';
  end if;

  -- A project marker is not a payment transaction. Keep legacy status and
  -- historical workflows, but never fabricate separate cards for a current
  -- multi-session payment. The real grouped receipt establishes allocations
  -- and one ledger credit before the existing card sync runs.
  if p_deposit_status = 'paid' and (
    v_previous is distinct from p_deposit_status
    or v_previous_amount is distinct from p_deposit_amount
    or v_previous_currency is distinct from coalesce(p_currency, v_previous_currency)
  ) then
    -- The locked project prevents new FK members from committing. Lock all
    -- existing session rows against edits (including moving/reconfirming a
    -- previously cancelled date). NOWAIT avoids lock inversion against the
    -- canonical grouped receipt, which locks sessions before the project.
    -- A concurrent edit/receipt must finish before the caller can retry.
    perform s.id from public.sessions s
      where s.project_id = p_project_id
      order by s.id for share nowait;
    if (select count(*) from public.sessions s
        where s.project_id = p_project_id and s.artist_id = v_artist
          and s.client_id = v_client
          and s.appointment_type = 'tattoo_session'
          and s.status = 'confirmed' and s.start_at > clock_timestamp()) >= 2 then
      raise exception 'use one grouped session deposit receipt for multiple confirmed future tattoo sessions'
        using errcode = '23514';
    end if;
  end if;

  update public.projects p
  set deposit_amount = p_deposit_amount,
      deposit_status = p_deposit_status,
      currency = coalesce(p_currency, p.currency)
  where p.id = p_project_id;

  -- The amount itself is finance data and is deliberately not copied into the
  -- audit trail; the state change and the actor are what the log records.
  perform crm_private.log_activity(
    'project.deposit_updated', 'owner', auth.uid(), v_client, null, p_project_id,
    null, null, null, null, null,
    jsonb_build_object('from_status', v_previous, 'to_status', p_deposit_status)
  );

  return jsonb_build_object('project_id', p_project_id, 'deposit_status', p_deposit_status);
end;
$function$;
