\set ON_ERROR_STOP on
begin;
\ir recovery-catchup.sql
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label)
values('f1573200-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_catchup_synthetic','{}',true,'catchup@example.test');
do $$
declare a uuid:='a1111111-1111-4111-8111-111111111111'; acc uuid:='f1573200-0000-4000-8000-000000000002';
 b uuid:='f1573200-0000-4000-8000-000000000003'; g uuid:='f1573200-0000-4000-8000-000000000004';
 r jsonb; blocked boolean; outcome text;
begin
 perform muse_inbound.enroll_gmail_initial(a,'google_gmail_catchup_synthetic','catchup@example.test','synthetic-catchup-subject','100',acc,b,g);
 blocked:=false;
 begin perform muse_inbound.claim_recovery_catchup(b,g);
 exception when raise_exception then if sqlerrm<>'stale_recovery' then raise; end if; blocked:=true; end;
 if not blocked then raise exception 'catchup before inventory'; end if;
 r:=muse_inbound.claim_recovery_inventory(b);
 perform muse_inbound.commit_recovery_inventory(b,g,0,1,'100',null,null,'[{"message_id":"msg1","thread_id":"thr1"}]');
 r:=muse_inbound.claim_recovery_catchup(b,g);
 if r->>'state'<>'claimed' or r->'checkpoint'->>'start'<>'100' then raise exception 'frozen anchor lost'; end if;
 r:=muse_inbound.claim_recovery_catchup(b,g);
 if r->>'state'<>'idle' then raise exception 'duplicate lease'; end if;
 outcome:=muse_inbound.commit_recovery_catchup(b,g,0,1,'100',null,'100','p1','[{"message_id":"msg1","thread_id":"thr1"},{"message_id":"msg2","thread_id":"thr2"}]');
 if outcome<>'committed' then raise exception 'page failed'; end if;
 r:=muse_inbound.claim_recovery_catchup(b,g);
 if r->>'revision'<>'1' or r->>'epoch'<>'2' or r->'checkpoint'->>'page'<>'p1' then raise exception 'lost continuation'; end if;
 blocked:=false;
 begin perform muse_inbound.commit_recovery_catchup(b,g,0,1,'100',null,'120',null,'[]');
 exception when raise_exception then if sqlerrm<>'stale_catchup' then raise; end if; blocked:=true; end;
 if not blocked then raise exception 'stale commit'; end if;
 perform muse_inbound.commit_recovery_catchup(b,g,1,2,'100','p1','100','p2','[]');
 r:=muse_inbound.claim_recovery_catchup(b,g);
 blocked:=false;
 begin perform muse_inbound.commit_recovery_catchup(b,g,2,3,'100','p2','100','p1','[]');
 exception when raise_exception then if sqlerrm<>'catchup_token_cycle' then raise; end if; blocked:=true; end;
 if not blocked then raise exception 'token cycle accepted'; end if;
 perform muse_inbound.commit_recovery_catchup(b,g,2,3,'100','p2','120',null,'[{"message_id":"msg3","thread_id":"thr3"}]');
 r:=muse_inbound.claim_recovery_catchup(b,g);
 if r->>'reason'<>'awaiting_review' then raise exception 'terminal review missing'; end if;
 if not exists(select 1 from muse_inbound.bindings where id=b and gap and cursor='100' and revision=0)
 or (select count(*) from muse_inbound.messages where account_id=acc)<>3 then raise exception 'cursor/dedup failure'; end if;
 r:=muse_inbound.claim_gmail_page(a,acc);
 if r->>'state'<>'reconciliation_required' then raise exception 'normal capture unblocked'; end if;
 raise notice 'Catchup from frozen anchor, replay fencing and terminal gap verified';
end;
$$;
rollback;
