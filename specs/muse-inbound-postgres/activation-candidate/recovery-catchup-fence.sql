-- Private prototype over the existing rollback-only catch-up candidate.
create function muse_inbound.claim_catchup_proof_candidate(p_binding uuid,p_generation uuid,p_oauth uuid,p_subject text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin
 perform muse_inbound.verify_recovery_proof_candidate(p_binding,p_generation,p_oauth,p_subject);
 return muse_inbound.claim_recovery_catchup(p_binding,p_generation);
end;$$;
create function muse_inbound.commit_catchup_proof_candidate(p_binding uuid,p_generation uuid,p_oauth uuid,p_subject text,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
begin
 perform muse_inbound.verify_recovery_proof_candidate(p_binding,p_generation,p_oauth,p_subject);
 if p_next_page is not null and (select count(*) from muse_inbound.catchup_tokens where generation=p_generation)>=256 then return 'page_budget_held';end if;
 return muse_inbound.commit_recovery_catchup(p_binding,p_generation,p_revision,p_epoch,p_cursor,p_page,p_next_cursor,p_next_page,p_refs);
end;$$;
create function muse_inbound.expire_catchup_proof_candidate(p_binding uuid,p_generation uuid,p_oauth uuid,p_subject text,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
begin
 perform muse_inbound.verify_recovery_proof_candidate(p_binding,p_generation,p_oauth,p_subject);
 return muse_inbound.record_recovery_catchup_expired(p_binding,p_generation,p_revision,p_epoch,p_cursor,p_page);
end;$$;
revoke all on function muse_inbound.claim_catchup_proof_candidate(uuid,uuid,uuid,text),muse_inbound.commit_catchup_proof_candidate(uuid,uuid,uuid,text,bigint,bigint,text,text,text,text,jsonb),muse_inbound.expire_catchup_proof_candidate(uuid,uuid,uuid,text,bigint,bigint,text,text) from public,anon,authenticated,service_role;
