-- Run only on a disposable DB installed from the canonical migrations.
-- Everything including candidate DDL and synthetic data rolls back.
begin;
\ir disconnect-lifecycle-candidate.sql
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values
 ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
  'disconnect-a@example.test','{"calendar_id":"primary","google_contacts_sync":true,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","artist_slug":"vladimir"}',true),
 ('a2222222-2222-4222-8222-222222222222','calendar','google','google_calendar_kristina',
  'disconnect-b@example.test','{"calendar_id":"primary","google_contacts_sync":true,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","artist_slug":"kristina"}',true)
on conflict (artist_id,integration_type,integration_key) do update
 set external_account_label=excluded.external_account_label,configuration=excluded.configuration,is_enabled=true;

do $$
declare
 a constant uuid:='a1111111-1111-4111-8111-111111111111';
 b constant uuid:='a2222222-2222-4222-8222-222222222222';
 g1 constant uuid:='d1111111-1111-4111-8111-111111111111';
 g2 constant uuid:='d2222222-2222-4222-8222-222222222222';
 g3 constant uuid:='d3333333-3333-4333-8333-333333333333';
 gb constant uuid:='d4444444-4444-4444-8444-444444444444';
 k constant text:='google_calendar_vladimir';
 kb constant text:='google_calendar_kristina';
 snap jsonb; latest jsonb; other jsonb; receipt jsonb; rows jsonb;
begin
 if has_function_privilege('anon','public.disconnect_google_contacts_oauth_generation(uuid,text,uuid,timestamptz,uuid)','execute')
 or has_function_privilege('authenticated','public.disconnect_google_contacts_oauth_generation(uuid,text,uuid,timestamptz,uuid)','execute')
 or not has_function_privilege('service_role','public.disconnect_google_contacts_oauth_generation(uuid,text,uuid,timestamptz,uuid)','execute')
 or has_function_privilege('authenticated','public.claim_retired_google_contacts_credentials(integer)','execute')
 or has_function_privilege('anon','public.ack_retired_google_contacts_credential(uuid,uuid)','execute') then
   raise exception 'ACL regression';
 end if;
 raise notice 'PASS 1: backend-only ACL';
 snap:=public.inspect_google_contacts_oauth_connection(a,k);
 other:=public.inspect_google_contacts_oauth_connection(b,kb);
 perform public.register_google_contacts_oauth_generation(a,k,'disconnect-a@example.test',
  (snap->>'bindingUpdatedAt')::timestamptz,null,g1);
 perform public.register_google_contacts_oauth_generation(b,kb,'disconnect-b@example.test',
  (other->>'bindingUpdatedAt')::timestamptz,null,gb);
 snap:=public.inspect_google_contacts_oauth_connection(a,k);
 -- Actual canonical connect RPC rotates the generation.
 perform public.connect_google_contacts_oauth_generation(a,k,'disconnect-a@example.test',
  (snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,g1,g2);
 latest:=public.inspect_google_contacts_oauth_connection(a,k);
 begin
   perform public.disconnect_google_contacts_oauth_generation(a,k,
     (snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,g1);
   raise exception 'stale disconnect succeeded';
 exception when sqlstate '55000' then null;
 end;
 if (public.inspect_google_contacts_oauth_connection(a,k)->>'generation')::uuid is distinct from g2
 or not crm_private.google_contacts_sync_enabled(a) then raise exception 'stale request changed current grant'; end if;
 raise notice 'PASS 2: stale confirmation cannot disconnect newer generation';
 begin
   perform public.disconnect_google_contacts_oauth_generation(b,kb,
     (latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g2);
   raise exception 'cross-artist disconnect succeeded';
 exception when sqlstate '55000' then null;
 end;
 raise notice 'PASS 3: cross-artist CAS rejected';
 receipt:=public.disconnect_google_contacts_oauth_generation(a,k,
   (latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g2);
 if receipt->>'disconnected' is distinct from 'true' or (receipt->>'generation')::uuid is distinct from g2
 or crm_private.google_contacts_sync_enabled(a)
 or exists(select 1 from public.artist_integrations where id=(latest->>'integrationId')::uuid and is_enabled)
 or exists(select 1 from crm_private.google_contacts_oauth_generations where generation=g2 and retired_at is null)
 or not crm_private.google_contacts_sync_enabled(b)
 or (public.inspect_google_contacts_oauth_connection(b,kb)->>'generation')::uuid is distinct from gb then
   raise exception 'atomic disable/retirement or isolation regression';
 end if;
 raise notice 'PASS 4: exact generation retired and both capabilities disabled; other artist unchanged';
 begin
   perform public.connect_google_contacts_oauth_generation(a,k,'disconnect-a@example.test',
    (latest->>'integrationId')::uuid,(latest->>'bindingUpdatedAt')::timestamptz,g2,g3);
   raise exception 'stale connect succeeded';
 exception when sqlstate '55000' then null;
 end;
 raise notice 'PASS 5: delayed callback cannot resurrect disconnected generation';
 snap:=public.inspect_google_contacts_oauth_connection(a,k);
 perform public.connect_google_contacts_oauth_generation(a,k,'disconnect-a@example.test',
   (snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,null,g3);
 if not crm_private.google_contacts_sync_enabled(a) then raise exception 'fresh reconnect failed'; end if;
 raise notice 'PASS 6: fresh consent can reconnect';
 if public.claim_retired_google_contacts_credentials(4)<>'[]'::jsonb then
   raise exception 'grace period bypassed';
 end if;
 if public.ack_retired_google_contacts_credential(a,g3) or public.ack_retired_google_contacts_credential(a,g1)
 then raise exception 'unclaimed/current generation acknowledged'; end if;
 raise notice 'PASS 7: grace period and unclaimed/current acknowledgement rejected';
 update crm_private.google_contacts_oauth_generations set retired_at=clock_timestamp()-interval '25 hours'
  where generation in (g1,g2);
 rows:=public.claim_retired_google_contacts_credentials(1);
 if jsonb_array_length(rows)<>1 or rows->0->>'artistId'<>a::text
  or (rows->0->>'generation')::uuid not in (g1,g2) then raise exception 'bad cleanup claim'; end if;
 receipt:=rows->0;
 if public.ack_retired_google_contacts_credential(b,(receipt->>'generation')::uuid)
  or not public.ack_retired_google_contacts_credential(a,(receipt->>'generation')::uuid)
  or not public.ack_retired_google_contacts_credential(a,(receipt->>'generation')::uuid) then
   raise exception 'cleanup ack scope/idempotence regression';
 end if;
 raise notice 'PASS 8: bounded retired-key claim and exact idempotent receipt';
 rows:=public.claim_retired_google_contacts_credentials(4);
 if jsonb_array_length(rows)<>1 or rows->0->>'generation'=receipt->>'generation' then raise exception 'completed key reclaimed'; end if;
 if public.claim_retired_google_contacts_credentials(4)<>'[]'::jsonb then raise exception 'retry interval bypassed'; end if;
 update crm_private.google_contacts_oauth_generations set credential_cleanup_next_attempt_at=clock_timestamp()-interval '1 second'
  where generation=(rows->0->>'generation')::uuid;
 if public.claim_retired_google_contacts_credentials(4)<>rows then raise exception 'lost receipt not retried'; end if;
 if not exists(select 1 from crm_private.google_contacts_oauth_generations where generation=g3 and retired_at is null)
   or not exists(select 1 from crm_private.google_contacts_oauth_generations where generation=gb and retired_at is null)
   or (select count(*) from crm_private.google_contacts_oauth_generations where generation in (g1,g2))<>2 then
   raise exception 'cleanup removed active generation or durable history';
 end if;
 raise notice 'PASS 9: lost acknowledgement retry, active keys and history preserved';
 begin
   perform public.claim_retired_google_contacts_credentials(5);
   raise exception 'unbounded claim succeeded';
 exception when sqlstate '22023' then null;
 end;
 perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
 begin
   perform public.claim_retired_google_contacts_credentials(1);
   raise exception 'nonbackend claim succeeded';
 exception when sqlstate '42501' then null;
 end;
 begin
   perform public.disconnect_google_contacts_oauth_generation(a,k,
     (snap->>'integrationId')::uuid,(snap->>'bindingUpdatedAt')::timestamptz,g3);
   raise exception 'nonbackend disconnect succeeded';
 exception when sqlstate '42501' then null;
 end;
 raise notice 'PASS 10: bounds and internal backend authorization';
end;
$$;
rollback;
