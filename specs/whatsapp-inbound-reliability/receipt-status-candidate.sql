-- Synthetic installed-schema proof. Do not deploy.
-- Delivery status must be reconciled with an outbound message in the exact
-- current artist/channel/integration. Missing pre-ACK status remains retryable.
create function wa_candidate.process_status(r uuid,v bigint,i bigint,f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private as $$
declare e jsonb; p jsonb; a uuid; k text; mid text; state text; ts timestamptz;
  msg uuid; ack jsonb; actual text; outcome text:='quarantine';
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  e:=wa_candidate.open_sealed(r,v,i,f);
  if e->>'kind' is distinct from 'delivery_status_v1' or not exists(
    select 1 from wa_candidate.receipts q where q.id=i and q.parent_id::text=e->>'parent'
      and q.route_id=r and q.route_version=v
  ) then raise exception 'invalid status receipt' using errcode='22023'; end if;
  p:=e->'item'; mid:=p->>'id'; state:=p->>'status';
  if jsonb_typeof(p->'timestamp')='string' and p->>'timestamp' ~ '^[0-9]{9,11}$' then
    ts:=to_timestamp((p->>'timestamp')::bigint);
  end if;
  select x.artist_id,x.integration_key into strict a,k
    from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id where b.route_id=r;
  if jsonb_typeof(p->'id')='string' and mid ~ '^[A-Za-z0-9_=./-]{8,255}$'
    and jsonb_typeof(p->'status')='string' and state in ('sent','delivered','read','failed')
    and ts>to_timestamp(0) and ts<=now()+interval '5 minutes' then
    -- Same advisory lock as the installed WhatsApp status/send-ACK RPCs.
    -- Acquire before touching a canonical message, avoiding reversed locks.
    perform pg_advisory_xact_lock(hashtextextended(a::text||':'||mid,0));
    select m.id into msg from public.communication_messages m
      join public.communication_conversations c on c.id=m.conversation_id
      where m.artist_id=a and m.channel='whatsapp' and m.provider_message_id=mid
        and m.direction='outbound' and c.artist_id=a and c.channel='whatsapp'
        and c.integration_key=k for update of m;
    if not found then
      -- Missing status target is not success. Keep receipt for bounded retry.
      -- An existing inbound or differently routed target is a conflict.
      if not exists(select 1 from public.communication_messages m
        where m.artist_id=a and m.channel='whatsapp' and m.provider_message_id=mid) then
        if not wa_candidate.finish(r,i,f,'retry') then raise exception 'stale claim' using errcode='40001'; end if;
        return 'retry';
      end if;
    else
      ack:=public.record_whatsapp_message_status(a,k,mid,state,ts);
      select m.status::text into actual from public.communication_messages m where m.id=msg;
      if jsonb_typeof(ack->'changed') is distinct from 'boolean'
        or ack->>'status' is distinct from actual
        or actual not in ('sent','delivered','read','failed','queued')
        or ((ack->>'changed')::boolean and ack->>'message_id' is distinct from msg::text) then
        raise exception 'ambiguous status receipt' using errcode='40001';
      end if;
      outcome:='committed';
    end if;
  end if;
  if not wa_candidate.finish(r,i,f,outcome) then raise exception 'stale claim' using errcode='40001'; end if;
  return outcome;
end $$;
create or replace function wa_candidate.dispatch(r uuid,v bigint,i bigint,f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare e jsonb;
begin
  e:=wa_candidate.open_sealed(r,v,i,f);
  if e->>'kind'='signed_change_v1' then return wa_candidate.split_change(r,v,i,f); end if;
  if e->>'kind'='delivery_status_v1' then return wa_candidate.process_status(r,v,i,f); end if;
  return wa_candidate.sealed_process(r,v,i,f);
end $$;
revoke all on function wa_candidate.process_status(uuid,bigint,bigint,bigint)
 from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
