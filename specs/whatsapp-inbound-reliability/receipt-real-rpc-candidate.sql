-- Disposable installed-schema proof, not a migration.
-- Test only on a clean isolated CRM base with synthetic fixtures.
create table wa_candidate.real_routes (
  route_id uuid primary key references wa_candidate.routes,
  integration_id uuid not null unique references public.artist_integrations
);
alter table wa_candidate.real_routes enable row level security;
revoke all on wa_candidate.real_routes from public,wa_candidate_backend,wa_candidate_artist;
-- Only ordinary inbound text and audio are deliberately supported here.
-- Booking capabilities, history, echoes, other message types remain quarantined.
create function wa_candidate.process_real(r uuid, i bigint, f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private as $$
declare e jsonb; a uuid; k text; contact text; event_id text; kind text; body_text text;
  media text; ts timestamptz; ack jsonb; media_ack jsonb; saved public.communication_messages%rowtype;
  saved_contact text; outcome text:='quarantine'; aid uuid;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode='42501';
  end if;
  select artist_id into aid from wa_candidate.routes where route_id=r and enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  select x.artist_id,x.integration_key into a,k
    from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id
    where b.route_id=r and x.artist_id=aid and x.integration_type='whatsapp'
      and x.provider='meta_cloud_api' and x.is_enabled for share of x,b;
  if not found then raise exception 'integration unavailable' using errcode='42501'; end if;
  select payload into e from wa_candidate.receipts
    where route_id=r and id=i and generation=f and state='leased'
      and lease_until>clock_timestamp() and retain_until>clock_timestamp() for update;
  if not found then raise exception 'stale claim' using errcode='40001'; end if;
  contact:=e->>'from'; event_id:=e->>'id'; kind:=e->>'type';
  if jsonb_typeof(e->'timestamp')='string' and e->>'timestamp' ~ '^[0-9]{1,10}$' then
    ts:=to_timestamp((e->>'timestamp')::bigint);
  end if;
  if kind='text' and jsonb_typeof(e->'text'->'body')='string' then body_text:=e->'text'->>'body'; end if;
  if kind='audio' and jsonb_typeof(e->'audio'->'id')='string' then media:=e->'audio'->>'id'; end if;
  if jsonb_typeof(e->'from')='string' and contact ~ '^[0-9]{6,20}$'
     and jsonb_typeof(e->'id')='string' and event_id ~ '^[A-Za-z0-9_=./-]{8,255}$'
     and ts is not null and ts<=now()+interval '5 minutes'
     and ((kind='text' and char_length(btrim(body_text)) between 1 and 4096)
       or (kind='audio' and media ~ '^[0-9]{5,32}$')) then
    -- Existing canonical RPC can accept duplicate IDs with different body/time.
    -- Reconcile against persisted record within a subtransaction; a conflict
    -- must not modify the conversation's latest timestamps or other side effects.
    begin
      ack:=public.record_whatsapp_inbound_message(a,k,contact,event_id,ts,kind,body_text);
      if jsonb_typeof(ack->'changed') is distinct from 'boolean'
         or coalesce(ack->>'message_id','') !~ '^[0-9a-f-]{36}$'
         or coalesce(ack->>'conversation_id','') !~ '^[0-9a-f-]{36}$' then
        raise exception 'ambiguous receipt' using errcode='40001';
      end if;
      select m.* into saved from public.communication_messages m
        where m.id=(ack->>'message_id')::uuid and m.conversation_id=(ack->>'conversation_id')::uuid
          and m.artist_id=a and m.channel='whatsapp' and m.provider_message_id=event_id
          and m.direction='inbound' and m.origin='contact';
      if not found then raise exception 'missing committed message' using errcode='40001'; end if;
      select c.external_contact_id into saved_contact from public.communication_conversations c
        where c.id=saved.conversation_id and c.artist_id=a and c.channel='whatsapp' and c.integration_key=k;
      if not found then raise exception 'missing committed conversation' using errcode='40001'; end if;
      if saved_contact is distinct from contact or saved.message_type is distinct from kind
         or saved.provider_timestamp is distinct from ts
         or (kind='text' and saved.body is distinct from btrim(body_text)) then
        raise exception 'conflicting event' using errcode='23514';
      end if;
      if kind='audio' then
        media_ack:=public.service_queue_whatsapp_audio_transcription(a,k,event_id,media);
        if media_ack->'queued' is distinct from 'true'::jsonb then
          raise exception 'ambiguous media receipt' using errcode='40001';
        end if;
      end if;
      outcome:='committed';
    exception when check_violation then
      -- The real CRM write and conversation upsert are rolled back before
      -- quarantining the signed item. Do not catch unexpected/transient errors.
      outcome:='quarantine';
    end;
  end if;
  if not wa_candidate.finish(r,i,f,outcome) then
    raise exception 'claim expired before commit' using errcode='40001';
  end if;
  return outcome;
end $$;
revoke all on function wa_candidate.process_real(uuid,bigint,bigint) from public,wa_candidate_artist;
grant execute on function wa_candidate.process_real(uuid,bigint,bigint) to wa_candidate_backend;
