-- DRAFT outside migrations. A provenance fact only, NOT permission to close.
-- Do not mount until independently reviewed and actual isolated SQL validation.
-- Never filter out raw unproven turns before checking adjacency. Even a reaction,
-- attachment, unsent outbound, later message or indistinguishable timestamp
-- blocks this strict suffix. No identifiers or text in the returned fact.
set local lock_timeout = '2s';
set local statement_timeout = '15s';

create function crm_private.clef_terminal_pair_proven(
  p_message_id uuid, p_occurred_at timestamptz, p_client_id uuid, p_artist_id uuid,
  p_conversation_id uuid, p_channel text, p_integration_key text
) returns boolean
language sql stable security definer set search_path=pg_catalog, public, crm_private
as $$
  with recent as (
    select p.id,p.artist_id,p.channel::text as channel,p.direction,p.origin,p.status,p.message_type,
      coalesce(p.provider_timestamp,p.created_at) as at,p.provider_message_id,
      char_length(p.body) as chars,btrim(coalesce(p.body,''))<>'' as readable
    from public.communication_messages p
    where p.conversation_id=p_conversation_id
    order by coalesce(p.provider_timestamp,p.created_at) desc,p.id desc
    limit 3
  ), numbered as (
    select r.*,row_number() over(order by r.at desc,r.id desc) as rn,e.account_fingerprint
    from recent r left join crm_private.communication_account_evidence e
      on e.message_id=r.id and e.provider_message_id=r.provider_message_id
      and e.integration_key=p_integration_key and e.client_id=p_client_id
      and e.artist_id=p_artist_id and e.conversation_id=p_conversation_id
      and e.channel=p_channel
  )
  select coalesce((
    select a.id=p_message_id and a.at=p_occurred_at
      and a.direction='inbound' and a.origin='contact' and a.message_type='text'
      and a.readable and a.chars between 1 and 2000
      and b.direction='outbound' and b.origin in ('crm','provider_app')
      and b.status in ('sent','delivered','read') and b.message_type='text'
      and b.readable and b.chars between 1 and 600
      and a.artist_id=p_artist_id and b.artist_id=p_artist_id
      and a.channel=p_channel and b.channel=p_channel
      and a.account_fingerprint is not null and a.account_fingerprint=b.account_fingerprint
      and a.at>b.at and (z.rn is null or z.at<b.at)
      and exists(select 1 from public.communication_conversations c
        where c.id=p_conversation_id and c.artist_id=p_artist_id and c.client_id=p_client_id
          and c.channel::text=p_channel and c.integration_key=p_integration_key)
    from numbered a join numbered b on b.rn=2
    left join numbered z on z.rn=3 where a.rn=1
  ),false);
$$;
revoke all on function crm_private.clef_terminal_pair_proven(uuid,timestamptz,uuid,uuid,uuid,text,text)
  from public, anon, authenticated, service_role;

-- Exact existing reservation body/signature/ACL; only additive boolean at return.
create or replace function public.service_reserve_clef_reply_shadow(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  -- ceil(65536 published context tokens * 21818 per million).
  v_neurons constant integer := 1430;
  v_pilot crm_private.clef_reply_shadow_admission;
  v_lease_until timestamptz;
  v_window integer;
  v_event record;
  v_paid_scope crm_private.clef_reply_shadow_residual_admission;
  v_relationship text;
  v_hash text;
  v_day timestamptz;
  v_month timestamptz;
  v_turns jsonb;
  v_complete boolean;
  v_deposit_outstanding boolean;
  v_pending_booking boolean;
  v_open_follow_up boolean;
  v_proven boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  -- A fixed snapshot would not see what committed while this one waited.
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status', 'off');
  end if;

  -- One reservation at a time, so no limit can be overrun. Nothing is read for
  -- the decision before the locks: the admissions and the job are then held
  -- until commit, so a change or a disable either is already visible here or
  -- waits for this reservation.
  perform pg_advisory_xact_lock(hashtextextended('crm-clef-reply-shadow-budget', 0));
  perform 1 from crm_private.conversation_reply_evidence_admission for share;
  perform 1 from crm_private.clef_reply_shadow_admission for share;
  select j.lease_until into v_lease_until from public.crm_agent_jobs j where j.id = p_job_id for share;
  select * into v_pilot from crm_private.clef_reply_shadow_pilot();
  if not found then
    return jsonb_build_object('status', 'off');
  end if;
  select * into v_event from crm_private.clef_reply_shadow_event(p_job_id, p_lease_token);
  if not found then
    return jsonb_build_object('status', 'ineligible');
  end if;
  -- A distinct bounded paid v4.1 identity: enforce the owner scope and
  -- lifetime ceiling here, even if a service caller uses the regular RPC.
  if v_pilot.budget_identity = 'clef2-v41-owner-20261230' then
    if v_pilot.expires_at > v_pilot.admitted_at + interval '48 hours'
      or v_pilot.daily_call_limit not between 1 and 3
      or v_pilot.daily_neuron_limit not between 1430 and 4290
      or v_pilot.monthly_call_limit not between 1 and 12
      or v_pilot.monthly_neuron_limit not between 1430 and 17160 then
      return jsonb_build_object('status', 'off');
    end if;
    select * into v_paid_scope from crm_private.clef_reply_shadow_residual_admission where singleton for share;
    if not found or v_paid_scope.enabled or v_paid_scope.first_enabled_at is null
      or v_paid_scope.channel is distinct from 'whatsapp'
      or not exists(select 1 from public.artists a where a.id=v_paid_scope.artist_id and a.slug='vladimir' and a.is_active)
      or v_paid_scope.artist_id is distinct from v_event.job_artist_id
      or v_paid_scope.integration_key is distinct from v_event.integration_key
      or v_paid_scope.channel is distinct from v_event.channel then
      return jsonb_build_object('status', 'out_of_scope');
    end if;
    if (select count(*) from crm_private.clef_reply_shadow_budget_ledger
        where budget_identity='clef2-v41-owner-20261230') >= 6 then
      return jsonb_build_object('status', 'budget');
    end if;
  end if;
  v_hash := encode(sha256(convert_to(v_event.message_id::text, 'UTF8')), 'hex');
  if exists (select 1 from crm_private.clef_reply_shadow_budget_ledger l where l.event_hash = v_hash)
    or exists (select 1 from crm_private.clef_reply_shadow_evidence e where e.message_id = v_event.message_id) then
    return jsonb_build_object('status', 'replayed');
  end if;
  v_day := date_trunc('day', clock_timestamp() at time zone 'utc') at time zone 'utc';
  v_month := date_trunc('month', clock_timestamp() at time zone 'utc') at time zone 'utc';
  -- Counted across budget names: renaming a budget does not refill it.
  if exists (
    select 1 from (
      select count(*) filter (where l.reserved_at >= v_day) as day_calls,
        coalesce(sum(l.neurons) filter (where l.reserved_at >= v_day), 0) as day_neurons,
        count(*) as month_calls, coalesce(sum(l.neurons), 0) as month_neurons
      from crm_private.clef_reply_shadow_budget_ledger l where l.reserved_at >= v_month
    ) used
    where used.day_calls + 1 > v_pilot.daily_call_limit
      or used.day_neurons + v_neurons > v_pilot.daily_neuron_limit
      or used.month_calls + 1 > v_pilot.monthly_call_limit
      or used.month_neurons + v_neurons > v_pilot.monthly_neuron_limit
  ) then
    return jsonb_build_object('status', 'budget');
  end if;

  select t.turns, t.complete, t.current_proven into v_turns, v_complete, v_proven
  from crm_private.clef_reply_turns(v_event.message_id, v_event.occurred_at, v_event.job_client_id,
    v_event.job_artist_id, v_event.conversation_id, v_event.channel, v_event.integration_key) t;

  -- Open obligations on record. Facts only: no amounts, dates or identifiers.
  v_deposit_outstanding := exists (select 1 from public.projects p
      where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id
        and p.deposit_status = 'requested' and p.status not in ('completed', 'cancelled'))
    or exists (select 1 from public.payment_requests r
      where r.client_id = v_event.job_client_id and r.artist_id = v_event.job_artist_id
        and r.status in ('pending', 'partially_paid')
        and (r.expires_at is null or r.expires_at > clock_timestamp()))
    or exists (select 1 from public.enquiries q
      where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id
        and q.status = 'deposit_requested' and q.archived_at is null);
  v_pending_booking := exists (select 1 from public.sessions s
    where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
      and s.status in ('draft', 'proposed') and s.cancelled_at is null
      and s.start_at > clock_timestamp());
  v_open_follow_up := exists (select 1 from public.follow_ups f
    where f.artist_id = v_event.job_artist_id and f.status = 'open'
      and (f.client_id = v_event.job_client_id
        or f.enquiry_id in (select q.id from public.enquiries q
          where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id)
        or f.project_id in (select p.id from public.projects p
          where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id)));

  -- Stated only when the records show it, and only for a message proven to an
  -- account and tuple; anything between is unknown.
  v_relationship := case
    when not v_proven then 'unknown'
    when exists (select 1 from public.projects p
        where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id)
      or exists (select 1 from public.sessions s
        where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id)
      then 'known_client'
    when exists (select 1 from public.enquiries q
        where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id
          and q.status not in ('declined', 'converted', 'closed') and q.archived_at is null)
      then 'existing_enquiry'
    when not exists (select 1 from public.communication_messages o
          join public.communication_conversations v on v.id = o.conversation_id
          where v.client_id = v_event.job_client_id and o.artist_id = v_event.job_artist_id
            and o.direction = 'outbound')
      and not exists (select 1 from public.email_messages e
          where e.client_id = v_event.job_client_id and e.artist_id = v_event.job_artist_id)
      and not exists (select 1 from crm_private.gmail_thread_contexts g
          where g.client_id = v_event.job_client_id and g.artist_id = v_event.job_artist_id)
      and not exists (select 1 from public.enquiries q
          where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id)
      then 'new_contact'
    else 'unknown' end;

  -- How long the caller may still wait before dispatching: never past the
  -- lease or the pilot's expiry. A disable after commit cannot recall a call.
  v_window := least(2000, floor(extract(epoch from
    (least(v_pilot.expires_at, v_lease_until) - clock_timestamp())) * 1000))::integer;
  if v_window <= 0 then
    return jsonb_build_object('status', 'off');
  end if;

  -- Spent before the provider is called and never returned.
  insert into crm_private.clef_reply_shadow_budget_ledger (event_hash, budget_identity, neurons)
  values (v_hash, v_pilot.budget_identity, v_neurons);
  insert into crm_private.clef_reply_shadow_evidence (
    message_id, job_id, artist_id, client_id, conversation_id, channel, integration_key,
    writer_since, writer_admitted_at, shadow_admitted_at, context_watermark, lease_token, relationship,
    context_complete
  ) values (
    v_event.message_id, p_job_id, v_event.job_artist_id, v_event.job_client_id, v_event.conversation_id,
    v_event.channel, v_event.integration_key, v_event.writer_since, v_event.writer_admitted_at,
    v_event.shadow_admitted_at, v_event.context_watermark, p_lease_token, v_relationship, v_complete
  );

  -- Text of this conversation only, no names or identifiers.
  return jsonb_build_object(
    'status', 'reserved',
    'message_id', v_event.message_id,
    'relationship', v_relationship,
    'context_complete', v_complete,
    'terminal_pair_proven', crm_private.clef_terminal_pair_proven(v_event.message_id, v_event.occurred_at,
      v_event.job_client_id, v_event.job_artist_id, v_event.conversation_id, v_event.channel, v_event.integration_key),
    'dispatch_within_ms', v_window,
    'has_upcoming_booking', exists (select 1 from public.sessions s
      where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
        and s.cancelled_at is null and s.start_at > clock_timestamp()),
    'has_confirmed_booking', exists (select 1 from public.sessions s
      where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
        and s.status = 'confirmed' and s.cancelled_at is null and s.start_at > clock_timestamp()),
    'deposit_outstanding', v_deposit_outstanding,
    'has_pending_booking', v_pending_booking,
    'has_open_follow_up', v_open_follow_up,
    'turns', v_turns
  );
end;
$$;

