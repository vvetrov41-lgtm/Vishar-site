-- Private rollback-only candidate; operates on an EXISTING Gmail integration.
-- No production publisher, new runtime grant or mutable legacy KV write.
create table muse_inbound.oauth_authority_candidate(
 integration_id uuid primary key references public.artist_integrations(id) on delete cascade,
 current_generation uuid,
 latest_reservation uuid,
 epoch bigint not null default 0
);
create table muse_inbound.oauth_attempt_candidate(
 generation uuid primary key,
 integration_id uuid not null references muse_inbound.oauth_authority_candidate(integration_id),
 epoch bigint not null,
 expected_generation uuid,
 state text not null check(state in ('reserved','claimed','active','retired','superseded','revoked')),
 expires_at timestamptz not null,
 subject_digest text check(subject_digest ~ '^[0-9a-f]{64}$'),
 unique(integration_id,epoch)
);
alter table muse_inbound.oauth_authority_candidate enable row level security;
alter table muse_inbound.oauth_attempt_candidate enable row level security;
revoke all on muse_inbound.oauth_authority_candidate,muse_inbound.oauth_attempt_candidate from public,anon,authenticated,service_role;

-- Fixed lock order: integration -> authority -> attempts. Each candidate
-- callback may claim its unique generation once, before token exchange.
create function muse_inbound.lock_oauth_candidate(p_artist uuid,p_integration uuid)
returns muse_inbound.oauth_authority_candidate language plpgsql security invoker set search_path=pg_catalog as $$
declare v muse_inbound.oauth_authority_candidate%rowtype;
begin
 perform 1 from public.artist_integrations i join crm_private.artist_state s on s.artist_id=i.artist_id and s.is_active
 where i.id=p_integration and i.artist_id=p_artist and i.integration_type='email' and i.provider='google' for update of i;
 if not found then raise exception using errcode='42501',message='oauth_scope_denied';end if;
 insert into muse_inbound.oauth_authority_candidate(integration_id) values(p_integration) on conflict do nothing;
 select * into strict v from muse_inbound.oauth_authority_candidate where integration_id=p_integration for update;
 return v;
end;$$;
create function muse_inbound.reserve_oauth_candidate(p_artist uuid,p_integration uuid,p_generation uuid)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
declare v muse_inbound.oauth_authority_candidate%rowtype;
begin
 if p_generation is null then raise exception 'invalid_generation';end if;
 v:=muse_inbound.lock_oauth_candidate(p_artist,p_integration);
 if exists(select 1 from muse_inbound.oauth_attempt_candidate where generation=p_generation) then raise exception 'generation_reused';end if;
 update muse_inbound.oauth_attempt_candidate set state='superseded' where generation=v.latest_reservation and state in ('reserved','claimed');
 insert into muse_inbound.oauth_attempt_candidate(generation,integration_id,epoch,expected_generation,state,expires_at)
 values(p_generation,p_integration,v.epoch+1,v.current_generation,'reserved',clock_timestamp()+interval '10 minutes');
 update muse_inbound.oauth_authority_candidate set latest_reservation=p_generation,epoch=v.epoch+1 where integration_id=p_integration;
 return 'reserved';
end;$$;
create function muse_inbound.claim_oauth_candidate(p_artist uuid,p_integration uuid,p_generation uuid)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
declare v muse_inbound.oauth_authority_candidate%rowtype;
begin
 v:=muse_inbound.lock_oauth_candidate(p_artist,p_integration);
 if v.latest_reservation is distinct from p_generation then return 'superseded';end if;
 update muse_inbound.oauth_attempt_candidate set state='claimed' where generation=p_generation and integration_id=p_integration and state='reserved' and expires_at>clock_timestamp() and expected_generation is not distinct from v.current_generation;
 if not found then return 'claim_denied';end if;
 return 'claimed';
end;$$;
-- Caller must have VERIFIED subject from same access token and read back its
-- encrypted generation-specific KV envelope. SQL is not a provider attestor.
create function muse_inbound.promote_oauth_candidate(p_artist uuid,p_integration uuid,p_generation uuid,p_subject text)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
declare v muse_inbound.oauth_authority_candidate%rowtype; a muse_inbound.oauth_attempt_candidate%rowtype; d text;
begin
 if p_subject is null or p_subject !~ '^[!-~]{1,255}$' then raise exception 'invalid_subject';end if;
 d:=encode(sha256(convert_to('google:'||p_subject,'UTF8')),'hex');
 v:=muse_inbound.lock_oauth_candidate(p_artist,p_integration);
 select * into a from muse_inbound.oauth_attempt_candidate where generation=p_generation and integration_id=p_integration for update;
 if not found then return 'promotion_denied';end if;
 if v.current_generation=p_generation and a.state='active' and a.subject_digest=d then return 'already_active';end if;
 if v.latest_reservation is distinct from p_generation or a.state<>'claimed' or a.expires_at<=clock_timestamp() or a.expected_generation is distinct from v.current_generation then return 'promotion_denied';end if;
 if exists(select 1 from muse_inbound.gmail_enrollment e where e.integration_id=p_integration and e.provider_subject_digest<>d) then return 'subject_changed';end if;
 update muse_inbound.oauth_attempt_candidate set state='retired' where generation=v.current_generation and state='active';
 update muse_inbound.oauth_attempt_candidate set state='active',subject_digest=d where generation=p_generation;
 update muse_inbound.oauth_authority_candidate set current_generation=p_generation where integration_id=p_integration;
 return 'promoted';
end;$$;
-- Stale invalid_grant cannot disable or delete the new credential. No KV
-- mutation here: future cleanup may target only an independently retired key.
create function muse_inbound.revoke_oauth_candidate(p_artist uuid,p_integration uuid,p_generation uuid)
returns text language plpgsql security invoker set search_path=pg_catalog as $$
declare v muse_inbound.oauth_authority_candidate%rowtype;
begin
 v:=muse_inbound.lock_oauth_candidate(p_artist,p_integration);
 if v.current_generation is distinct from p_generation or p_generation is null then return 'stale';end if;
 update muse_inbound.oauth_attempt_candidate set state='revoked' where generation=p_generation and state='active';
 update muse_inbound.oauth_attempt_candidate set state='superseded' where generation=v.latest_reservation and state in ('reserved','claimed');
 update muse_inbound.oauth_authority_candidate set current_generation=null,latest_reservation=null,epoch=v.epoch+1 where integration_id=p_integration;
 return 'revoked';
end;$$;
revoke all on function muse_inbound.lock_oauth_candidate(uuid,uuid),muse_inbound.reserve_oauth_candidate(uuid,uuid,uuid),muse_inbound.claim_oauth_candidate(uuid,uuid,uuid),muse_inbound.promote_oauth_candidate(uuid,uuid,uuid,text),muse_inbound.revoke_oauth_candidate(uuid,uuid,uuid) from public,anon,authenticated,service_role;
