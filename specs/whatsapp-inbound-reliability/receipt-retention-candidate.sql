-- Offline proof only. Unresolved children block parent purge. Preserve
-- exact-redelivery detection until a group can be removed as a whole.
create or replace function wa_candidate.purge_committed(r uuid) returns bigint
language plpgsql security definer set search_path=pg_catalog,wa_candidate as $$
declare p bigint; n bigint; expected integer; actual integer;
begin
  perform 1 from wa_candidate.capture_limits where route_id=r for update;
  if not found then return 0; end if;
  select q.id,q.transfer_count into p,expected
  from wa_candidate.receipts q
  where q.route_id=r and q.parent_id is null and q.state='committed'
    and q.terminal_at<clock_timestamp()-interval '30 days'
    and not exists(select 1 from wa_candidate.receipts c where c.parent_id=q.id
      and (c.state<>'committed' or c.terminal_at is null
        or c.terminal_at>=clock_timestamp()-interval '30 days'))
    and (q.transfer_count is null or q.transfer_count=(
      select count(*) from wa_candidate.receipts c where c.parent_id=q.id))
  order by q.terminal_at,q.id limit 1 for update of q skip locked;
  if not found then return 0; end if;
  -- Never silently delete a group whose integrity or route is inconsistent.
  select count(*) into actual from wa_candidate.receipts c
    where c.parent_id=p and c.route_id=r and c.state='committed'
      and c.terminal_at<clock_timestamp()-interval '30 days';
  if actual<>coalesce(expected,0) then
    raise exception 'receipt group integrity' using errcode='23514';
  end if;
  -- The only other allowed child mutators target non-committed states.
  -- Admission guard serializes redelivery and split admission.
  delete from wa_candidate.receipts where parent_id=p and route_id=r and state='committed';
  get diagnostics n=row_count;
  if n<>actual then raise exception 'receipt group changed' using errcode='40001'; end if;
  delete from wa_candidate.receipts where id=p and route_id=r and state='committed';
  if not found then raise exception 'receipt group changed' using errcode='40001'; end if;
  return n+1;
end $$;
