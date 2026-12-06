\set ON_ERROR_STOP on
begin;
\ir queue-candidate.sql
\ir gmail-lease-candidate.sql
do $$
declare
  a uuid := '10000000-0000-0000-0000-000000000001';
  b uuid := '10000000-0000-0000-0000-000000000002';
  artist_a uuid := '20000000-0000-0000-0000-000000000001';
  artist_b uuid := '20000000-0000-0000-0000-000000000002';
  binding uuid := '30000000-0000-0000-0000-000000000001';
  result jsonb;
  outcome text;
  rejected boolean;
begin
  insert into muse_inbound_candidate.accounts values
    (a,artist_a,'gmail','synthetic-account'),(b,artist_b,'gmail','other-account');
  insert into muse_inbound_candidate.bindings(id,account_id,active,cursor,lease_epoch,lease_until)
    values(binding,a,true,'100',1,clock_timestamp()-interval '1 second');
  result := muse_inbound_candidate.claim_gmail_page(artist_b,a);
  if result->>'state' <> 'scope_denied' then raise exception 'cross artist claim'; end if;
  result := muse_inbound_candidate.claim_gmail_page(artist_b,b);
  if result->>'state' <> 'reconciliation_required' then raise exception 'missing baseline silently initialized'; end if;
  result := muse_inbound_candidate.claim_gmail_page(artist_a,a);
  if result->>'state' <> 'claimed' or result->>'lease_epoch' <> '2'
     or result->'checkpoint' <> '{"start":"100","page":null}'::jsonb
     or result->>'revision' <> '0' then raise exception 'claim shape'; end if;
  result := muse_inbound_candidate.claim_gmail_page(artist_a,a);
  if result->>'state' <> 'idle' then raise exception 'live lease duplicated'; end if;
  outcome := muse_inbound_candidate.finish_gmail_page(binding,0,2,'100',null,'100','next',
     '[{"message_id":"msg1","thread_id":"thr1"}]');
  if outcome <> 'committed' then raise exception 'commit receipt'; end if;
  result := muse_inbound_candidate.claim_gmail_page(artist_a,a);
  if result->>'state' <> 'claimed' or result->>'lease_epoch' <> '3'
     or result->>'revision' <> '1' or result->'checkpoint' <> '{"start":"100","page":"next"}'::jsonb
  then raise exception 'lease not released or continuation lost'; end if;
  rejected := false;
  begin
    perform muse_inbound_candidate.record_gmail_gap(binding,0,2,'100',null);
  exception when raise_exception then
    if sqlerrm <> 'stale_binding' then raise; end if;
    rejected:=true;
  end;
  if not rejected then raise exception 'stale gap accepted'; end if;
  outcome := muse_inbound_candidate.record_gmail_gap(binding,1,3,'100','next');
  if outcome <> 'recorded' then raise exception 'gap receipt'; end if;
  result := muse_inbound_candidate.claim_gmail_page(artist_a,a);
  if result->>'state' <> 'reconciliation_required' then raise exception 'gap not fenced'; end if;
  if not exists(select 1 from muse_inbound_candidate.bindings where id=binding and cursor='100' and page='next' and gap and revision=2)
     or (select count(*) from muse_inbound_candidate.messages where account_id=a) <> 1
  then raise exception 'gap lost checkpoint or message'; end if;
  rejected := false;
  begin
    perform muse_inbound_candidate.finish_gmail_page(binding,1,3,'100','next','200',null,'[]');
  exception when raise_exception then
    if sqlerrm <> 'stale_binding' then raise; end if;
    rejected:=true;
  end;
  if not rejected then raise exception 'gap lease reused'; end if;
  if exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(role_name)
    where has_function_privilege(r.role_name,'muse_inbound_candidate.claim_gmail_page(uuid,uuid)','EXECUTE')
       or has_function_privilege(r.role_name,'muse_inbound_candidate.finish_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)','EXECUTE')
       or has_function_privilege(r.role_name,'muse_inbound_candidate.record_gmail_gap(uuid,bigint,bigint,text,text)','EXECUTE'))
  then raise exception 'lease function privilege leak'; end if;
  raise notice 'Gmail lease and gap candidate assertions passed';
end;
$$;
rollback;
