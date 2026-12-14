\set ON_ERROR_STOP on
begin;
\ir recovery-generations.sql
\ir ../recovery-catchup.sql
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label) values ('a1573b00-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_repeat_synthetic','{}',true,'repeat-synthetic@example.test');
do $$
declare b uuid:='a1573b00-0000-4000-8000-000000000003';a uuid:='a1573b00-0000-4000-8000-000000000002';g1 uuid:='a1573b00-0000-4000-8000-000000000004';g2 uuid:='a1573b00-0000-4000-8000-000000000005';g3 uuid:='a1573b00-0000-4000-8000-000000000006';r jsonb; old muse_inbound.recovery_inventory%rowtype;res text;
begin
 r:=muse_inbound.enroll_gmail_initial('a1111111-1111-4111-8111-111111111111','google_gmail_repeat_synthetic','repeat-synthetic@example.test','synthetic-repeat-subject','100',a,b,g1);
 if r->>'state'<>'enrolled_pending_recovery' then raise exception 'initial enrollment failed';end if;
 raise notice 'REENTRY_PROOF initial enrollment';
 if muse_inbound.start_recovery_inventory(b,g1,'100')<>'existing' then raise exception 'idempotence';end if;
 begin perform muse_inbound.start_recovery_inventory(b,g2,'100');raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'recovery_already_exists' then raise;end if;end;
 raise notice 'REENTRY_PROOF one generation per gap revision';
 r:=muse_inbound.claim_recovery_inventory(b);
 if r->'checkpoint'->>'generation'<>g1::text then raise exception 'wrong generation';end if;
 res:=muse_inbound.commit_recovery_inventory(b,g1,0,1,'100',null,'token1','[{"message_id":"msg1","thread_id":"thr1"}]');
 if res<>'committed' then raise exception 'first commit';end if;
 r:=muse_inbound.claim_recovery_inventory(b);
 res:=muse_inbound.commit_recovery_inventory(b,g1,1,2,'100','token1',null,'[]');
 if res<>'committed' then raise exception 'first terminal';end if;
 select * into strict old from muse_inbound.recovery_inventory where generation=g1;
 raise notice 'REENTRY_PROOF first inventory and audit retained';
 r:=muse_inbound.claim_recovery_catchup(b,g1);
 if r->'checkpoint'->>'start'<>'100' then raise exception 'first catchup anchor';end if;
 if muse_inbound.commit_recovery_catchup(b,g1,0,1,'100',null,'150',null,'[]')<>'committed' then raise exception 'first catchup terminal';end if;
 raise notice 'REENTRY_PROOF first catchup terminal retains gap';
 -- ONLY emulate a later gap in a synthetic fixture. No new resume API.
 update muse_inbound.bindings set revision=2,cursor='200',page='',gap=true,lease_until=clock_timestamp()-interval '1 second' where id=b;
 r:=muse_inbound.claim_recovery_inventory(b);
 if r->>'reason'<>'recovery_unavailable' then raise exception 'old generation claimed';end if;
 begin perform muse_inbound.start_recovery_inventory(b,g1,'300');raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'recovery_generation_reused' then raise;end if;end;
 raise notice 'REENTRY_PROOF old generation cannot be reused';
 begin perform muse_inbound.enroll_gmail_initial('a1111111-1111-4111-8111-111111111111','google_gmail_repeat_synthetic','repeat-synthetic@example.test','synthetic-repeat-subject','300',a,b,g2);raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'enrollment_requires_review' then raise;end if;end;
 raise notice 'REENTRY_PROOF no stale enrollment replay before new recovery';
 if muse_inbound.start_recovery_inventory(b,g2,'300')<>'started' then raise exception 'second generation failed';end if;
 if muse_inbound.start_recovery_inventory(b,g2,'300')<>'existing' then raise exception 'second replay failed';end if;
 raise notice 'REENTRY_PROOF second generation created idempotently';
 r:=muse_inbound.enroll_gmail_initial('a1111111-1111-4111-8111-111111111111','google_gmail_repeat_synthetic','repeat-synthetic@example.test','synthetic-repeat-subject','300',a,b,g2);
 if r->>'generation'<>g2::text or (select generation from muse_inbound.gmail_enrollment where binding_id=b)<>g1 then raise exception 'enrollment provenance lost';end if;
 raise notice 'REENTRY_PROOF current replay with immutable initial provenance';
 r:=muse_inbound.claim_recovery_inventory(b);
 if r->'checkpoint'->>'generation'<>g2::text or r->>'revision'<>'0' or r->>'epoch'<>'1' then raise exception 'not independent second lease';end if;
 begin perform muse_inbound.commit_recovery_inventory(b,g1,2,2,'100',null,null,'[{"message_id":"bad1","thread_id":"thr1"}]');raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'stale_recovery' then raise;end if;end;
 raise notice 'REENTRY_PROOF late first generation denied';
 res:=muse_inbound.commit_recovery_inventory(b,g2,0,1,'300',null,'token1','[{"message_id":"msg1","thread_id":"thr1"},{"message_id":"msg2","thread_id":"thr1"}]');
 if res<>'committed' then raise exception 'second commit';end if;
 if (select count(*) from muse_inbound.recovery_tokens where generation in(g1,g2))<>2 or (select count(*) from muse_inbound.messages where account_id=a)<>2 then raise exception 'token isolation or dedup failed';end if;
 raise notice 'REENTRY_PROOF separate token namespaces and canonical dedup';
 if (select row_to_json(x) from muse_inbound.recovery_inventory x where generation=g1)::jsonb<>to_jsonb(old) then raise exception 'first generation changed';end if;
 if not exists(select 1 from muse_inbound.bindings where id=b and gap and cursor='200' and revision=2) then raise exception 'normal gap or cursor modified';end if;
 raise notice 'REENTRY_PROOF frozen first audit and original gap unchanged';
 begin perform muse_inbound.start_recovery_inventory(b,g3,'301');raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'recovery_already_exists' then raise;end if;end;
 raise notice 'REENTRY_PROOF no competing third generation';
 begin perform muse_inbound.claim_recovery_catchup(b,g1);raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'stale_recovery' then raise;end if;end;
 r:=muse_inbound.claim_recovery_inventory(b);
 if muse_inbound.commit_recovery_inventory(b,g2,1,2,'300','token1',null,'[]')<>'committed' then raise exception 'second inventory terminal';end if;
 r:=muse_inbound.claim_recovery_catchup(b,g2);
 if r->'checkpoint'->>'start'<>'300' or r->>'epoch'<>'1' then raise exception 'second catchup anchor';end if;
 if muse_inbound.commit_recovery_catchup(b,g2,0,1,'300',null,'350',null,'[]')<>'committed' then raise exception 'second catchup terminal';end if;
 if (select count(*) from muse_inbound.recovery_catchup where generation in(g1,g2) and state='awaiting_review')<>2 or not exists(select 1 from muse_inbound.bindings where id=b and gap and cursor='200' and revision=2) then raise exception 'catchup generations or gap changed';end if;
 raise notice 'REENTRY_PROOF both catchup generations retained, stale catchup denied';
 if exists(select 1 from (values('anon'),('authenticated'),('service_role')) x(role_name) where has_function_privilege(x.role_name,'muse_inbound.start_recovery_inventory(uuid,uuid,text)','EXECUTE') or has_function_privilege(x.role_name,'muse_inbound.claim_recovery_inventory(uuid)','EXECUTE') or has_function_privilege(x.role_name,'muse_inbound.commit_recovery_inventory(uuid,uuid,bigint,bigint,text,text,text,jsonb)','EXECUTE') or has_table_privilege(x.role_name,'muse_inbound.recovery_inventory','SELECT,INSERT,UPDATE,DELETE')) then raise exception 'ACL leak';end if;
 raise notice 'REENTRY_PROOF unchanged private ACL';
end;$$;
rollback;
