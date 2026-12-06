\set ON_ERROR_STOP on
begin;
\ir queue-candidate.sql
do $$
declare
  a uuid := '10000000-0000-0000-0000-000000000001';
  b uuid := '10000000-0000-0000-0000-000000000002';
  c uuid := '10000000-0000-0000-0000-000000000003';
  d uuid := '10000000-0000-0000-0000-000000000004';
  artist_a uuid := '20000000-0000-0000-0000-000000000001';
  artist_b uuid := '20000000-0000-0000-0000-000000000002';
  g1 uuid := '30000000-0000-0000-0000-000000000001';
  g2 uuid := '30000000-0000-0000-0000-000000000002';
  other_artist uuid := '30000000-0000-0000-0000-000000000003';
  other_account uuid := '30000000-0000-0000-0000-000000000004';
  meta uuid := '30000000-0000-0000-0000-000000000005';
  refs jsonb := '[{"message_id":"msg1","thread_id":"thr1"}]';
  rejected boolean;
begin
  insert into muse_inbound_candidate.accounts values
    (a,artist_a,'gmail','synthetic-account'),
    (b,artist_b,'gmail','synthetic-account'),
    (c,artist_a,'gmail','other-account'),
    (d,artist_a,'instagram','synthetic-account');
  insert into muse_inbound_candidate.bindings(id,account_id,active,cursor,lease_epoch,lease_until) values
    (g1,a,true,'100',1,clock_timestamp()+interval '1 hour'),
    (g2,a,false,'100',2,clock_timestamp()+interval '1 hour'),
    (other_artist,b,true,'100',1,clock_timestamp()+interval '1 hour'),
    (other_account,c,true,'100',1,clock_timestamp()+interval '1 hour'),
    (meta,d,true,'100',1,clock_timestamp()+interval '1 hour');

  perform muse_inbound_candidate.commit_gmail_page(g1,0,1,'100','','100','next',refs);
  perform muse_inbound_candidate.commit_gmail_page(g1,1,1,'100','next','200','',refs);
  if (select count(*) from muse_inbound_candidate.messages where account_id=a) <> 1
     or (select revision from muse_inbound_candidate.bindings where id=g1) <> 2 then
    raise exception 'duplicate/page invariant failed';
  end if;

  -- Failure after a new insert must roll back both that insert and checkpoint.
  rejected := false;
  begin
    perform muse_inbound_candidate.commit_gmail_page(g1,2,1,'200','','300','',
      '[{"message_id":"msg2","thread_id":"thr2"},{"message_id":"msg1","thread_id":"other"}]');
  exception when raise_exception then
    if sqlerrm <> 'thread_conflict' then raise; end if;
    rejected := true;
  end;
  if not rejected or exists(select 1 from muse_inbound_candidate.messages where message_id='msg2')
     or (select cursor from muse_inbound_candidate.bindings where id=g1) <> '200' then
    raise exception 'atomic conflict rollback failed';
  end if;

  -- Reconnect same verified provider account: two observations, one canonical message.
  update muse_inbound_candidate.bindings set active=false where id=g1;
  update muse_inbound_candidate.bindings set active=true where id=g2;
  perform muse_inbound_candidate.commit_gmail_page(g2,0,2,'100','','200','',refs);
  if (select count(*) from muse_inbound_candidate.observations where account_id=a) <> 2
     or (select count(*) from muse_inbound_candidate.messages where account_id=a and state='pending_review') <> 1 then
    raise exception 'reconnect canonical identity failed';
  end if;
  rejected := false;
  begin
    perform muse_inbound_candidate.commit_gmail_page(g1,2,1,'200','','300','',refs);
  exception when raise_exception then
    if sqlerrm <> 'stale_binding' then raise; end if;
    rejected := true;
  end;
  if not rejected then raise exception 'inactive binding accepted'; end if;

  -- Independent accounts/artists can have the same provider message ID.
  perform muse_inbound_candidate.commit_gmail_page(other_artist,0,1,'100','','200','',refs);
  perform muse_inbound_candidate.commit_gmail_page(other_account,0,1,'100','','200','',refs);
  if (select count(*) from muse_inbound_candidate.messages) <> 3 then
    raise exception 'artist or account isolation failed';
  end if;

  rejected := false;
  begin
    perform muse_inbound_candidate.commit_gmail_page(meta,0,1,'100','','200','',refs);
  exception when raise_exception then
    if sqlerrm <> 'unknown_scope' then raise; end if;
    rejected := true;
  end;
  if not rejected then raise exception 'Meta admitted to Gmail path'; end if;

  -- Lease expiry and stale revision must not advance the cursor.
  update muse_inbound_candidate.bindings set lease_until=clock_timestamp()-interval '1 second' where id=g2;
  rejected := false;
  begin
    perform muse_inbound_candidate.commit_gmail_page(g2,1,2,'200','','300','',refs);
  exception when raise_exception then
    if sqlerrm <> 'stale_binding' then raise; end if;
    rejected := true;
  end;
  if not rejected or (select cursor from muse_inbound_candidate.bindings where id=g2) <> '200' then
    raise exception 'expired lease accepted';
  end if;

  rejected := false;
  begin
    perform muse_inbound_candidate.commit_gmail_page(other_account,0,1,'100','','300','',refs);
  exception when raise_exception then
    if sqlerrm <> 'stale_binding' then raise; end if;
    rejected := true;
  end;
  if not rejected then raise exception 'stale revision accepted'; end if;

  -- Browser and service roles have no candidate table or function permissions.
  if exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(role_name)
    where has_schema_privilege(r.role_name,'muse_inbound_candidate','USAGE')
       or has_table_privilege(r.role_name,'muse_inbound_candidate.messages','SELECT')
       or has_function_privilege(r.role_name,'muse_inbound_candidate.commit_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)','EXECUTE')) then
    raise exception 'candidate privilege leak';
  end if;
  raise notice 'PostgreSQL candidate assertions passed';
end;
$$;
rollback;
