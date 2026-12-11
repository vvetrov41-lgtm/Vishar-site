-- Disposable external-key composition. No deployment, grants outside this
-- test schema, or real keys. The DB trusts a separately authorized processor
-- to verify AEAD and classify plaintext. It cannot verify AEAD itself.
create table wa_candidate.external_bindings (
 route_id uuid primary key references wa_candidate.authorities,
 route_version bigint not null,
 key_version bigint not null check(key_version>0),
 capture_hash bytea not null check(octet_length(capture_hash)=32),
 process_hash bytea not null check(octet_length(process_hash)=32),
 enabled boolean not null default true,
 check(capture_hash<>process_hash)
);
create table wa_candidate.external_receipts (
 id uuid primary key,
 route_id uuid not null references wa_candidate.external_bindings,
 route_version bigint not null,
 key_version bigint not null,
 parent_id uuid references wa_candidate.external_receipts,
 fingerprint text not null check(fingerprint ~ '^[A-Za-z0-9_-]{43}$'),
 envelope jsonb,
 state text not null default 'pending' check(state in ('pending','leased','committed','transferred','quarantine','expired')),
 generation bigint not null default 0,
 attempts integer not null default 0 check(attempts between 0 and 8),
 created_at timestamptz not null default clock_timestamp(),
 retain_until timestamptz not null default clock_timestamp()+interval '7 days',
 available_at timestamptz not null default clock_timestamp(),
 lease_until timestamptz,
 unique(route_id,route_version,key_version,fingerprint),
 check((state='leased')=(lease_until is not null)),
 check((state in ('pending','leased','quarantine'))=(envelope is not null))
);
create index external_pending on wa_candidate.external_receipts(route_id,route_version,available_at,created_at) where state in ('pending','leased');
create index external_parent on wa_candidate.external_receipts(parent_id);
alter table wa_candidate.external_bindings enable row level security;
alter table wa_candidate.external_receipts enable row level security;
revoke all on wa_candidate.external_bindings,wa_candidate.external_receipts from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
create function wa_candidate.external_authorize(r uuid,v bigint,k bigint,token text,mode text) returns void
language plpgsql security definer set search_path=pg_catalog,wa_candidate,extensions,crm_private as $$
declare h bytea;
begin
 if not crm_private.is_service_backend() or token is null or token !~ '^[0-9a-f]{64}$'
   or mode not in ('capture','process') then raise exception 'receipt authority denied' using errcode='42501'; end if;
 perform wa_candidate.authorize_route(r,v);
 select case mode when 'capture' then b.capture_hash else b.process_hash end into h
 from wa_candidate.external_bindings b where b.route_id=r and b.route_version=v and b.key_version=k and b.enabled for share;
 if not found or not coalesce(wa_candidate.digest_equal(h,extensions.digest(convert_to(token,'UTF8'),'sha256')),false)
 then raise exception 'receipt authority denied' using errcode='42501'; end if;
end $$;
-- Exact envelope shape; no extra fields, key values, or plaintext accepted.
create function wa_candidate.external_valid(e jsonb) returns boolean
language sql immutable set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(e)='object' and e->'version'='1'::jsonb
 and (e-'version'-'receiptId'-'fingerprint'-'nonce'-'ciphertext')='{}'::jsonb
 and jsonb_typeof(e->'receiptId')='string' and e->>'receiptId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 and jsonb_typeof(e->'fingerprint')='string' and e->>'fingerprint' ~ '^[A-Za-z0-9_-]{43}$'
 and jsonb_typeof(e->'nonce')='string' and e->>'nonce' ~ '^[A-Za-z0-9_-]{16}$'
 and jsonb_typeof(e->'ciphertext')='string' and char_length(e->>'ciphertext') between 23 and 349547
 and e->>'ciphertext' ~ '^[A-Za-z0-9_-]+$',false)
$$;
create function wa_candidate.external_admit(r uuid,v bigint,k bigint,items jsonb,p uuid default null) returns uuid[]
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare e jsonb; result uuid[]:='{}'; prior wa_candidate.external_receipts%rowtype;
 n bigint; bytes bigint; cap wa_candidate.capture_limits%rowtype; parent wa_candidate.external_receipts%rowtype; new_id uuid;
begin
 if jsonb_typeof(items) is distinct from 'array' or octet_length(items::text)>1048576
 then raise exception 'invalid receipt batch' using errcode='22023'; end if;
 if jsonb_array_length(items) not between 1 and 1000 then raise exception 'invalid receipt batch' using errcode='22023'; end if;
 if exists(select 1 from jsonb_array_elements(items) a(e) where not wa_candidate.external_valid(a.e))
 then raise exception 'invalid receipt envelope' using errcode='22023'; end if;
 -- Shared admission lock; no duplicate-row lock required.
 insert into wa_candidate.capture_limits(route_id) values(r) on conflict do nothing;
 select * into strict cap from wa_candidate.capture_limits where route_id=r for update;
 select count(*),coalesce(sum(octet_length(envelope::text)),0) into n,bytes
 from wa_candidate.external_receipts where route_id=r;
 if p is not null then
  select * into strict parent from wa_candidate.external_receipts where id=p and route_id=r and route_version=v and key_version=k;
 end if;
 for e in select value from jsonb_array_elements(items) loop
  select * into prior from wa_candidate.external_receipts where route_id=r and route_version=v and key_version=k and fingerprint=e->>'fingerprint';
  if found then
   if prior.parent_id is distinct from p then raise exception 'receipt lineage conflict' using errcode='23514'; end if;
   if prior.state not in ('committed','transferred') and (prior.state='expired' or prior.retain_until<=clock_timestamp())
   then raise exception 'unresolved receipt expired' using errcode='53000'; end if;
   if prior.state='transferred' and exists(select 1 from wa_candidate.external_receipts c where c.parent_id=prior.id
     and c.state<>'committed' and (c.state='expired' or c.retain_until<=clock_timestamp()))
   then raise exception 'unresolved receipt expired' using errcode='53000'; end if;
   result:=array_append(result,prior.id);
  else
   if n>=cap.max_rows or bytes+octet_length(e::text)>cap.max_bytes then raise exception 'receipt admission capacity' using errcode='53000'; end if;
   new_id:=(e->>'receiptId')::uuid;
   insert into wa_candidate.external_receipts(id,route_id,route_version,key_version,parent_id,fingerprint,envelope,created_at,retain_until)
   values(new_id,r,v,k,p,e->>'fingerprint',e,coalesce(parent.created_at,clock_timestamp()),
    coalesce(parent.retain_until,clock_timestamp()+interval '7 days'));
   result:=array_append(result,new_id);n:=n+1;bytes:=bytes+octet_length(e::text);
  end if;
 end loop;
 return result;
end $$;
create function wa_candidate.external_capture(r uuid,v bigint,k bigint,token text,waba text,phone text,items jsonb) returns uuid[]
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
 perform wa_candidate.external_authorize(r,v,k,token,'capture');
 perform 1 from wa_candidate.provider_bindings b where b.route_id=r and b.route_version=v and b.waba_id=waba and b.phone_id=phone for share;
 if not found then raise exception 'provider binding mismatch' using errcode='42501'; end if;
 return wa_candidate.external_admit(r,v,k,items);
end $$;
create function wa_candidate.external_claim(r uuid,v bigint,k bigint,token text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public as $$
declare q wa_candidate.external_receipts%rowtype; out jsonb;
begin
 perform wa_candidate.external_authorize(r,v,k,token,'process');
 select * into q from wa_candidate.external_receipts x
 where x.route_id=r and x.route_version=v and x.key_version=k and x.attempts<8
 and x.retain_until>clock_timestamp() and ((x.state='pending' and x.available_at<=clock_timestamp())
 or (x.state='leased' and x.lease_until<=clock_timestamp()))
 order by x.created_at,x.id limit 1 for update skip locked;
 if not found then return null; end if;
 update wa_candidate.external_receipts x set state='leased',generation=x.generation+1,attempts=x.attempts+1,
 lease_until=least(x.retain_until,clock_timestamp()+interval '2 minutes') where x.id=q.id returning * into q;
 select jsonb_build_object('receiptId',q.id,'fence',q.generation,'envelope',q.envelope,'parentId',q.parent_id,
 'scope',jsonb_build_object('routeId',r,'artistId',a.artist_id,'integrationKey',a.integration_key,
 'wabaId',b.waba_id,'phoneNumberId',b.phone_id,'routeVersion',v,'keyVersion',k)) into strict out
 from wa_candidate.provider_bindings b join wa_candidate.real_routes t on t.route_id=b.route_id
 join public.artist_integrations a on a.id=t.integration_id where b.route_id=r and b.route_version=v;
 return out;
end $$;
create function wa_candidate.external_lock(r uuid,v bigint,k bigint,token text,i uuid,f bigint) returns wa_candidate.external_receipts
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare q wa_candidate.external_receipts%rowtype;
begin
 perform wa_candidate.external_authorize(r,v,k,token,'process');
 select * into q from wa_candidate.external_receipts x where x.id=i and x.route_id=r and x.route_version=v and x.key_version=k
 and x.generation=f and x.state='leased' and x.lease_until>clock_timestamp() and x.retain_until>clock_timestamp() for update;
 if not found or q.lease_until<=clock_timestamp() then raise exception 'stale receipt lease' using errcode='40001'; end if;
 return q;
end $$;
create function wa_candidate.external_finish(i uuid,f bigint,outcome text) returns void
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
 if outcome not in ('committed','transferred','quarantine','pending') then raise exception 'invalid receipt outcome' using errcode='22023'; end if;
 update wa_candidate.external_receipts x set state=outcome,
 envelope=case when outcome in ('committed','transferred') then null else x.envelope end,
 lease_until=null,available_at=clock_timestamp()+interval '30 seconds'
 where x.id=i and x.generation=f and x.state='leased' and x.lease_until>clock_timestamp() and x.retain_until>clock_timestamp();
 if not found then raise exception 'stale receipt lease' using errcode='40001'; end if;
end $$;
create function wa_candidate.external_transfer(r uuid,v bigint,k bigint,token text,i uuid,f bigint,expected jsonb,children jsonb) returns uuid[]
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare q wa_candidate.external_receipts%rowtype; ids uuid[];
begin
 q:=wa_candidate.external_lock(r,v,k,token,i,f);
 if q.parent_id is not null or q.envelope is distinct from expected then raise exception 'receipt identity mismatch' using errcode='23514'; end if;
 ids:=wa_candidate.external_admit(r,v,k,children,i);
 if cardinality(ids)<>(select count(distinct x) from unnest(ids) x) then raise exception 'duplicate child identity' using errcode='23514'; end if;
 perform wa_candidate.external_finish(i,f,'transferred');
 return ids;
end $$;
-- Trusted processor only. No caller-selected artist/integration, no arbitrary
-- table write and no plaintext journal. Canonical text effect + fence commit.
create function wa_candidate.external_effect(r uuid,v bigint,k bigint,token text,i uuid,f bigint,expected jsonb,item jsonb) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate,public as $$
declare q wa_candidate.external_receipts%rowtype; a uuid; route text; e jsonb; ts timestamptz;
 body_text text; event_id text; contact text; ack jsonb; saved public.communication_messages%rowtype;
 saved_contact text; outcome text:='quarantine';
begin
 q:=wa_candidate.external_lock(r,v,k,token,i,f);
 if q.parent_id is null or q.envelope is distinct from expected or item->>'parent' is distinct from q.parent_id::text
 then raise exception 'receipt identity mismatch' using errcode='23514'; end if;
 select x.artist_id,x.integration_key into strict a,route from wa_candidate.real_routes b join public.artist_integrations x on x.id=b.integration_id where b.route_id=r;
 e:=item->'item';event_id:=e->>'id';contact:=e->>'from';
 if jsonb_typeof(e->'timestamp')='string' and e->>'timestamp' ~ '^[0-9]{9,11}$' then ts:=to_timestamp((e->>'timestamp')::bigint); end if;
 if item->>'kind'='inbound_message_v1' and e->>'type'='text' and jsonb_typeof(e->'text'->'body')='string'
 and jsonb_typeof(e->'from')='string' and contact ~ '^[0-9]{6,20}$'
 and jsonb_typeof(e->'id')='string' and event_id ~ '^[A-Za-z0-9_=./-]{8,255}$'
 and ts>to_timestamp(0) and ts<=now()+interval '5 minutes' then
  body_text:=btrim(e->'text'->>'body');
  if char_length(body_text) between 1 and 4096 then
   begin
    ack:=public.record_whatsapp_inbound_message(a,route,contact,event_id,ts,'text',body_text);
    if jsonb_typeof(ack->'changed') is distinct from 'boolean' or coalesce(ack->>'message_id','') !~ '^[0-9a-f-]{36}$'
      or coalesce(ack->>'conversation_id','') !~ '^[0-9a-f-]{36}$' then raise exception 'ambiguous receipt' using errcode='40001'; end if;
    select * into saved from public.communication_messages m where m.id=(ack->>'message_id')::uuid and m.conversation_id=(ack->>'conversation_id')::uuid
      and m.artist_id=a and m.channel='whatsapp' and m.provider_message_id=event_id and m.direction='inbound' and m.origin='contact';
    if not found then raise exception 'missing committed message' using errcode='40001'; end if;
    select c.external_contact_id into saved_contact from public.communication_conversations c where c.id=saved.conversation_id and c.artist_id=a and c.channel='whatsapp' and c.integration_key=route;
    if not found or saved_contact is distinct from contact or saved.message_type is distinct from 'text'
      or saved.body is distinct from body_text or saved.provider_timestamp is distinct from ts then raise exception 'conflicting event' using errcode='23514'; end if;
    outcome:='committed';
   exception when check_violation then outcome:='quarantine'; end;
  end if;
 end if;
 perform wa_candidate.external_finish(i,f,outcome);
 return outcome;
end $$;
create function wa_candidate.external_quarantine(r uuid,v bigint,k bigint,token text,i uuid,f bigint,expected jsonb) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare q wa_candidate.external_receipts%rowtype;
begin
 q:=wa_candidate.external_lock(r,v,k,token,i,f);
 if q.envelope is distinct from expected then raise exception 'receipt identity mismatch' using errcode='23514'; end if;
 perform wa_candidate.external_finish(i,f,'quarantine');return 'quarantine';
end $$;
revoke all on function wa_candidate.external_authorize(uuid,bigint,bigint,text,text),wa_candidate.external_valid(jsonb),
 wa_candidate.external_admit(uuid,bigint,bigint,jsonb,uuid),wa_candidate.external_lock(uuid,bigint,bigint,text,uuid,bigint),
 wa_candidate.external_finish(uuid,bigint,text),wa_candidate.external_capture(uuid,bigint,bigint,text,text,text,jsonb),
 wa_candidate.external_claim(uuid,bigint,bigint,text),wa_candidate.external_transfer(uuid,bigint,bigint,text,uuid,bigint,jsonb,jsonb),
 wa_candidate.external_effect(uuid,bigint,bigint,text,uuid,bigint,jsonb,jsonb),wa_candidate.external_quarantine(uuid,bigint,bigint,text,uuid,bigint,jsonb)
 from public,anon,authenticated,service_role,wa_candidate_backend,wa_proof_route_v,wa_proof_route_k;
grant execute on function wa_candidate.external_capture(uuid,bigint,bigint,text,text,text,jsonb),wa_candidate.external_claim(uuid,bigint,bigint,text),
 wa_candidate.external_transfer(uuid,bigint,bigint,text,uuid,bigint,jsonb,jsonb),wa_candidate.external_effect(uuid,bigint,bigint,text,uuid,bigint,jsonb,jsonb),
 wa_candidate.external_quarantine(uuid,bigint,bigint,text,uuid,bigint,jsonb) to service_role;
