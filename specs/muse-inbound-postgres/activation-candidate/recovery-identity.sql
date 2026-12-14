-- Rollback-only design experiment. The authoritative credential row is a
-- SYNTHETIC future publisher seam, not a production OAuth/KV implementation.
create table muse_inbound.credential_proof_candidate(
 integration_id uuid primary key references public.artist_integrations(id) on delete cascade,
 oauth_generation uuid not null,
 subject_digest text not null check(subject_digest ~ '^[0-9a-f]{64}$')
);
create table muse_inbound.recovery_credential_candidate(
 generation uuid primary key references muse_inbound.recovery_inventory(generation),
 oauth_generation uuid not null,
 subject_digest text not null check(subject_digest ~ '^[0-9a-f]{64}$')
);
alter table muse_inbound.credential_proof_candidate enable row level security;
alter table muse_inbound.recovery_credential_candidate enable row level security;
revoke all on muse_inbound.credential_proof_candidate,muse_inbound.recovery_credential_candidate from public,anon,authenticated,service_role;
-- Existing legacy connect/disable writers are not version-aware. Invalidate
-- their proofs rather than interpreting a same-address reconnect as continuity.
create function muse_inbound.invalidate_credential_proof_candidate() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 delete from muse_inbound.credential_proof_candidate where integration_id=new.id;
 return new;
end;$$;
revoke all on function muse_inbound.invalidate_credential_proof_candidate() from public,anon,authenticated,service_role;
create trigger invalidate_credential_proof_candidate after update of configuration,is_enabled,external_account_label,provider,integration_key,artist_id,integration_type
on public.artist_integrations for each row execute function muse_inbound.invalidate_credential_proof_candidate();
create function muse_inbound.verify_credential_proof_candidate(p_binding uuid,p_oauth uuid,p_subject text)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
declare a uuid; i uuid; d text; c muse_inbound.credential_proof_candidate%rowtype;
begin
 if p_oauth is null or p_subject is null or p_subject !~ '^[!-~]{1,255}$' then raise exception 'credential_unverified';end if;
 a:=muse_inbound.verified_gmail_route(p_binding); -- existing integration row lock
 select integration_id into strict i from muse_inbound.gmail_routes where binding_id=p_binding;
 d:=encode(sha256(convert_to('google:'||p_subject,'UTF8')),'hex');
 select * into c from muse_inbound.credential_proof_candidate where integration_id=i for update;
 if not found or c.oauth_generation<>p_oauth or c.subject_digest<>d then raise exception 'credential_unverified';end if;
 if not exists(select 1 from muse_inbound.gmail_enrollment e where e.integration_id=i and e.binding_id=p_binding and e.account_id=a and e.provider_subject_digest=d) then raise exception 'subject_binding_changed';end if;
 return d;
end;$$;
create function muse_inbound.verify_recovery_proof_candidate(p_binding uuid,p_generation uuid,p_oauth uuid,p_subject text)
returns void language plpgsql security invoker set search_path=pg_catalog as $$
declare d text;
begin
 d:=muse_inbound.verify_credential_proof_candidate(p_binding,p_oauth,p_subject);
 if not exists(select 1 from muse_inbound.recovery_credential_candidate c join muse_inbound.recovery_inventory r using(generation) join muse_inbound.bindings b on b.id=r.binding_id where c.generation=p_generation and c.oauth_generation=p_oauth and c.subject_digest=d and b.id=p_binding and b.active and b.gap and b.revision=r.original_revision and b.cursor=r.original_cursor and b.page=r.original_page) then raise exception 'recovery_credential_changed';end if;
end;$$;
-- Experimental ceilings only, not an approved production retention policy.
-- No eviction: an exhausted bound holds the gap and preserves prior evidence.
create function muse_inbound.start_recovery_proof_candidate(p_binding uuid,p_generation uuid,p_anchor text,p_oauth uuid,p_subject text)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
declare d text; r muse_inbound.recovery_inventory%rowtype; result text;
begin
 d:=muse_inbound.verify_credential_proof_candidate(p_binding,p_oauth,p_subject);
 select * into r from muse_inbound.recovery_inventory where generation=p_generation;
 if not found and (select count(*) from muse_inbound.recovery_inventory where binding_id=p_binding)>=8 then return 'generation_budget_held';end if;
 result:=muse_inbound.start_recovery_inventory(p_binding,p_generation,p_anchor);
 select * into strict r from muse_inbound.recovery_inventory where generation=p_generation;
 if not exists(select 1 from muse_inbound.recovery_credential_candidate where generation=p_generation) then
   -- Only virgin initial inventory may be attested; never rebind used leases.
   if r.revision<>0 or r.epoch<>0 or r.page<>'' or r.phase<>'inventory' then raise exception 'recovery_credential_changed';end if;
   insert into muse_inbound.recovery_credential_candidate values(p_generation,p_oauth,d);
 end if;
 perform muse_inbound.verify_recovery_proof_candidate(p_binding,p_generation,p_oauth,p_subject);
 return result;
end;$$;
create function muse_inbound.claim_recovery_proof_candidate(p_binding uuid,p_generation uuid,p_oauth uuid,p_subject text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin
 perform muse_inbound.verify_recovery_proof_candidate(p_binding,p_generation,p_oauth,p_subject);
 return muse_inbound.claim_recovery_inventory(p_binding);
end;$$;
create function muse_inbound.commit_recovery_proof_candidate(p_binding uuid,p_generation uuid,p_oauth uuid,p_subject text,p_revision bigint,p_epoch bigint,p_anchor text,p_page text,p_next text,p_refs jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
begin
 perform muse_inbound.verify_recovery_proof_candidate(p_binding,p_generation,p_oauth,p_subject);
 if p_next is not null and (select count(*) from muse_inbound.recovery_tokens where generation=p_generation)>=256 then return 'page_budget_held';end if;
 return muse_inbound.commit_recovery_inventory(p_binding,p_generation,p_revision,p_epoch,p_anchor,p_page,p_next,p_refs);
end;$$;
revoke all on function muse_inbound.verify_credential_proof_candidate(uuid,uuid,text),muse_inbound.verify_recovery_proof_candidate(uuid,uuid,uuid,text),muse_inbound.start_recovery_proof_candidate(uuid,uuid,text,uuid,text),muse_inbound.claim_recovery_proof_candidate(uuid,uuid,uuid,text),muse_inbound.commit_recovery_proof_candidate(uuid,uuid,uuid,text,bigint,bigint,text,text,text,jsonb) from public,anon,authenticated,service_role;
