\set ON_ERROR_STOP on
begin;
\ir recovery-inventory.sql
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label)
values('f1556000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_recovery_synthetic','{}',true,'recovery@example.test');
insert into muse_inbound.accounts values('f1556000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','gmail','synthetic-recovery');
insert into muse_inbound.bindings(id,account_id,active,cursor,page,revision,lease_epoch,lease_until,gap)
values('f1556000-0000-4000-8000-000000000003','f1556000-0000-4000-8000-000000000002',true,'100','old',5,7,clock_timestamp()-interval '1 second',true);
insert into muse_inbound.gmail_routes values('f1556000-0000-4000-8000-000000000003','f1556000-0000-4000-8000-000000000001','recovery@example.test');
do $$
declare b uuid:='f1556000-0000-4000-8000-000000000003'; g uuid:='f1556000-0000-4000-8000-000000000004'; r jsonb; outcome text; rejected boolean;
begin
 outcome:=muse_inbound.start_recovery_inventory(b,g,'200');
 if outcome<>'started' then raise exception 'start failed'; end if;
 outcome:=muse_inbound.start_recovery_inventory(b,g,'200');
 if outcome<>'existing' then raise exception 'start replay failed'; end if;
 r:=muse_inbound.claim_recovery_inventory(b);
 if r->>'state'<>'claimed' or r->'checkpoint'->>'anchor'<>'200' or r->>'epoch'<>'1' then raise exception 'claim failed'; end if;
 r:=muse_inbound.claim_recovery_inventory(b);
 if r->>'state'<>'idle' then raise exception 'duplicate lease'; end if;
 outcome:=muse_inbound.commit_recovery_inventory(b,g,0,1,'200',null,'next-a','[{"message_id":"msg1","thread_id":"thr1"}]');
 if outcome<>'committed' then raise exception 'commit failed'; end if;
 r:=muse_inbound.claim_recovery_inventory(b);
 if r->>'revision'<>'1' or r->>'epoch'<>'2' or r->'checkpoint'->>'page'<>'next-a' then raise exception 'continuation failed'; end if;
 rejected:=false;
 begin perform muse_inbound.commit_recovery_inventory(b,g,0,1,'200',null,'bad','[]');
 exception when raise_exception then if sqlerrm<>'stale_recovery' then raise; end if; rejected:=true; end;
 if not rejected then raise exception 'stale accepted'; end if;
 outcome:=muse_inbound.commit_recovery_inventory(b,g,1,2,'200','next-a','next-b','[{"message_id":"msg1","thread_id":"thr1"}]');
 r:=muse_inbound.claim_recovery_inventory(b);
 rejected:=false;
 begin perform muse_inbound.commit_recovery_inventory(b,g,2,3,'200','next-b','next-a','[]');
 exception when raise_exception then if sqlerrm<>'inventory_token_cycle' then raise; end if; rejected:=true; end;
 if not rejected then raise exception 'cycle accepted'; end if;
 rejected:=false;
 begin perform muse_inbound.commit_recovery_inventory(b,g,2,3,'200','next-b',null,'[{"message_id":"msg2","thread_id":"thr2"},{"message_id":"msg1","thread_id":"bad1"}]');
 exception when raise_exception then if sqlerrm<>'thread_conflict' then raise; end if; rejected:=true; end;
 if not rejected or exists(select 1 from muse_inbound.messages where message_id='msg2') then raise exception 'conflict was not atomic'; end if;
 outcome:=muse_inbound.commit_recovery_inventory(b,g,2,3,'200','next-b',null,'[{"message_id":"msg2","thread_id":"thr2"}]');
 r:=muse_inbound.claim_recovery_inventory(b);
 if r->>'reason'<>'inventory_exhausted_not_reconciled' then raise exception 'terminal recovery not fenced'; end if;
 if not exists(select 1 from muse_inbound.bindings where id=b and cursor='100' and page='old' and revision=5 and gap)
 then raise exception 'normal cursor reset'; end if;
 r:=muse_inbound.claim_gmail_page('a1111111-1111-4111-8111-111111111111','f1556000-0000-4000-8000-000000000002');
 if r->>'state'<>'reconciliation_required' then raise exception 'normal capture unblocked'; end if;
 if (select count(*) from muse_inbound.messages where account_id='f1556000-0000-4000-8000-000000000002')<>2 then raise exception 'dedup failed'; end if;
 if exists(select 1 from (values('anon'),('authenticated'),('service_role')) x(role_name)
 where has_function_privilege(x.role_name,'muse_inbound.claim_recovery_inventory(uuid)','EXECUTE')
 or has_table_privilege(x.role_name,'muse_inbound.recovery_inventory','SELECT'))
 then raise exception 'recovery grant leak'; end if;
 raise notice 'Recovery inventory durable fencing assertions passed';
end;
$$;
rollback;
