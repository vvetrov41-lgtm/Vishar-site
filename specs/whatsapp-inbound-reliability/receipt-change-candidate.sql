-- Disposable installed-schema proof, not production migration or gateway.
-- Parent = exact signed change; children = independently processable items.
alter table wa_candidate.receipts add column parent_id bigint;
alter table wa_candidate.receipts add column transfer_count integer check(transfer_count between 1 and 1000);
create index receipt_parent_lookup on wa_candidate.receipts(parent_id) where parent_id is not null;
create table wa_candidate.provider_bindings (
  route_id uuid not null references wa_candidate.authorities,
  route_version bigint not null,
  waba_id text not null check(waba_id ~ '^[0-9]{5,32}$'),
  phone_id text not null check(phone_id ~ '^[0-9]{5,32}$'),
  primary key(route_id,route_version), unique(phone_id,route_version)
);
alter table wa_candidate.provider_bindings enable row level security;
revoke all on wa_candidate.provider_bindings from public,anon,authenticated,service_role,
  wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;

-- Trusted route principal is a test seam. In production the gateway must
-- independently verify the raw Meta signature and versioned binding tuple.
create function wa_candidate.capture_changes(r uuid,v bigint,waba text,phone text,items jsonb) returns bigint[]
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare e jsonb; ids bigint[]; p bigint;
begin
  perform wa_candidate.authorize_route(r,v);
  perform 1 from wa_candidate.provider_bindings b where b.route_id=r and b.route_version=v
    and b.waba_id=waba and b.phone_id=phone for share;
  if not found then raise exception 'provider binding mismatch' using errcode='42501'; end if;
  if items is null or jsonb_typeof(items)<>'array' then
    raise exception 'invalid change batch' using errcode='22023';
  end if;
  for e in select value from jsonb_array_elements(items) loop
    if jsonb_typeof(e) is distinct from 'object' or e->>'kind' is distinct from 'signed_change_v1'
       or jsonb_typeof(e->'change') is distinct from 'object'
       or jsonb_typeof(e->'change'->'value'->'metadata'->'phone_number_id') is distinct from 'string'
       or e->'change'->'value'->'metadata'->>'phone_number_id' is distinct from phone then
      raise exception 'invalid signed change scope' using errcode='42501';
    end if;
  end loop;
  ids:=wa_candidate.sealed_capture(r,v,items);
  -- A transferred parent is not a claim that all children committed.
  -- Do not re-ACK an exact delivery whose unresolved child expired.
  foreach p in array ids loop
    if exists(select 1 from wa_candidate.receipts c where c.parent_id=p and c.state<>'committed'
       and (c.state='expired' or c.retain_until<=clock_timestamp())) then
      raise exception 'transferred receipt expired' using errcode='53000';
    end if;
  end loop;
  return ids;
end $$;

create function wa_candidate.split_change(r uuid,v bigint,i bigint,f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare e jsonb; val jsonb; base jsonb; kids jsonb:='[]'; item jsonb;
  field text; name text; item_kind text; ord bigint; ids bigint[]; deadline timestamptz;
  captured_at timestamptz; residual jsonb:='{}'; n integer;
begin
  e:=wa_candidate.open_sealed(r,v,i,f);
  select q.retain_until,q.created_at into deadline,captured_at from wa_candidate.receipts q where q.id=i;
  field:=e->'change'->>'field'; val:=e->'change'->'value';
  -- History, echoes and other control changes stay separate, never enter
  -- the ordinary inbound path or trigger live-contact automation.
  if e->>'kind' is distinct from 'signed_change_v1' or field is distinct from 'messages'
     or jsonb_typeof(val) is distinct from 'object' then
    if not wa_candidate.finish(r,i,f,'quarantine') then raise exception 'stale claim' using errcode='40001'; end if;
    return 'quarantine';
  end if;
  base:=jsonb_build_object('field',field,'metadata',val->'metadata',
    'contacts',val->'contacts','messaging_product',val->'messaging_product');
  -- Preserve unknown top-level fields and malformed collections rather
  -- than ignoring them. Only the two documented message/status arrays split.
  residual:=jsonb_build_object('change_extra',(e->'change')-'field'-'value',
    'value_extra',val-'metadata'-'contacts'-'messaging_product'-'messages'-'statuses');
  if residual->'change_extra'='{}'::jsonb and residual->'value_extra'='{}'::jsonb then residual:='{}'; end if;
  foreach name in array array['messages','statuses'] loop
    if not (val ? name) then continue; end if;
    if jsonb_typeof(val->name) is distinct from 'array' then
      residual:=residual||jsonb_build_object(name,val->name);
      continue;
    end if;
    item_kind:=case name when 'messages' then 'inbound_message_v1' else 'delivery_status_v1' end;
    for item,ord in select value,ordinality from jsonb_array_elements(val->name) with ordinality loop
      kids:=kids||jsonb_build_array(jsonb_build_object('kind',item_kind,
        'parent',i,'ordinal',ord,'item',item,'context',base));
      if jsonb_array_length(kids)>999 then raise exception 'change split capacity' using errcode='53000'; end if;
    end loop;
  end loop;
  if residual<>'{}'::jsonb then
    kids:=kids||jsonb_build_array(jsonb_build_object('kind','residual_change_v1',
      'parent',i,'item',residual,'context',base));
  end if;
  if jsonb_array_length(kids)=0 then
    if not wa_candidate.finish(r,i,f,'quarantine') then raise exception 'stale claim' using errcode='40001'; end if;
    return 'quarantine';
  end if;
  -- Atomic child admission and parent completion. Capacity/lease failure
  -- rolls everything back; parent remains recoverable. No live CRM effects.
  ids:=wa_candidate.sealed_capture(r,v,kids);
  update wa_candidate.receipts q set parent_id=i,retain_until=least(q.retain_until,deadline),
    created_at=least(q.created_at,captured_at)
    where q.id=any(ids) and q.route_id=r and q.route_version=v and q.parent_id is null;
  get diagnostics n=row_count;
  if n<>cardinality(ids) then raise exception 'child identity conflict' using errcode='40001'; end if;
  update wa_candidate.receipts q set transfer_count=n where q.id=i;
  if not wa_candidate.finish(r,i,f,'committed') then raise exception 'stale claim' using errcode='40001'; end if;
  return 'transferred';
end $$;

-- Wrap the already-tested canonical text/audio adapter. Only actual child
-- rows produced by split_change can be unwrapped, never arbitrary caller JSON.
create or replace function wa_candidate.sealed_process(r uuid, v bigint, i bigint, f bigint) returns text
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

create function wa_candidate.dispatch(r uuid,v bigint,i bigint,f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare e jsonb;
begin
  e:=wa_candidate.open_sealed(r,v,i,f);
  if e->>'kind'='signed_change_v1' then return wa_candidate.split_change(r,v,i,f); end if;
  return wa_candidate.sealed_process(r,v,i,f);
end $$;
revoke all on function wa_candidate.capture_changes(uuid,bigint,text,text,jsonb),
  wa_candidate.split_change(uuid,bigint,bigint,bigint),wa_candidate.dispatch(uuid,bigint,bigint,bigint),
  wa_candidate.sealed_capture(uuid,bigint,jsonb),wa_candidate.sealed_process(uuid,bigint,bigint,bigint)
  from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
grant execute on function wa_candidate.capture_changes(uuid,bigint,text,text,jsonb),
  wa_candidate.dispatch(uuid,bigint,bigint,bigint) to wa_proof_route_v,wa_proof_route_k;
