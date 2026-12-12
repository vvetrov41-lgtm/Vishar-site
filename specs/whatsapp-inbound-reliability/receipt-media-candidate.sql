-- Disposable proof only. A keyed source fingerprint survives queue source
-- erasure; it is NOT the media ID, a download credential, or a file copy.
create table wa_candidate.media_identity (
  message_id uuid primary key references public.communication_messages on delete cascade,
  route_id uuid not null references wa_candidate.authorities,
  key_version bigint not null,
  source_digest bytea not null check(octet_length(source_digest)=32)
);
alter table wa_candidate.media_identity enable row level security;
revoke all on wa_candidate.media_identity from public,anon,authenticated,service_role,
  wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
create function wa_candidate.reconcile_media(r uuid,v bigint,a uuid,k text,mid uuid,
  event_id text,kind text,media text,caption text) returns void
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private,extensions as $$
declare proof wa_candidate.media_identity%rowtype; key_bytes bytea; hash bytea;
  job_state text; job_media text; job_artist uuid; job_key text; job_kind text; job_channel text;
  ack jsonb; kv bigint; existing_body text;
begin
  select * into proof from wa_candidate.media_identity where message_id=mid for update;
  kv:=coalesce(proof.key_version,v);
  select fingerprint_key into strict key_bytes from wa_candidate.seal_keys where route_id=r and route_version=kv;
  hash:=extensions.hmac(convert_to(jsonb_build_array(r,mid,kind,media,caption)::text,'UTF8'),key_bytes,'sha256');
  if proof.message_id is not null and (proof.route_id<>r or proof.source_digest is distinct from hash) then
    raise exception 'media identity conflict' using errcode='23514';
  end if;
  if kind='audio' then
    select j.state,j.media_id,j.artist_id,j.integration_key into job_state,job_media,job_artist,job_key
      from crm_private.whatsapp_audio_transcription_jobs j where j.communication_message_id=mid for update nowait;
    job_kind:='audio'; job_channel:='whatsapp';
  else
    select j.state,j.media_id,j.artist_id,j.integration_key,j.kind,j.channel
      into job_state,job_media,job_artist,job_key,job_kind,job_channel
      from crm_private.communication_media_jobs j where j.communication_message_id=mid for update nowait;
  end if;
  if job_state is not null then
    if job_artist is distinct from a or job_key is distinct from k or job_kind is distinct from kind
       or job_channel is distinct from 'whatsapp' then
      raise exception 'media job scope conflict' using errcode='23514';
    end if;
    if job_state in ('done','failed') then
      -- Legacy terminal jobs have deliberately erased source IDs: do not
      -- pretend their identity can be reconstructed. Preserve for review.
      if proof.message_id is null then raise exception 'media identity unavailable' using errcode='23514'; end if;
      return;
    end if;
    if job_media is distinct from media then raise exception 'media source conflict' using errcode='23514'; end if;
  elsif proof.message_id is not null then
    raise exception 'media job missing' using errcode='40001';
  end if;
  if kind='image' then
    select m.body into existing_body from public.communication_messages m where m.id=mid;
    if existing_body is not null and existing_body is distinct from caption then
      raise exception 'caption conflict' using errcode='23514';
    end if;
    ack:=public.service_queue_communication_media(a,'whatsapp',k,event_id,'image',media,null,caption);
  else
    ack:=public.service_queue_whatsapp_audio_transcription(a,k,event_id,media);
  end if;
  if ack->'queued' is distinct from 'true'::jsonb then
    raise exception 'ambiguous media receipt' using errcode='40001';
  end if;
  insert into wa_candidate.media_identity values(mid,r,kv,hash) on conflict(message_id) do nothing;
  if not exists(select 1 from wa_candidate.media_identity where message_id=mid and route_id=r
    and key_version=kv and source_digest=hash) then raise exception 'media identity conflict' using errcode='23514'; end if;
end $$;
revoke all on function wa_candidate.reconcile_media(uuid,bigint,uuid,text,uuid,text,text,text,text)
from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;

create or replace function wa_candidate.sealed_process(r uuid, v bigint, i bigint, f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public,crm_private
as $$
declare e jsonb; a uuid; k text; contact text; event_id text; kind text; body_text text;
  media text; caption text; ts timestamptz; ack jsonb; media_ack jsonb; saved public.communication_messages%rowtype;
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
  if kind in ('audio','image') and jsonb_typeof(e->kind->'id')='string' then media:=e->kind->>'id'; end if;
  if kind='image' and jsonb_typeof(e->'image'->'caption')='string' then caption:=nullif(btrim(e->'image'->>'caption'),''); end if;
  if jsonb_typeof(e->'from')='string' and contact ~ '^[0-9]{6,20}$'
     and jsonb_typeof(e->'id')='string' and event_id ~ '^[A-Za-z0-9_=./-]{8,255}$'
     and ts is not null and ts>to_timestamp(0) and ts<=now()+interval '5 minutes'
     and ((kind='text' and char_length(btrim(body_text)) between 1 and 4096)
       or (kind='audio' and media ~ '^[0-9]{5,32}$')
       or (kind='image' and media ~ '^[0-9]{5,32}$'
         and (not (e->'image' ? 'caption') or jsonb_typeof(e->'image'->'caption')='string')
         and coalesce(char_length(caption),0)<=4096)) then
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
      if kind in ('audio','image') then
        perform wa_candidate.reconcile_media(r,v,a,k,saved.id,event_id,kind,media,caption);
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
