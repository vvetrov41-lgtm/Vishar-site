-- Run ONLY after coordinated migration in disposable normal Supabase CI.
begin;
select no_plan();
select ok(not has_table_privilege('authenticated','crm_private.mcp_image_preview_switch_receipt','SELECT') and not has_table_privilege('service_role','crm_private.mcp_image_preview_switch_receipt','INSERT'),'private direct roles denied');
select ok(not has_function_privilege('authenticated','public.service_store_image_preview_switch_receipt(text,text,text)','EXECUTE'),'browser cannot mint receipt');
create temporary table receipt_fixtures(name text primary key,kind text,raw text);
insert into receipt_fixtures values ('good-on','on',$receipt${"annotations":{"workers/message":"MCP photo owner scope on bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb marker cccccccccccccccccccccccccccccccccccccccc","workers/tag":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","workers/triggered_by":"version_upload"},"approvalMarker":"cccccccccccccccccccccccccccccccccccccccc","approvalSource":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","deployment":"00000000-0000-4000-8000-000000000005","payloadSha":"76d22d36ef9a7ed8a0256ca6682931d09b2221f95f85ab9eff19def43b245a62","priorOnReceipt":null,"sourceDeployment":"ac41de31-2761-4a32-8900-ac65937766ba","sourceVersion":"1b056d96-1645-47a1-b75f-618f061b5562","token":"{\"v\":1,\"issuedMs\":1800000000000,\"expiresMs\":1800000600000,\"subjects\":[\"d01ebf84ea7d619a720b5cffe0c0f67a8ffb4dff90193d91c4c2d809027a8191\"]}","tuple":{"actor_profile_id":"00000000-0000-4000-8000-000000000001","expiresMs":1800000600000,"image_id":"00000000-0000-4000-8000-000000000003","issuedMs":1800000000000,"oauth_client_id":"synthetic-client","parent_id":"00000000-0000-4000-8000-000000000002","source":"message","target_mode":"owner_selected_existing","target_receipt":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","user_id":"00000000-0000-4000-8000-000000000001"},"version":"00000000-0000-4000-8000-000000000004"}$receipt$);
-- Canonical inputs for negatives, each with its own exact raw digest.
insert into receipt_fixtures
select 'duplicate','on',replace(raw,'{"annotations":','{"version":"00000000-0000-4000-8000-000000000006","annotations":') from receipt_fixtures where name='good-on';
insert into receipt_fixtures
select 'extra-tuple','on',crm_private.image_switch_receipt_canonical(jsonb_set(raw::jsonb,'{tuple,arbitrary}','"forbidden"'::jsonb,true)) from receipt_fixtures where name='good-on';
insert into receipt_fixtures
select 'extra-annotation','on',crm_private.image_switch_receipt_canonical(jsonb_set(raw::jsonb,'{annotations,arbitrary}','"forbidden"'::jsonb,true)) from receipt_fixtures where name='good-on';
insert into receipt_fixtures
select 'wrong-token','on',crm_private.image_switch_receipt_canonical(jsonb_set(raw::jsonb,'{token}',to_jsonb((raw::jsonb->>'token')||' '))) from receipt_fixtures where name='good-on';
insert into receipt_fixtures
select 'wrong-mode','on',crm_private.image_switch_receipt_canonical(jsonb_set(raw::jsonb,'{tuple,target_mode}','"arbitrary"')) from receipt_fixtures where name='good-on';
insert into receipt_fixtures
select 'wrong-actor','on',crm_private.image_switch_receipt_canonical(jsonb_set(raw::jsonb,'{tuple,actor_profile_id}','"00000000-0000-4000-8000-000000000007"')) from receipt_fixtures where name='good-on';
insert into receipt_fixtures
select 'good-rollback','rollback',crm_private.image_switch_receipt_canonical(jsonb_build_object(
 'version','1b056d96-1645-47a1-b75f-618f061b5562','deployment','00000000-0000-4000-8000-000000000008',
 'annotations',jsonb_build_object('workers/tag','7408c9c01a64cd23b7b6c8675f9ff853dd093e8a','workers/message','MCP catalogue rollout 7408c9c01a64cd23b7b6c8675f9ff853dd093e8a run 52570202088/1','workers/triggered_by','version_upload'),
 'approvalSource',r->'approvalSource','approvalMarker',r->'approvalMarker','payloadSha',r->'payloadSha','token',r->'token','tuple',r->'tuple',
 'rolledBackOwnReceipt',r-array['tuple','token','priorOnReceipt','sourceVersion','sourceDeployment'],'retainedScriptAnnotations',r->'annotations'))
from (select raw::jsonb r from receipt_fixtures where name='good-on') x;
insert into receipt_fixtures select 'wrong-rollback','rollback',crm_private.image_switch_receipt_canonical(jsonb_set(raw::jsonb,'{version}','"00000000-0000-4000-8000-000000000009"')) from receipt_fixtures where name='good-rollback';
insert into receipt_fixtures
select 'terminal-off','off',crm_private.image_switch_receipt_canonical(jsonb_build_object(
 'version','00000000-0000-4000-8000-000000000010','deployment','00000000-0000-4000-8000-000000000011',
 'approvalSource',repeat('d',40),'approvalMarker',repeat('e',40),'annotations',jsonb_build_object('workers/tag',repeat('d',40),'workers/message','MCP photo owner scope off '||repeat('d',40)||' marker '||repeat('e',40),'workers/triggered_by','version_upload'),
 'payloadSha',encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(prior),'UTF8'),'sha256'),'hex'),
 'token',r->'token','tuple',null,'priorOnReceipt',prior,'sourceVersion',r->'version','sourceDeployment',r->'deployment'))
from (select raw::jsonb r,raw::jsonb-array['tuple','priorOnReceipt','sourceVersion','sourceDeployment'] prior from receipt_fixtures where name='good-on') x;
insert into receipt_fixtures
 select 'historic-on','on',replace(raw,'ac41de31-2761-4a32-8900-ac65937766ba','b2284e01-f53e-44aa-afb0-951d38d7016b')
 from receipt_fixtures where name='good-on';
alter table receipt_fixtures add column private_digest text;
update receipt_fixtures set private_digest=encode(extensions.digest(convert_to(raw,'UTF8'),'sha256'),'hex');
insert into crm_private.mcp_image_preview_switch_receipt(generation,kind,private_digest,record_text)
 select 1,kind,private_digest,raw from receipt_fixtures where name='historic-on';
grant select on receipt_fixtures to service_role;
create function pg_temp.persist(n text) returns jsonb language sql as $$
 select public.service_store_image_preview_switch_receipt(kind,private_digest,raw) from receipt_fixtures where name=n
$$;
grant execute on function pg_temp.persist(text) to service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select throws_ok($$select pg_temp.persist('duplicate')$$,'22023','receipt shape refused','duplicate JSON keys rejected even with correct raw hash');
select throws_ok($$select pg_temp.persist('extra-tuple')$$,'55000','ON receipt phase refused','arbitrary tuple field rejected');
select throws_ok($$select pg_temp.persist('extra-annotation')$$,'22023','receipt annotations or transition refused','arbitrary annotation rejected');
select throws_ok($$select pg_temp.persist('wrong-token')$$,'55000','ON receipt phase refused','noncanonical token rejected');
select throws_ok($$select pg_temp.persist('wrong-mode')$$,'55000','ON receipt phase refused','unapproved target mode rejected');
select throws_ok($$select pg_temp.persist('wrong-actor')$$,'55000','ON receipt phase refused','wrong actor mapping refused');
select is(public.service_image_preview_switch_custody_state()->>'on','false','old ON is not new generation authority');
select is(public.service_read_image_preview_switch_receipt('on',(select private_digest from receipt_fixtures where name='historic-on')),(select raw from receipt_fixtures where name='historic-on'),'old receipt remains readable by exact digest');
select is(pg_temp.persist('good-on')->>'persisted','true','exact canonical JS receipt persisted');
select is(public.service_read_image_preview_switch_receipt('on',(select private_digest from receipt_fixtures where name='good-on')),(select raw from receipt_fixtures where name='good-on'),'exact canonical readback');
select throws_ok($$select pg_temp.persist('wrong-rollback')$$,'55000','rollback receipt phase refused','wrong dormant rollback version refused');
select is(pg_temp.persist('good-rollback')->>'persisted','true','exact own rollback custody');
select is(public.service_stop_image_preview_canary(),'STOPPED','existing STOP remains authoritative');
select throws_ok($$select pg_temp.persist('terminal-off')$$,'55000','ON custody missing or mismatch','mutually exclusive terminal custody: rollback then OFF refused');
reset role;
select * from finish();
rollback;
