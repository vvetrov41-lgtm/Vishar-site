\set ON_ERROR_STOP on
begin;
\ir recovery-generations.sql
\ir recovery-identity.sql
\ir ../recovery-catchup.sql
\ir recovery-catchup-fence.sql
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label) values ('a1573d00-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_identity_synthetic','{}',true,'identity-synthetic@example.test');
do $$
declare i uuid:='a1573d00-0000-4000-8000-000000000001';a uuid:='a1573d00-0000-4000-8000-000000000002';b uuid:='a1573d00-0000-4000-8000-000000000003';g uuid:='a1573d00-0000-4000-8000-000000000004';v1 uuid:='a1573d00-0000-4000-8000-000000000005';v2 uuid:='a1573d00-0000-4000-8000-000000000006';g2 uuid:='a1573d00-0000-4000-8000-000000000007';s text:='synthetic-google-subject';d text;r jsonb;
begin
 d:=encode(sha256(convert_to('google:'||s,'UTF8')),'hex');
 perform muse_inbound.enroll_gmail_initial('a1111111-1111-4111-8111-111111111111','google_gmail_identity_synthetic','identity-synthetic@example.test',s,'100',a,b,g);
 begin perform muse_inbound.start_recovery_proof_candidate(b,g,'100',v1,s);raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'credential_unverified' then raise;end if;end;
 raise notice 'IDENTITY_PROOF no authoritative credential: denied';
 insert into muse_inbound.credential_proof_candidate values(i,v1,d);
 begin perform muse_inbound.start_recovery_proof_candidate(b,g,'100',v1,'different-subject');raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'credential_unverified' then raise;end if;end;
 raise notice 'IDENTITY_PROOF same mailbox different subject: denied';
 if muse_inbound.start_recovery_proof_candidate(b,g,'100',v1,s)<>'existing' then raise exception 'initial proof';end if;
 r:=muse_inbound.claim_recovery_proof_candidate(b,g,v1,s);
 if r->>'state'<>'claimed' then raise exception 'claim failed';end if;
 raise notice 'IDENTITY_PROOF initial generation attested and claimed';
 if muse_inbound.commit_recovery_proof_candidate(b,g,v1,s,0,1,'100',null,'token1','[{"message_id":"msg1","thread_id":"thr1"}]')<>'committed' then raise exception 'commit failed';end if;
 r:=muse_inbound.claim_recovery_proof_candidate(b,g,v1,s);
 -- Existing unversioned connect updates configuration even for same email.
 update public.artist_integrations set configuration=configuration where id=i;
 if exists(select 1 from muse_inbound.credential_proof_candidate where integration_id=i) then raise exception 'legacy writer retained proof';end if;
 begin perform muse_inbound.commit_recovery_proof_candidate(b,g,v1,s,1,2,'100','token1',null,'[{"message_id":"bad1","thread_id":"thr1"}]');raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'credential_unverified' then raise;end if;end;
 raise notice 'IDENTITY_PROOF legacy same-label reconnect invalidates in-flight write';
 insert into muse_inbound.credential_proof_candidate values(i,v2,d);
 begin perform muse_inbound.claim_recovery_proof_candidate(b,g,v1,s);raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'credential_unverified' then raise;end if;end;
 begin perform muse_inbound.start_recovery_proof_candidate(b,g,'100',v2,s);raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'recovery_credential_changed' then raise;end if;end;
 raise notice 'IDENTITY_PROOF rotated credential cannot inherit old recovery';
 if (select count(*) from muse_inbound.messages where account_id=a)<>1 or not exists(select 1 from muse_inbound.bindings where id=b and gap and cursor='100') then raise exception 'old write or gap changed';end if;
 raise notice 'IDENTITY_PROOF old canonical audit preserved';
 -- Synthetic later gap only; not an authorized resume path.
 update muse_inbound.bindings set revision=2,cursor='200',page='',gap=true where id=b;
 if muse_inbound.start_recovery_proof_candidate(b,g2,'300',v2,s)<>'started' then raise exception 'new proof failed';end if;
 r:=muse_inbound.claim_recovery_proof_candidate(b,g2,v2,s);
 if r->>'state'<>'claimed' then raise exception 'second claim';end if;
 insert into muse_inbound.recovery_tokens select g2,sha256(convert_to('synthetic-'||n,'UTF8')) from generate_series(1,256)n;
 if muse_inbound.commit_recovery_proof_candidate(b,g2,v2,s,0,1,'300',null,'overflow','[{"message_id":"bad2","thread_id":"thr1"}]')<>'page_budget_held' then raise exception 'page cap not held';end if;
 if (select count(*) from muse_inbound.recovery_tokens where generation=g2)<>256 or (select count(*) from muse_inbound.messages where account_id=a)<>1 then raise exception 'cap wrote refs';end if;
 raise notice 'IDENTITY_PROOF 256-page candidate ceiling preserves evidence';
 -- Terminal page is permitted at the cap, with original lease still valid.
 if muse_inbound.commit_recovery_proof_candidate(b,g2,v2,s,0,1,'300',null,null,'[{"message_id":"msg2","thread_id":"thr1"}]')<>'committed' then raise exception 'terminal at cap failed';end if;
 raise notice 'IDENTITY_PROOF terminal at ceiling remains possible';
 r:=muse_inbound.claim_catchup_proof_candidate(b,g2,v2,s);
 if r->>'state'<>'claimed' or r->'checkpoint'->>'start'<>'300' then raise exception 'catchup anchor';end if;
 insert into muse_inbound.catchup_tokens select g2,sha256(convert_to('synthetic-catchup-'||n,'UTF8')) from generate_series(1,256)n;
 if muse_inbound.commit_catchup_proof_candidate(b,g2,v2,s,0,1,'300',null,'300','overflow','[{"message_id":"bad3","thread_id":"thr1"}]')<>'page_budget_held' then raise exception 'catchup cap';end if;
 if (select count(*) from muse_inbound.catchup_tokens where generation=g2)<>256 or (select count(*) from muse_inbound.messages where account_id=a)<>2 then raise exception 'catchup cap wrote refs';end if;
 raise notice 'IDENTITY_PROOF catchup ceiling preserves evidence';
 update public.artist_integrations set configuration=configuration where id=i;
 begin perform muse_inbound.commit_catchup_proof_candidate(b,g2,v2,s,0,1,'300',null,'350',null,'[]');raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'credential_unverified' then raise;end if;end;
 begin perform muse_inbound.expire_catchup_proof_candidate(b,g2,v2,s,0,1,'300',null);raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'credential_unverified' then raise;end if;end;
 if not exists(select 1 from muse_inbound.recovery_catchup where generation=g2 and state='catchup' and cursor='300' and revision=0) then raise exception 'stale catchup mutated';end if;
 raise notice 'IDENTITY_PROOF stale catchup commit and expiry rejected';
 -- Restore only the synthetic publisher fixture to test unrelated later budget.
 insert into muse_inbound.credential_proof_candidate values(i,v2,d);

 insert into muse_inbound.recovery_inventory(generation,binding_id,anchor,original_revision,original_cursor,original_page)
 select gen_random_uuid(),b,'300',n,'200','' from generate_series(3,8)n;
 update muse_inbound.bindings set revision=9,cursor='400',page='',gap=true where id=b;
 if muse_inbound.start_recovery_proof_candidate(b,gen_random_uuid(),'500',v2,s)<>'generation_budget_held' then raise exception 'generation cap';end if;
 if (select count(*) from muse_inbound.recovery_inventory where binding_id=b)<>8 or not exists(select 1 from muse_inbound.bindings where id=b and gap and cursor='400') then raise exception 'audit evicted or gap reset';end if;
 raise notice 'IDENTITY_PROOF eight-generation candidate ceiling preserves all audit';
 update public.artist_integrations set is_enabled=false where id=i;
 begin perform muse_inbound.claim_recovery_proof_candidate(b,g2,v2,s);raise exception 'unexpected success';exception when insufficient_privilege then null;end;
 raise notice 'IDENTITY_PROOF disabled route denied';
 if exists(select 1 from (values('anon'),('authenticated'),('service_role')) x(role_name) where has_table_privilege(x.role_name,'muse_inbound.credential_proof_candidate','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege(x.role_name,'muse_inbound.recovery_credential_candidate','SELECT,INSERT,UPDATE,DELETE') or has_function_privilege(x.role_name,'muse_inbound.claim_recovery_proof_candidate(uuid,uuid,uuid,text)','EXECUTE')) then raise exception 'ACL leak';end if;
 raise notice 'IDENTITY_PROOF private ACL retained';
end;$$;
rollback;
