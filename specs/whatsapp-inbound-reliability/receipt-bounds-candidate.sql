-- Synthetic-only hardening of the receipt proof. Not production DDL.
create role wa_candidate_maintenance nologin;
grant usage on schema wa_candidate to wa_candidate_maintenance;
revoke execute on function wa_candidate.expire() from wa_candidate_backend;
revoke usage on schema wa_candidate from wa_candidate_artist;
create table wa_candidate.capture_limits (
  route_id uuid primary key references wa_candidate.routes,
  max_rows integer not null default 10000 check(max_rows between 1 and 100000),
  max_bytes bigint not null default 8388608 check(max_bytes between 1 and 67108864),
  max_attempts integer not null default 8 check(max_attempts between 1 and 20)
);
alter table wa_candidate.capture_limits enable row level security;
revoke all on wa_candidate.capture_limits from public,wa_candidate_backend,wa_candidate_artist,wa_candidate_maintenance;
alter table wa_candidate.receipts add column terminal_at timestamptz;
alter table wa_candidate.receipts drop constraint receipts_reason_check;
alter table wa_candidate.receipts add check(reason in ('unsupported','transient','retention_expired','retries_exhausted'));
update wa_candidate.receipts set terminal_at=clock_timestamp() where state in ('committed','expired');
create index receipt_pending_lookup on wa_candidate.receipts(route_id,id,available_at) where state='pending';
create index receipt_lease_lookup on wa_candidate.receipts(route_id,lease_until,id) where state='leased';
create index receipt_retention_lookup on wa_candidate.receipts(retain_until,id) where payload is not null;
create index receipt_terminal_lookup on wa_candidate.receipts(route_id,terminal_at,id) where state='committed';
-- Lock only the admission guard, not duplicate receipt rows. Separate guard
-- serializes capture/cap accounting without waiting on the processing lock.
create or replace function wa_candidate.capture(r uuid, items jsonb) returns bigint[]
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare item jsonb; result bigint[] := '{}'; receipt_id bigint; h bytea;
  cap wa_candidate.capture_limits%rowtype; used_rows bigint; used_bytes bigint; item_bytes bigint;
begin
  perform 1 from wa_candidate.routes where route_id=r and enabled for share;
  if not found then raise exception 'route unavailable' using errcode='42501'; end if;
  if items is null or jsonb_typeof(items)<>'array' or octet_length(items::text)>524288 then
    raise exception 'invalid batch' using errcode='22023';
  end if;
  if jsonb_array_length(items) not between 1 and 1000 then
    raise exception 'invalid batch size' using errcode='22023';
  end if;
  insert into wa_candidate.capture_limits(route_id) values(r) on conflict do nothing;
  select * into cap from wa_candidate.capture_limits where route_id=r for update;
  select count(*),coalesce(sum(octet_length(payload::text)),0)
    into used_rows,used_bytes from wa_candidate.receipts where route_id=r;
  for item in select value from jsonb_array_elements(items) loop
    h:=sha256(convert_to(item::text,'UTF8'));
    select id into receipt_id from wa_candidate.receipts where route_id=r and fingerprint=h;
    if not found then
      item_bytes:=octet_length(item::text);
      if used_rows>=cap.max_rows or used_bytes+item_bytes>cap.max_bytes then
        -- Fail the entire capture; a caller must NOT ACK capacity exhaustion.
        raise exception 'receipt admission capacity' using errcode='53000';
      end if;
      insert into wa_candidate.receipts(route_id,fingerprint,payload)
        values(r,h,item) returning id into receipt_id;
      used_rows:=used_rows+1; used_bytes:=used_bytes+item_bytes;
    end if;
    result:=array_append(result,receipt_id);
  end loop;
  return result;
end $$;
create or replace function wa_candidate.claim(r uuid) returns table(receipt_id bigint, fence bigint, event jsonb)
language sql security definer set search_path=pg_catalog,wa_candidate as $$
  with next as (
    select q.id from wa_candidate.receipts q
    join wa_candidate.routes a on a.route_id=q.route_id
    left join wa_candidate.capture_limits l on l.route_id=q.route_id
    where q.route_id=r and a.enabled and q.retain_until>clock_timestamp()
      and q.attempts<coalesce(l.max_attempts,8)
      and ((q.state='pending' and q.available_at<=clock_timestamp())
        or (q.state='leased' and q.lease_until<=clock_timestamp()))
    order by q.id limit 1 for update of q skip locked
  )
  update wa_candidate.receipts q set state='leased', generation=q.generation+1,
    attempts=q.attempts+1, lease_until=least(q.retain_until,clock_timestamp()+interval '2 minutes')
    from next where q.id=next.id returning q.id,q.generation,q.payload
$$;
create or replace function wa_candidate.finish(r uuid, i bigint, f bigint, outcome text) returns boolean
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
begin
  if outcome is null or outcome not in ('committed','quarantine','retry') then
    raise exception 'invalid outcome' using errcode='22023';
  end if;
  update wa_candidate.receipts q set
    state=case outcome when 'retry' then 'pending' else outcome end,
    reason=case outcome when 'quarantine' then 'unsupported' when 'retry' then 'transient' else null end,
    payload=case outcome when 'committed' then null else q.payload end,
    terminal_at=case outcome when 'committed' then clock_timestamp() else null end,
    lease_until=null,
    available_at=clock_timestamp()+make_interval(secs=>least(3600,30*(2^least(q.attempts,7)))::integer)
    where q.route_id=r and q.id=i and q.generation=f and q.state='leased'
      and q.lease_until>clock_timestamp() and q.retain_until>clock_timestamp()
      and exists(select 1 from wa_candidate.routes a where a.route_id=r and a.enabled);
  return found;
end $$;
-- Bounded maintenance. Exhausted items remain recoverable before payload TTL.
create or replace function wa_candidate.expire() returns bigint
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare n bigint;
begin
  with next as (
    select id from wa_candidate.receipts
    where payload is not null and retain_until<=clock_timestamp()
    order by retain_until,id limit 100 for update skip locked
  )
  update wa_candidate.receipts q set state='expired',payload=null,lease_until=null,
    reason='retention_expired',terminal_at=clock_timestamp() from next where q.id=next.id;
  get diagnostics n=row_count; return n;
end $$;
create function wa_candidate.exhaust() returns bigint
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare n bigint;
begin
  with next as (
    select q.id from wa_candidate.receipts q
    left join wa_candidate.capture_limits l on q.route_id=l.route_id
    where q.attempts>=coalesce(l.max_attempts,8) and q.retain_until>clock_timestamp()
      and ((q.state='leased' and q.lease_until<=clock_timestamp())
        or (q.state='pending' and q.available_at<=clock_timestamp()))
    order by q.id limit 100 for update of q skip locked
  )
  update wa_candidate.receipts q set state='quarantine',lease_until=null,reason='retries_exhausted'
    from next where q.id=next.id;
  get diagnostics n=row_count; return n;
end $$;
-- Committed receipts are only transport tombstones. Existing canonical ID
-- dedupe must remain after purge. Never purge unresolved expiry automatically.
-- Serialize with capture to avoid deleting a tombstone just as it is reused.
create function wa_candidate.purge_committed(r uuid) returns bigint
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare n bigint;
begin
  perform 1 from wa_candidate.capture_limits where route_id=r for update;
  if not found then return 0; end if;
  with next as (
    select id from wa_candidate.receipts
    where route_id=r and state='committed' and terminal_at<clock_timestamp()-interval '30 days'
    order by terminal_at,id limit 100 for update skip locked
  )
  delete from wa_candidate.receipts q using next where q.id=next.id;
  get diagnostics n=row_count; return n;
end $$;
revoke all on function wa_candidate.exhaust(),wa_candidate.purge_committed(uuid) from public,wa_candidate_backend,wa_candidate_artist;
grant execute on function wa_candidate.expire(),wa_candidate.exhaust(),wa_candidate.purge_committed(uuid) to wa_candidate_maintenance;
