\set ON_ERROR_STOP on
begin;
\ir oauth-lifecycle.sql
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label) values ('a1573e00-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_oauth_synthetic','{}',true,'oauth-synthetic@example.test');
do $$
declare u uuid:='a1111111-1111-4111-8111-111111111111';i uuid:='a1573e00-0000-4000-8000-000000000001';a uuid:='a1573e00-0000-4000-8000-000000000002';b uuid:='a1573e00-0000-4000-8000-000000000003';g uuid:='a1573e00-0000-4000-8000-000000000004';x uuid:=gen_random_uuid();y uuid:=gen_random_uuid();z uuid:=gen_random_uuid();w uuid:=gen_random_uuid();s text:='synthetic-subject';
begin
 perform muse_inbound.enroll_gmail_initial(u,'google_gmail_oauth_synthetic','oauth-synthetic@example.test',s,'100',a,b,g);
 if muse_inbound.reserve_oauth_candidate(u,i,x)<>'reserved' or muse_inbound.claim_oauth_candidate(u,i,x)<>'claimed' or muse_inbound.promote_oauth_candidate(u,i,x,s)<>'promoted' then raise exception 'initial failed';end if;
 raise notice 'OAUTH_PROOF initial generation activated';
 if muse_inbound.claim_oauth_candidate(u,i,x)<>'claim_denied' or muse_inbound.promote_oauth_candidate(u,i,x,s)<>'already_active' then raise exception 'replay failed';end if;
 raise notice 'OAUTH_PROOF callback cannot reclaim, lost promotion response recoverable';
 perform muse_inbound.reserve_oauth_candidate(u,i,y);perform muse_inbound.claim_oauth_candidate(u,i,y);
 perform muse_inbound.reserve_oauth_candidate(u,i,z);
 if muse_inbound.promote_oauth_candidate(u,i,y,s)<>'promotion_denied' then raise exception 'old callback accepted';end if;
 if (select current_generation from muse_inbound.oauth_authority_candidate where integration_id=i)<>x then raise exception 'pending changed active';end if;
 raise notice 'OAUTH_PROOF later reservation supersedes slow callback, old active retained';
 if muse_inbound.claim_oauth_candidate(u,i,z)<>'claimed' or muse_inbound.promote_oauth_candidate(u,i,z,'different-subject')<>'subject_changed' then raise exception 'subject check failed';end if;
 if muse_inbound.promote_oauth_candidate(u,i,z,s)<>'promoted' then raise exception 'replacement failed';end if;
 raise notice 'OAUTH_PROOF subject mismatch rejected; valid replacement promoted';
 if muse_inbound.revoke_oauth_candidate(u,i,x)<>'stale' or (select current_generation from muse_inbound.oauth_authority_candidate where integration_id=i)<>z then raise exception 'stale revoke damaged new';end if;
 raise notice 'OAUTH_PROOF old invalid_grant cannot revoke current';
 perform muse_inbound.reserve_oauth_candidate(u,i,w);perform muse_inbound.claim_oauth_candidate(u,i,w);
 if muse_inbound.revoke_oauth_candidate(u,i,z)<>'revoked' or muse_inbound.promote_oauth_candidate(u,i,w,s)<>'promotion_denied' then raise exception 'revocation fence';end if;
 raise notice 'OAUTH_PROOF current revoke fences pending callback';
 begin perform muse_inbound.reserve_oauth_candidate(u,i,x);raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'generation_reused' then raise;end if;end;
 raise notice 'OAUTH_PROOF retired generation cannot be reused';
 w:=gen_random_uuid();perform muse_inbound.reserve_oauth_candidate(u,i,w);
 update muse_inbound.oauth_attempt_candidate set expires_at=clock_timestamp()-interval '1 second' where generation=w;
 if muse_inbound.claim_oauth_candidate(u,i,w)<>'claim_denied' then raise exception 'expired claim accepted';end if;
 raise notice 'OAUTH_PROOF expired reservation denied';
 begin perform muse_inbound.reserve_oauth_candidate('a2222222-2222-4222-8222-222222222222',i,gen_random_uuid());raise exception 'unexpected success';exception when insufficient_privilege then null;end;
 if exists(select 1 from (values('anon'),('authenticated'),('service_role')) q(role_name) where has_table_privilege(q.role_name,'muse_inbound.oauth_attempt_candidate','SELECT,INSERT,UPDATE,DELETE') or has_function_privilege(q.role_name,'muse_inbound.promote_oauth_candidate(uuid,uuid,uuid,text)','EXECUTE')) then raise exception 'ACL leak';end if;
 raise notice 'OAUTH_PROOF artist isolation and private ACL';
 if (select current_generation from muse_inbound.oauth_authority_candidate where integration_id=i) is not null or (select count(*) from muse_inbound.oauth_attempt_candidate where integration_id=i)<>5 or not exists(select 1 from muse_inbound.bindings where id=b and gap and cursor='100') then raise exception 'audit or gap changed';end if;
 raise notice 'OAUTH_PROOF all prior generations retained and Gmail gap held';
end;$$;
rollback;
