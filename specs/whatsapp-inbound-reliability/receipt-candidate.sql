-- Isolated synthetic proof only. NOT a migration. Never install on CRM.
-- No real routes, payloads, credentials or production connection.
create role wa_candidate_backend nologin;
create role wa_candidate_artist nologin;
create schema wa_candidate;
revoke all on schema wa_candidate from public;
grant usage on schema wa_candidate to wa_candidate_backend, wa_candidate_artist;
create table wa_candidate.routes (
  route_id uuid primary key, artist_id uuid not null, enabled boolean not null
);
create table wa_candidate.receipts (
  id bigint generated always as identity primary key,
  route_id uuid not null references wa_candidate.routes,
  fingerprint bytea not null,
  payload jsonb,
  state text not null default 'pending' check (state in ('pending','leased','committed','quarantine','expired')),
  created_at timestamptz not null default clock_timestamp(),
  retain_until timestamptz not null default clock_timestamp()+interval '7 days',
  available_at timestamptz not null default clock_timestamp(),
  lease_until timestamptz,
  generation bigint not null default 0,
  attempts integer not null default 0,
  reason text check (reason in ('unsupported','transient','retention_expired')),
  unique (route_id,fingerprint),
  check ((state='leased')=(lease_until is not null)),
  check ((state in ('committed','expired'))=(payload is null))
);
alter table wa_candidate.receipts enable row level security;
alter table wa_candidate.routes enable row level security;
revoke all on all tables in schema wa_candidate from public, wa_candidate_artist, wa_candidate_backend;
-- Route is selected by a verified Worker, never by an untrusted request.
-- Route registry here is synthetic; production binding checks remain a gate.
create function wa_candidate.capture(r uuid, items jsonb) returns bigint[]
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare item jsonb; result bigint[] := '{}'; receipt_id bigint;
begin
  perform 1 from wa_candidate.routes where route_id=r and enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  if items is null or jsonb_typeof(items)<>'array' or octet_length(items::text)>524288 then
    raise exception 'invalid batch' using errcode='22023';
  end if;
  if jsonb_array_length(items) not between 1 and 1000 then
    raise exception 'invalid batch size' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(items) loop
    -- Even a malformed signed item is retained. Hash canonical JSON, not phone/ID.
    insert into wa_candidate.receipts(route_id,fingerprint,payload)
      values(r,sha256(convert_to(item::text,'UTF8')),item)
      on conflict(route_id,fingerprint) do update set fingerprint=excluded.fingerprint
      returning id into receipt_id;
    result:=array_append(result,receipt_id);
  end loop;
  return result;
end $$;
create function wa_candidate.claim(r uuid) returns table(receipt_id bigint, fence bigint, event jsonb)
language sql security definer set search_path=pg_catalog,wa_candidate as $$
  with next as (
    select q.id from wa_candidate.receipts q
    join wa_candidate.routes a on a.route_id=q.route_id
    where q.route_id=r and a.enabled and q.retain_until>clock_timestamp()
      and ((q.state='pending' and q.available_at<=clock_timestamp())
        or (q.state='leased' and q.lease_until<=clock_timestamp()))
    order by q.id limit 1 for update of q skip locked
  )
  update wa_candidate.receipts q set state='leased', generation=q.generation+1,
    attempts=q.attempts+1, lease_until=least(q.retain_until,clock_timestamp()+interval '2 minutes')
    from next where q.id=next.id returning q.id,q.generation,q.payload
$$;
-- Must execute in SAME transaction as canonical processing; production wrapper
-- must validate committed canonical IDs and all side effects before calling finish.
create function wa_candidate.finish(r uuid, i bigint, f bigint, outcome text) returns boolean
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
  if outcome is null or outcome not in ('committed','quarantine','retry') then
    raise exception 'invalid outcome' using errcode='22023';
  end if;
  update wa_candidate.receipts q set
    state=case outcome when 'retry' then 'pending' else outcome end,
    reason=case outcome when 'quarantine' then 'unsupported' when 'retry' then 'transient' else null end,
    payload=case outcome when 'committed' then null else q.payload end,
    lease_until=null, available_at=clock_timestamp()+interval '30 seconds'
    where q.route_id=r and q.id=i and q.generation=f and q.state='leased'
      and q.lease_until>clock_timestamp() and q.retain_until>clock_timestamp()
      and exists(select 1 from wa_candidate.routes a where a.route_id=r and a.enabled);
  return found;
end $$;
create function wa_candidate.expire() returns bigint
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare n bigint;
begin
  update wa_candidate.receipts set state='expired', payload=null, lease_until=null, reason='retention_expired'
    where state in ('pending','leased','quarantine') and retain_until<=clock_timestamp();
  get diagnostics n=row_count; return n;
end $$;
revoke all on all functions in schema wa_candidate from public, wa_candidate_artist;
grant execute on all functions in schema wa_candidate to wa_candidate_backend;

-- The synthetic adapter models the existing canonical unique message ID.
-- It is deliberately not the CRM table or a production adapter.
create table wa_candidate.synthetic_messages (
  route_id uuid not null references wa_candidate.routes,
  provider_id text not null, body text not null,
  primary key(route_id,provider_id)
);
alter table wa_candidate.synthetic_messages enable row level security;
revoke all on wa_candidate.synthetic_messages from public,wa_candidate_artist,wa_candidate_backend;
-- Do not expose the completion primitive: the wrapper alone can commit.
revoke execute on function wa_candidate.finish(uuid,bigint,bigint,text) from wa_candidate_backend;
create function wa_candidate.process(r uuid, i bigint, f bigint) returns text
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare e jsonb; event_id text; body_text text; saved_body text; outcome text;
begin
  -- Route first, receipt second. Disabling the route waits on this lock;
  -- a worker acquiring it after revocation cannot execute a side effect.
  perform 1 from wa_candidate.routes where route_id=r and enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  select payload into e from wa_candidate.receipts
    where route_id=r and id=i and generation=f and state='leased'
      and lease_until>clock_timestamp() and retain_until>clock_timestamp()
    for update;
  if not found then raise exception 'stale claim' using errcode='40001'; end if;
  event_id:=e->>'id'; body_text:=e->>'body';
  if jsonb_typeof(e->'id') is distinct from 'string' or
     jsonb_typeof(e->'body') is distinct from 'string' or
     event_id !~ '^[A-Za-z0-9_.-]{8,255}$' or
     char_length(body_text) not between 1 and 4096 then
    outcome:='quarantine';
  else
    insert into wa_candidate.synthetic_messages values(r,event_id,body_text)
      on conflict(route_id,provider_id) do nothing;
    select body into saved_body from wa_candidate.synthetic_messages
      where route_id=r and provider_id=event_id;
    outcome:=case when saved_body is distinct from body_text then 'quarantine' else 'committed' end;
  end if;
  -- Test injection, never use request fields to control production faults.
  if e->'test_fail'='true'::jsonb then raise exception 'synthetic failure' using errcode='40001'; end if;
  if not wa_candidate.finish(r,i,f,outcome) then
    raise exception 'claim expired before commit' using errcode='40001';
  end if;
  return outcome;
end $$;
revoke all on function wa_candidate.process(uuid,bigint,bigint) from public,wa_candidate_artist;
grant execute on function wa_candidate.process(uuid,bigint,bigint) to wa_candidate_backend;
