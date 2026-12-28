-- Disposable canonical database only; candidate DDL and fixtures roll back.
begin;
\ir disconnect-lifecycle-candidate.sql
\ir staged-credential-candidate.sql
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
  'stage-a@example.test','{"calendar_id":"primary","google_contacts_sync":true,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","artist_slug":"vladimir"}',true)
on conflict (artist_id,integration_type,integration_key) do update
 set external_account_label=excluded.external_account_label,configuration=excluded.configuration,is_enabled=true;
do $$
declare
 a constant uuid:='a1111111-1111-4111-8111-111111111111';
 b constant uuid:='a2222222-2222-4222-8222-222222222222';
 k constant text:='google_calendar_vladimir';
 email constant text:='stage-a@example.test';
 g1 constant uuid:='d1111111-1111-4111-8111-111111111111';
 g2 constant uuid:='d2222222-2222-4222-8222-222222222222';
 g3 constant uuid:='d3333333-3333-4333-8333-333333333333';
 digest constant text:=repeat('a',64);
 g5 constant uuid:='d5555555-5555-4555-8555-555555555555';
 g4 constant uuid:='d4444444-4444-4444-8444-444444444444';
 snap jsonb; latest jsonb; rows jsonb; receipt jsonb;
begin
 if has_function_privilege('authenticated','public.reserve_google_contacts_credential(uuid,text,text,uuid,timestamptz,uuid,uuid,text)','execute')
 or has_function_privilege('anon','public.finalize_google_contacts_credential(uuid,text,text,uuid,timestamptz,uuid,uuid)','execute')
 or has_function_privilege('authenticated','public.claim_abandoned_google_contacts_credentials(integer)','execute')
 or not has_function_privilege('service_role','public.record_google_contacts_credential_written(uuid,uuid)','execute')
 then raise exception 'stage ACL failure'; end if;
 raise notice 'PASS 1: scoped service-only access';
 snap:=public.inspect_google_contacts_oauth_connection(a,k);
 receipt:=public.reserve_google_contacts_credential(a,k,email,(snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g1,digest);
 if receipt->>'state'<>'reserved' or public.record_google_contacts_credential_written(b,g1) then raise exception 'wrong reservation scope'; end if;
 begin
   perform public.reserve_google_contacts_credential(a,k,email,(snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g1,digest);
   raise exception 'generation reused';
 exception when unique_violation then null;
 end;
 begin
   perform public.finalize_google_contacts_credential(a,k,email,(snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g1);
   raise exception 'unacknowledged stage committed';
 exception when sqlstate '55000' then null;
 end;
 raise notice 'PASS 2: reservation unique; no unconfirmed commit';
 update crm_private.google_contacts_credential_stages set reserved_at=clock_timestamp()-interval '10 days' where generation=g1;
 if public.claim_abandoned_google_contacts_credentials(4)<>'[]'::jsonb then raise exception 'unknown write deleted'; end if;
 raise notice 'PASS 3: unknown KV result retained even after timeout';
 if not public.record_google_contacts_credential_written(a,g1) then raise exception 'write receipt rejected'; end if;
 perform public.reserve_google_contacts_credential(a,k,email,(snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g2,digest);
 perform public.record_google_contacts_credential_written(a,g2);
 begin
   perform public.connect_google_contacts_oauth_generation(a,k,email,(snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g1);
   raise exception 'old writer bypassed journal';
 exception when sqlstate '55000' then null;
 end;
 raise notice 'PASS 4: old registration path cannot bypass staged finalization';
 perform public.finalize_google_contacts_credential(a,k,email,(snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g2);
 if not exists(select 1 from crm_private.google_contacts_credential_stages where generation=g2 and state='committed' and account_hash is null)
 or (public.inspect_google_contacts_oauth_connection(a,k)->>'generation')::uuid is distinct from g2 then raise exception 'atomic commit missing'; end if;
 raise notice 'PASS 5: generation and stage committed together; hash removed';
 begin
   perform public.finalize_google_contacts_credential(a,k,email,(snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g1);
   raise exception 'stale staged callback committed';
 exception when sqlstate '55000' then null;
 end;
 if not exists(select 1 from crm_private.google_contacts_credential_stages where generation=g1 and state='written') then raise exception 'failed finalization not rolled back'; end if;
 raise notice 'PASS 6: stale CAS rolls back stage and preserves newer connection';
 latest:=public.inspect_google_contacts_oauth_connection(a,k);
 perform public.reserve_google_contacts_credential(a,k,email,(latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g2,g3,digest);
 update crm_private.google_contacts_credential_stages set reserved_at=clock_timestamp()-interval '10 days' where generation=g3;
 update crm_private.google_contacts_credential_stages set written_at=clock_timestamp()-interval '25 hours' where generation=g1;
 rows:=public.claim_abandoned_google_contacts_credentials(4);
 if jsonb_array_length(rows)<>1 or rows->0->>'generation'<>g1::text then raise exception 'wrong cleanup claim'; end if;
 if not exists(select 1 from crm_private.google_contacts_credential_stages where generation=g1 and state='abandoned' and account_hash is null)
 or public.claim_abandoned_google_contacts_credentials(4)<>'[]'::jsonb then raise exception 'cleanup fence missing'; end if;
 raise notice 'PASS 7: only acknowledged abandoned key eligible; active and unknown excluded';
 begin
   perform public.connect_google_contacts_oauth_generation(a,k,email,(latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g2,g1);
   raise exception 'abandoned generation resurrected';
 exception when sqlstate '55000' then null;
 end;
 if public.record_google_contacts_credential_written(a,g1) or public.ack_abandoned_google_contacts_credential(b,g1)
 or public.ack_abandoned_google_contacts_credential(a,g2) then raise exception 'terminal or tenant guard failed'; end if;
 update crm_private.google_contacts_credential_stages set cleanup_next_attempt_at=clock_timestamp()-interval '1 second' where generation=g1;
 if public.claim_abandoned_google_contacts_credentials(4)<>rows then raise exception 'lost ack not retried'; end if;
 if not public.ack_abandoned_google_contacts_credential(a,g1) or not public.ack_abandoned_google_contacts_credential(a,g1)
 or public.claim_abandoned_google_contacts_credentials(4)<>'[]'::jsonb then raise exception 'cleanup ack not idempotent'; end if;
 raise notice 'PASS 8: terminal generation cannot reactivate; cleanup retries and receipt scope';
 -- New staged connection survives a lost finalize reply in committed state.
 perform public.reserve_google_contacts_credential(a,k,email,(latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g2,g4,digest);
 perform public.record_google_contacts_credential_written(a,g4);
 perform public.finalize_google_contacts_credential(a,k,email,(latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g2,g4);
 if public.claim_abandoned_google_contacts_credentials(4)<>'[]'::jsonb then raise exception 'committed generation claimed'; end if;
 raise notice 'PASS 9: committed and rotated registered generations excluded from stage cleanup';
 -- Pre-journal direct generation, still positively registered before erasure.
 latest:=public.inspect_google_contacts_oauth_connection(a,k);
 perform public.connect_google_contacts_oauth_generation(a,k,email,(latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g4,g5);
 -- Actual integration cascade, not inferred absence. Tombstones retain only
 -- the opaque generation/artist route needed for cleanup; no account hash.
 delete from public.artist_integrations where id=(latest->>'integrationId')::uuid;
 if exists(select 1 from crm_private.google_contacts_oauth_generations where generation in (g2,g4,g5))
 or (select count(*) from crm_private.google_contacts_credential_stages where generation in (g2,g4,g5) and state='abandoned' and account_hash is null)<>3
 then raise exception 'erasure tombstone lost'; end if;
 update crm_private.google_contacts_credential_stages set terminal_at=clock_timestamp()-interval '25 hours' where generation in (g2,g4,g5);
 rows:=public.claim_abandoned_google_contacts_credentials(4);
 if jsonb_array_length(rows)<>3 or not rows @> jsonb_build_array(jsonb_build_object('artistId',a,'generation',g2),jsonb_build_object('artistId',a,'generation',g4),jsonb_build_object('artistId',a,'generation',g5)) then raise exception 'erased key cleanup not scoped'; end if;
 raise notice 'PASS 10: positive cascade deletion leaves staged and pre-journal cleanup tombstones; unknown key retained';
 if not exists(select 1 from crm_private.google_contacts_credential_stages where generation=g3 and state='erased_reserved' and account_hash is null and envelope_sha256=digest)
 or public.record_observed_google_contacts_credential(a,g3,digest) then raise exception 'erased unknown stage admitted without claim'; end if;
 rows:=public.claim_reserved_google_contacts_credentials(4);
 -- Execute each state-changing RPC in its own ordered statement. Combining
 -- a volatile mutation and a subquery in one boolean expression can evaluate
 -- the EXISTS initplan before the mutation, invalidating the assertion.
 if rows<>jsonb_build_array(jsonb_build_object('artistId',a,'generation',g3,'envelopeSha256',digest))
 then raise exception 'exact reserved claim identity mismatch'; end if;
 if public.claim_reserved_google_contacts_credentials(4)<>'[]'::jsonb
 then raise exception 'reserved claim repeated before lease'; end if;
 if public.record_observed_google_contacts_credential(b,g3,digest)
 then raise exception 'cross-artist observation accepted'; end if;
 if public.record_observed_google_contacts_credential(a,g3,repeat('b',64))
 then raise exception 'wrong digest observation accepted'; end if;
 if not public.record_observed_google_contacts_credential(a,g3,digest)
 then raise exception 'exact positive observation rejected'; end if;
 if not exists(select 1 from crm_private.google_contacts_credential_stages where generation=g3 and state='abandoned' and envelope_sha256 is null)
 then raise exception 'positive observation did not preserve exact erased-stage fence'; end if;
 raise notice 'PASS 11: exact positive ciphertext read settles scope-bound unknown write without finalization';
 update crm_private.google_contacts_credential_stages set cleanup_completed_at=clock_timestamp()-interval '31 days' where generation=g1;
 if public.compact_google_contacts_credential_tombstones(1)<>1
 then raise exception 'retention compaction expected one acknowledged stage'; end if;
 if not exists(select 1 from crm_private.google_contacts_credential_stages where generation=g1 and state='retained_fence' and artist_id is null and integration_key is null)
 then raise exception 'retention compaction did not remove identity'; end if;
 if public.compact_google_contacts_credential_tombstones(4)<>0
 then raise exception 'retention compacted unacknowledged or already compacted stage'; end if;
 latest:=public.inspect_google_contacts_oauth_connection(a,k);
 begin
   perform public.reserve_google_contacts_credential(a,k,email,(latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,null,g1,digest);
   raise exception 'compacted generation reused';
 exception when unique_violation then null;
 end;
 raise notice 'PASS 12: retention clears identifying fields only after cleanup ack; non-reuse fence survives';
end;
$$;
rollback;
