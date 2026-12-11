-- Isolated proof ONLY. Direct PostgreSQL login identity is a test seam;
-- production PostgREST is not route-scoped by its shared service JWT.
-- Keys generated inside this disposable database are synthetic, not a
-- production key-management system. Never install in live CRM.
create role wa_proof_route_v login;
create role wa_proof_route_k login;
grant usage on schema wa_candidate to wa_proof_route_v,wa_proof_route_k,authenticated;
create table wa_candidate.authorities (
  route_id uuid primary key references wa_candidate.routes,
  principal name not null unique,
  route_version bigint not null check(route_version>0)
);
create table wa_candidate.seal_keys (
  route_id uuid not null references wa_candidate.authorities,
  route_version bigint not null,
  encryption_key bytea not null check(octet_length(encryption_key)=32),
  fingerprint_key bytea not null check(octet_length(fingerprint_key)=32),
  primary key(route_id,route_version)
);
alter table wa_candidate.authorities enable row level security;
alter table wa_candidate.seal_keys enable row level security;
revoke all on wa_candidate.authorities,wa_candidate.seal_keys
  from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
alter table wa_candidate.receipts add column route_version bigint;
alter table wa_candidate.receipts add column replay_count integer not null default 0 check(replay_count between 0 and 1);
-- Old prototype functions intentionally inaccessible to new scoped principals.
revoke execute on function wa_candidate.capture(uuid,jsonb),wa_candidate.claim(uuid),
  wa_candidate.process(uuid,bigint,bigint),wa_candidate.process_real(uuid,bigint,bigint)
  from wa_candidate_backend,public,anon,authenticated,service_role,wa_proof_route_v,wa_proof_route_k;

create function wa_candidate.authorize_route(r uuid,v bigint) returns void
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public as $$
begin
  perform 1 from wa_candidate.routes q where q.route_id=r and q.enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  perform 1 from wa_candidate.authorities a where a.route_id=r and a.principal=session_user and a.route_version=v for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  perform 1 from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id
    join wa_candidate.routes q on q.route_id=b.route_id
    where b.route_id=r and x.artist_id=q.artist_id and x.is_enabled
      and x.integration_type='whatsapp' and x.provider='meta_cloud_api' for share of b,x;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
end $$;
create function wa_candidate.sealed_capture(r uuid,v bigint,items jsonb) returns bigint[]
language plpgsql security definer set search_path=pg_catalog,wa_candidate,extensions as $$
declare item jsonb; envelope jsonb; result bigint[]:='{}'; h bytea; receipt_id bigint;
  keyrow wa_candidate.seal_keys%rowtype; cap wa_candidate.capture_limits%rowtype;
  used_rows bigint; used_bytes bigint; item_bytes bigint; prior_state text; prior_expiry timestamptz;
begin
  perform wa_candidate.authorize_route(r,v);
  if items is null or jsonb_typeof(items)<>'array' or octet_length(items::text)>524288 then
    raise exception 'invalid batch' using errcode='22023';
  end if;
  if jsonb_array_length(items) not between 1 and 1000 then
    raise exception 'invalid batch size' using errcode='22023';
  end if;
  select * into strict keyrow from wa_candidate.seal_keys where route_id=r and route_version=v;
  insert into wa_candidate.capture_limits(route_id) values(r) on conflict do nothing;
  select * into strict cap from wa_candidate.capture_limits where route_id=r for update;
  select count(*),coalesce(sum(octet_length(payload::text)),0) into used_rows,used_bytes
    from wa_candidate.receipts where route_id=r;
  for item in select value from jsonb_array_elements(items) loop
    h:=extensions.hmac(convert_to(jsonb_build_array(r,v,item)::text,'UTF8'),keyrow.fingerprint_key,'sha256');
    select id,state,retain_until into receipt_id,prior_state,prior_expiry
      from wa_candidate.receipts where route_id=r and route_version=v and fingerprint=h;
    if found then
      if prior_state<>'committed' and (prior_state='expired' or prior_expiry<=clock_timestamp()) then
        -- No successful acknowledgement of a known unresolved expired event.
        -- Recovery after retention requires a separate reviewed policy.
        raise exception 'receipt retention expired' using errcode='53000';
      end if;
    else
      -- Reserve the immutable receipt identity before sealing. The dedupe HMAC
      -- remains stable across redelivery; the ciphertext binds to this row.
      receipt_id:=nextval(pg_get_serial_sequence('wa_candidate.receipts','id'));
      envelope:=jsonb_build_object('sealed',encode(extensions.pgp_sym_encrypt(
        jsonb_build_array(r,v,receipt_id,item)::text,encode(keyrow.encryption_key,'hex'),
        'cipher-algo=aes256,compress-algo=0'),'base64'));
      item_bytes:=octet_length(envelope::text);
      if used_rows>=cap.max_rows or used_bytes+item_bytes>cap.max_bytes then
        raise exception 'receipt admission capacity' using errcode='53000';
      end if;
      insert into wa_candidate.receipts(id,route_id,route_version,fingerprint,payload) overriding system value
        values(receipt_id,r,v,h,envelope);
      used_rows:=used_rows+1; used_bytes:=used_bytes+item_bytes;
    end if;
    result:=array_append(result,receipt_id);
  end loop;
  return result;
end $$;
create function wa_candidate.sealed_claim(r uuid,v bigint) returns table(receipt_id bigint,fence bigint)
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
  perform wa_candidate.authorize_route(r,v);
  return query
  with next as (
    select q.id from wa_candidate.receipts q left join wa_candidate.capture_limits l on l.route_id=q.route_id
    where q.route_id=r and q.route_version=v and q.retain_until>clock_timestamp()
      and q.attempts<coalesce(l.max_attempts,8)
      and ((q.state='pending' and q.available_at<=clock_timestamp())
        or (q.state='leased' and q.lease_until<=clock_timestamp()))
    order by q.id limit 1 for update of q skip locked
  )
  update wa_candidate.receipts q set state='leased',generation=q.generation+1,
    attempts=q.attempts+1,lease_until=least(q.retain_until,clock_timestamp()+interval '2 minutes')
    from next where q.id=next.id returning q.id,q.generation;
end $$;
-- Never return decrypted payload to the RPC caller. Bind ciphertext to
-- route, generation and keyed fingerprint; swapping rows cannot pass.
create function wa_candidate.open_sealed(r uuid,v bigint,i bigint,f bigint) returns jsonb
language plpgsql security definer set search_path=pg_catalog,wa_candidate,extensions as $$
declare q wa_candidate.receipts%rowtype; k wa_candidate.seal_keys%rowtype; decoded jsonb;
begin
  perform wa_candidate.authorize_route(r,v);
  select * into q from wa_candidate.receipts
    where route_id=r and route_version=v and id=i and generation=f and state='leased'
      and lease_until>clock_timestamp() and retain_until>clock_timestamp() for update;
  if not found then raise exception 'stale claim' using errcode='40001'; end if;
  select * into strict k from wa_candidate.seal_keys where route_id=r and route_version=v;
  begin
    decoded:=extensions.pgp_sym_decrypt(decode(q.payload->>'sealed','base64'),encode(k.encryption_key,'hex'))::jsonb;
    if jsonb_typeof(decoded) is distinct from 'array' or jsonb_array_length(decoded)<>4
       or decoded->>0 is distinct from r::text or decoded->>1 is distinct from v::text
       or decoded->>2 is distinct from i::text
       or extensions.hmac(convert_to(jsonb_build_array(r,v,decoded->3)::text,'UTF8'),k.fingerprint_key,'sha256') is distinct from q.fingerprint then
      raise exception 'invalid sealed receipt';
    end if;
  exception when others then
    -- No crypto error details, ciphertext or plaintext in the response.
    raise exception 'sealed receipt integrity failure' using errcode='22000';
  end;
  return decoded->3;
end $$;
revoke all on function wa_candidate.authorize_route(uuid,bigint),wa_candidate.open_sealed(uuid,bigint,bigint,bigint),
  wa_candidate.sealed_capture(uuid,bigint,jsonb),wa_candidate.sealed_claim(uuid,bigint)
  from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
grant execute on function wa_candidate.sealed_capture(uuid,bigint,jsonb),wa_candidate.sealed_claim(uuid,bigint)
  to wa_proof_route_v,wa_proof_route_k;

create function wa_candidate.sealed_process(r uuid, v bigint, i bigint, f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private
set "request.jwt.claims" = '{}' as $$
declare e jsonb; a uuid; k text; contact text; event_id text; kind text; body_text text;
  media text; ts timestamptz; ack jsonb; media_ack jsonb; saved public.communication_messages%rowtype;
  saved_contact text; outcome text:='quarantine'; aid uuid;
begin
  perform wa_candidate.authorize_route(r,v);
  -- Isolated direct-login seam; in production only an authenticated service
  -- gateway may establish this backend context. Restore on successful exit.
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  select artist_id into aid from wa_candidate.routes where route_id=r and enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  select x.artist_id,x.integration_key into a,k
    from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id
    where b.route_id=r and x.artist_id=aid and x.integration_type='whatsapp'
      and x.provider='meta_cloud_api' and x.is_enabled for share of x,b;
  if not found then raise exception 'integration unavailable' using errcode='42501'; end if;
  e:=wa_candidate.open_sealed(r,v,i,f);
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
revoke all on function wa_candidate.sealed_process(uuid,bigint,bigint,bigint)
  from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
grant execute on function wa_candidate.sealed_process(uuid,bigint,bigint,bigint) to wa_proof_route_v,wa_proof_route_k;

-- Read-only, scoped counts for the existing Today contract. No receipt IDs,
-- sender, body, ciphertext, fingerprint, or provider message IDs are returned.
create function wa_candidate.health(a uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode='42501'; end if;
  perform crm_private.require_artist_access(a,'view_integrations');
  select coalesce(jsonb_agg(jsonb_build_object(
    'integration_key',integration_key,'quarantined',quarantined,'expired',expired,
    'stale',stale,'recovering',recovering,'previous_binding',previous_binding,
    'needs_attention',(quarantined+expired+stale+recovering+previous_binding)>0
  ) order by integration_key),'[]'::jsonb) into result from (
    select x.integration_key,
      count(q.id) filter(where q.state='quarantine' and q.route_version=t.route_version) as quarantined,
      count(q.id) filter(where q.state='expired') as expired,
      count(q.id) filter(where q.state in ('pending','leased') and q.route_version=t.route_version
        and q.created_at<clock_timestamp()-interval '5 minutes') as stale,
      count(q.id) filter(where q.state in ('pending','leased') and q.replay_count>0
        and q.route_version=t.route_version) as recovering,
      count(q.id) filter(where q.state in ('pending','leased','quarantine')
        and q.route_version is distinct from t.route_version) as previous_binding
    from wa_candidate.authorities t
    join wa_candidate.routes r on r.route_id=t.route_id
    join wa_candidate.real_routes b on b.route_id=r.route_id
    join public.artist_integrations x on x.id=b.integration_id and x.artist_id=r.artist_id
    left join wa_candidate.receipts q on q.route_id=r.route_id and q.route_version is not null
    where r.artist_id=a and x.integration_type='whatsapp' and x.provider='meta_cloud_api'
    group by x.integration_key
  ) s;
  return result;
end $$;
create table wa_candidate.replay_audit (
  request_id uuid primary key, receipt_id bigint not null,
  route_id uuid not null, route_version bigint not null, actor_id uuid not null,
  requested_at timestamptz not null default clock_timestamp()
);
alter table wa_candidate.replay_audit enable row level security;
revoke all on wa_candidate.replay_audit from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
-- Explicit manager action; only exhausted transient retries, same binding,
-- once per receipt. Never replay unsupported/conflicting or expired payload.
create function wa_candidate.requeue(a uuid,r uuid,i bigint,req uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private as $$
declare v bigint; actor uuid:=auth.uid(); prior wa_candidate.replay_audit%rowtype;
begin
  if actor is null or req is null then raise exception 'authentication required' using errcode='42501'; end if;
  perform crm_private.require_artist_access(a,'manage_integrations');
  perform 1 from wa_candidate.routes q where q.route_id=r and q.artist_id=a and q.enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  select route_version into v from wa_candidate.authorities where route_id=r for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  perform 1 from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id
    where b.route_id=r and x.artist_id=a and x.is_enabled and x.integration_type='whatsapp'
      and x.provider='meta_cloud_api' for share of b,x;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  -- Serialize identical operation IDs; row lock also serializes different
  -- operation IDs targeting the same receipt.
  perform pg_advisory_xact_lock(hashtextextended(req::text,1609));
  select * into prior from wa_candidate.replay_audit where request_id=req;
  if found then
    if prior.receipt_id=i and prior.route_id=r and prior.route_version=v and prior.actor_id=actor then return true; end if;
    raise exception 'replay request conflict' using errcode='23514';
  end if;
  update wa_candidate.receipts q set state='pending',reason=null,attempts=0,
    generation=generation+1,replay_count=replay_count+1,available_at=clock_timestamp()
    where q.route_id=r and q.route_version=v and q.id=i and q.state='quarantine'
      and q.reason='retries_exhausted' and q.replay_count=0 and q.payload is not null
      and q.retain_until>clock_timestamp();
  if not found then return false; end if;
  insert into wa_candidate.replay_audit(request_id,receipt_id,route_id,route_version,actor_id)
    values(req,i,r,v,actor);
  return true;
end $$;
revoke all on function wa_candidate.health(uuid),wa_candidate.requeue(uuid,uuid,bigint,uuid)
  from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
grant execute on function wa_candidate.health(uuid),wa_candidate.requeue(uuid,uuid,bigint,uuid) to authenticated;
