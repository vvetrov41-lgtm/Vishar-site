-- Installed-schema disposable proof of the production-compatible auth seam.
-- NO production credentials, grant changes, migration or endpoint activation.
-- Supabase's verified backend role is necessary but not sufficient: each
-- receipt operation also requires the current route's separate capability.
create table wa_candidate.gateway_capabilities (
 route_id uuid not null references wa_candidate.authorities,
 route_version bigint not null,
 token_hash bytea not null check(octet_length(token_hash)=32),
 enabled boolean not null default true,
 primary key(route_id,route_version)
);
alter table wa_candidate.gateway_capabilities enable row level security;
revoke all on all tables in schema wa_candidate from public,anon,authenticated,service_role,
 wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
revoke all on all sequences in schema wa_candidate from public,anon,authenticated,service_role,
 wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
-- Remove the isolated direct-login grants before changing the internal helper.
revoke execute on function wa_candidate.capture_changes(uuid,bigint,text,text,jsonb),
 wa_candidate.sealed_claim(uuid,bigint),wa_candidate.dispatch(uuid,bigint,bigint,bigint)
 from wa_proof_route_v,wa_proof_route_k,public,anon,authenticated,service_role,wa_candidate_backend;

-- Internal-only route lock: all external entrypoints authorize the capability
-- first and keep these locks in the same database transaction.
create or replace function wa_candidate.authorize_route(r uuid,v bigint) returns void
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public as $$
begin
 perform 1 from wa_candidate.routes q where q.route_id=r and q.enabled for share;
 if not found then raise exception 'route unavailable' using errcode='42501'; end if;
 perform 1 from wa_candidate.authorities a where a.route_id=r and a.route_version=v for share;
 if not found then raise exception 'route unavailable' using errcode='42501'; end if;
 perform 1 from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id
 join wa_candidate.routes q on q.route_id=b.route_id where b.route_id=r and x.artist_id=q.artist_id
 and x.is_enabled and x.integration_type='whatsapp' and x.provider='meta_cloud_api' for share of b,x;
 if not found then raise exception 'route unavailable' using errcode='42501'; end if;
end $$;
-- Compare fixed-length 256-bit digests without early exit on mismatch.
create function wa_candidate.digest_equal(a bytea,b bytea) returns boolean
language plpgsql immutable strict set search_path=pg_catalog as $$
declare diff integer:=0; n integer;
begin
 if octet_length(a)<>32 or octet_length(b)<>32 then return false; end if;
 for n in 0..31 loop diff:=diff | (get_byte(a,n) # get_byte(b,n)); end loop;
 return diff=0;
end $$;
create function wa_candidate.gateway_authorize(r uuid,v bigint,token text) returns void
language plpgsql security definer set search_path=pg_catalog,wa_candidate,extensions,crm_private as $$
declare expected bytea;
begin
 if not crm_private.is_service_backend() or token is null or token !~ '^[0-9a-f]{64}$' then
   raise exception 'receipt authority denied' using errcode='42501';
 end if;
 perform wa_candidate.authorize_route(r,v);
 select c.token_hash into expected from wa_candidate.gateway_capabilities c
  where c.route_id=r and c.route_version=v and c.enabled for share;
 if not found or not coalesce(wa_candidate.digest_equal(expected,extensions.digest(convert_to(token,'UTF8'),'sha256')),false) then
   raise exception 'receipt authority denied' using errcode='42501';
 end if;
end $$;
create function wa_candidate.gateway_capture(r uuid,v bigint,token text,waba text,phone text,items jsonb)
returns bigint[] language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
 perform wa_candidate.gateway_authorize(r,v,token);
 return wa_candidate.capture_changes(r,v,waba,phone,items);
end $$;
create function wa_candidate.gateway_claim(r uuid,v bigint,token text)
returns table(receipt_id bigint,fence bigint) language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
 perform wa_candidate.gateway_authorize(r,v,token);
 return query select c.receipt_id,c.fence from wa_candidate.sealed_claim(r,v) c;
end $$;
create function wa_candidate.gateway_process(r uuid,v bigint,token text,i bigint,f bigint)
returns text language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
 perform wa_candidate.gateway_authorize(r,v,token);
 return wa_candidate.dispatch(r,v,i,f);
end $$;

create or replace function wa_candidate.sealed_process(r uuid, v bigint, i bigint, f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private
as $$
declare e jsonb; a uuid; k text; contact text; event_id text; kind text; body_text text;
  media text; ts timestamptz; ack jsonb; media_ack jsonb; saved public.communication_messages%rowtype;
  saved_contact text; outcome text:='quarantine'; aid uuid;
begin
  perform wa_candidate.authorize_route(r,v);
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  select artist_id into aid from wa_candidate.routes where route_id=r and enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  select x.artist_id,x.integration_key into a,k
    from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id
    where b.route_id=r and x.artist_id=aid and x.integration_type='whatsapp'
      and x.provider='meta_cloud_api' and x.is_enabled for share of x,b;
  if not found then raise exception 'integration unavailable' using errcode='42501'; end if;
  e:=wa_candidate.open_sealed(r,v,i,f);
  if e->>'kind'='inbound_message_v1' and exists(
    select 1 from wa_candidate.receipts q where q.id=i and q.parent_id::text=e->>'parent'
      and q.route_id=r and q.route_version=v
  ) then
    e:=e->'item';
  elsif e ? 'kind' then
    if not wa_candidate.finish(r,i,f,'quarantine') then raise exception 'stale claim' using errcode='40001'; end if;
    return 'quarantine';
  end if;
  contact:=e->>'from'; event_id:=e->>'id'; kind:=e->>'type';
  if jsonb_typeof(e->'timestamp')='string' and e->>'timestamp' ~ '^[0-9]{9,11}$' then
    ts:=to_timestamp((e->>'timestamp')::bigint);
  end if;
  if kind='text' and jsonb_typeof(e->'text'->'body')='string' then body_text:=e->'text'->>'body'; end if;
  if kind='audio' and jsonb_typeof(e->'audio'->'id')='string' then media:=e->'audio'->>'id'; end if;
  if jsonb_typeof(e->'from')='string' and contact ~ '^[0-9]{6,20}$'
     and jsonb_typeof(e->'id')='string' and event_id ~ '^[A-Za-z0-9_=./-]{8,255}$'
     and ts is not null and ts>to_timestamp(0) and ts<=now()+interval '5 minutes'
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
-- Only gateway RPCs reachable with the existing Supabase service role.
-- Explicit grants rather than assuming RLS restricts a BYPASSRLS role.
revoke all on all functions in schema wa_candidate from public,anon,service_role,
 wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
grant usage on schema wa_candidate to service_role;
grant execute on function wa_candidate.gateway_capture(uuid,bigint,text,text,text,jsonb),
 wa_candidate.gateway_claim(uuid,bigint,text),wa_candidate.gateway_process(uuid,bigint,text,bigint,bigint)
 to service_role;
