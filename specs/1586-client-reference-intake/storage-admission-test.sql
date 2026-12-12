-- Append after installed-source-scope-setup.sql and the three candidates.
-- All data and functions are rolled back. Storage object rows are synthetic
-- metadata, not actual uploaded objects.
select set_config('request.jwt.claims','{"sub":"f1591000-0000-4000-8000-000000000001","role":"authenticated"}',true);
do $$
declare
 a uuid:='a1111111-1111-4111-8111-111111111111';
 c uuid; m uuid:='e1591000-0000-4000-8000-000000000001';
 g uuid; k uuid:=gen_random_uuid(); d text:=repeat('a',64);
 r jsonb; s jsonb; o uuid:=gen_random_uuid(); v text:='synthetic-version';
begin
 select x.id into c from probe_ids x where x.k='client1';
 if crm_private.reference_byte_probe_prepare(a,c,m,k) is not null then raise exception 'default-off'; end if;
 raise notice 'PASS default-off';
 update crm_private.reference_byte_probe_gate set enabled=true;
 g:=crm_private.reference_byte_probe_prepare(a,c,m,k);
 if g is null then raise exception 'prepare'; end if;
 update crm_private.reference_byte_probe_gate set enabled=false;
 if crm_private.reference_transfer_admit(g,d,67,'image/png') is not null then raise exception 'disabled admit'; end if;
 if crm_private.reference_transfer_finish(g,gen_random_uuid(),d,67,'image/png',o,v)<>'not_verified' then raise exception 'unadmitted finish'; end if;
 raise notice 'PASS disable before admission and unadmitted settlement denied';
 update crm_private.reference_byte_probe_gate set enabled=true;
 r:=crm_private.reference_transfer_admit(g,d,67,'image/png');
 s:=crm_private.reference_transfer_admit(g,d,67,'image/png');
 if r is null or s is null or r->>'admittedNow'<>'true' or s->>'admittedNow'<>'false' or r->>'attempt'<>s->>'attempt' then raise exception 'admission receipt'; end if;
 if crm_private.reference_transfer_admit(g,repeat('b',64),67,'image/png') is not null then raise exception 'changed digest'; end if;
 raise notice 'PASS durable immutable admission and retry';
 update crm_private.reference_byte_probe_gate set enabled=false;
 insert into storage.objects(id,bucket_id,name,version) values(o,'crm-files',r->>'targetPath',v);
 if crm_private.reference_transfer_finish(g,(r->>'attempt')::uuid,d,67,'image/png',o,'wrong-version')<>'not_verified' then raise exception 'wrong version'; end if;
 if crm_private.reference_transfer_finish(g,gen_random_uuid(),d,67,'image/png',o,v)<>'not_verified' then raise exception 'wrong attempt'; end if;
 if crm_private.reference_transfer_finish(g,(r->>'attempt')::uuid,repeat('b',64),67,'image/png',o,v)<>'not_verified' then raise exception 'wrong digest'; end if;
 raise notice 'PASS wrong version, attempt and digest denied';
 if crm_private.reference_transfer_finish(g,(r->>'attempt')::uuid,d,67,'image/png',o,v)<>'ready' then raise exception 'disabled reconciliation'; end if;
 if crm_private.reference_byte_probe_prepare(a,c,m,k)<>g or crm_private.reference_transfer_state(g)->>'state'<>'ready' then raise exception 'ready replay'; end if;
 raise notice 'PASS admitted generation settles after disable and replays ready';
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='crm_private' and p.proname like 'reference_transfer_%' and (has_function_privilege('authenticated',p.oid,'EXECUTE') or has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('service_role',p.oid,'EXECUTE'))) then raise exception 'private helper exposed'; end if;
 raise notice 'PASS private helper grants';
end $$;
select 'ADMISSION_SQL_PASS 6 groups';
rollback;
