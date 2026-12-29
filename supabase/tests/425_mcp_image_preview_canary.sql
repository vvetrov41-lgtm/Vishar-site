-- DISPOSABLE LOCAL DATABASE ONLY. All IDs, names and image metadata are synthetic.
-- Two-image preview canary: grants, one claim per permit, two slots, stop.
begin;
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);

insert into auth.users(id,email) values
 ('f4250000-0000-4000-8000-000000000001','canary-owner@example.test'),
 ('f4250000-0000-4000-8000-000000000002','canary-manager@example.test'),
 ('f4250000-0000-4000-8000-000000000003','canary-owner-2@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('f4250000-0000-4000-8000-000000000001','canary-owner@example.test','Synthetic owner','owner',true),
 ('f4250000-0000-4000-8000-000000000002','canary-manager@example.test','Synthetic manager','booking_manager',true),
 ('f4250000-0000-4000-8000-000000000003','canary-owner-2@example.test','Synthetic second owner','owner',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_sessions,is_active)
select p.id,'a1111111-1111-4111-8111-111111111111','manager',true,true from public.profiles p
where p.id::text like 'f4250000-%'
on conflict do nothing;
update crm_private.gpt_action_clients set oauth_client_id='oauth-canary-synthetic',is_active=true,
  can_manage_crm=true,can_manage_communications=true where integration_key='vishar-unified-gpt';
insert into public.clients(id,full_name,email,phone) values
 ('d4250000-0000-4000-8000-000000000001','Synthetic canary client','canary-client@example.test','+447700900425');
insert into public.enquiries(id,client_id,idempotency_key,intake_fingerprint,intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at,artist_id) values
 ('b4250000-0000-4000-8000-000000000001','d4250000-0000-4000-8000-000000000001','b4250000-0000-4000-8000-000000000002',repeat('4',64),'complete','Synthetic canary client','canary-client@example.test','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
-- 1..3 are large enough for the canary, 4 is not.
insert into public.enquiry_files(id,enquiry_id,ordinal,storage_path,mime_type,safe_extension,byte_size,upload_state,uploaded_at)
select ('e4250000-0000-4000-8000-00000000000'||n)::uuid,'b4250000-0000-4000-8000-000000000001',n-1,
  'clients/d4250000-0000-4000-8000-000000000001/enquiries/b4250000-0000-4000-8000-000000000001/references/e4250000-0000-4000-8000-00000000000'||n||'.jpg',
  'image/jpeg','jpg',case when n=4 then 70 else 2000000 end,'ready',now()
from generate_series(1,4) n;
insert into storage.objects(bucket_id,name,metadata,version)
select 'crm-files',f.storage_path,jsonb_build_object('size',f.byte_size,'mimetype',f.mime_type),'synthetic-v1'
from public.enquiry_files f where f.id::text like 'e4250000-%';

create function pg_temp.act(p_user integer, p_client text default 'oauth-canary-synthetic') returns text language sql as $$
  select set_config('request.jwt.claims',json_build_object('role','authenticated',
    'sub','f4250000-0000-4000-8000-00000000000'||p_user,'client_id',p_client)::text,true)
$$;
create function pg_temp.image(n integer) returns uuid language sql as $$
  select ('e4250000-0000-4000-8000-00000000000'||n)::uuid $$;
-- Object facts as the Worker would have just resolved them.
create temporary table seen(n integer primary key, object_id uuid, updated_at timestamptz);
insert into seen select n,o.id,o.updated_at from generate_series(1,3) n
join public.enquiry_files f on f.id=pg_temp.image(n)
join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path;
create function pg_temp.consume(n integer, p_version text default 'synthetic-v1', p_size bigint default 2000000,
  p_parent uuid default 'b4250000-0000-4000-8000-000000000001') returns boolean language sql as $$
  select public.gpt_consume_image_preview_permit('enquiry',p_parent,pg_temp.image(n),
    s.object_id,s.updated_at,p_version,p_size,'image/jpeg') from seen s where s.n=$1 $$;
create function pg_temp.admit(p_slot integer, n integer, p_ref text, p_actor integer default 1) returns void language sql as $$
  select public.service_admit_image_preview_canary(p_slot,
    ('f4250000-0000-4000-8000-00000000000'||p_actor)::uuid,'oauth-canary-synthetic','enquiry',
    'b4250000-0000-4000-8000-000000000001',pg_temp.image(n),now()+interval '10 minutes',p_ref) $$;
create function pg_temp.state() returns text language sql as
  $$ select public.service_read_image_preview_canary()->>'state' $$;
grant select on seen to authenticated, service_role;
grant execute on function pg_temp.act(integer,text),pg_temp.image(integer),pg_temp.consume(integer,text,bigint,uuid),
  pg_temp.state() to public;

select ok(has_function_privilege('authenticated',f,'EXECUTE')=a and has_function_privilege('service_role',f,'EXECUTE')=s
  and not has_function_privilege('anon',f,'EXECUTE'),'grants: '||f)
from (values
 ('public.gpt_consume_image_preview_permit(text,uuid,uuid,uuid,timestamptz,text,bigint,text)',true,false),
 ('public.service_admit_image_preview_canary(integer,uuid,text,text,uuid,uuid,timestamptz,text)',false,true),
 ('public.service_verify_image_preview_canary(integer,text)',false,true),
 ('public.service_stop_image_preview_canary()',false,true),
 ('public.service_read_image_preview_canary()',false,true)) g(f,a,s);
select ok(not has_table_privilege(r,'crm_private.mcp_image_preview_canary_'||t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'no table access: '||r||' '||t)
from unnest(array['anon','authenticated','service_role']) r, unnest(array['gate','permit','event']) t;
select is(pg_temp.state(),'CLOSED','the migration admits nobody');

set local role authenticated;
select pg_temp.act(1);
select is(public.gpt_artist_context('a1111111-1111-4111-8111-111111111111')->>'active_artist_id',
  'a1111111-1111-4111-8111-111111111111','the owner selects an artist');
select is(pg_temp.consume(1),false,'CLOSED refuses');
reset role;

select throws_ok($$select pg_temp.admit(2,1,'review-slot2-early')$$,'55000',null,'no second slot before the first');
select throws_ok($$select pg_temp.admit(1,1,'review-not-owner',2)$$,'42501',null,'only an owner can be admitted');
select throws_ok($$select pg_temp.admit(1,4,'review-small-image')$$,'23514',null,'an image under the cap cannot be admitted');
select lives_ok($$select pg_temp.admit(1,1,'review-slot1')$$,'slot 1 admitted');
select is(pg_temp.state(),'READY','one active slot');
select throws_ok($$select pg_temp.admit(2,2,'review-slot2-ready')$$,'55000',null,'no admission while READY');

set local role authenticated;
select pg_temp.act(3);
select is(pg_temp.consume(1),false,'another owner is refused');
select pg_temp.act(2);
select is(pg_temp.consume(1),false,'another actor is refused');
select pg_temp.act(1,'some-other-client');
select is(pg_temp.consume(1),false,'another client is refused');
select pg_temp.act(1);
select is(pg_temp.consume(2),false,'another image is refused');
select is(pg_temp.consume(1,'synthetic-v2'),false,'another object version is refused');
select is(pg_temp.consume(1,'synthetic-v1',2000001),false,'another size is refused');
select is(pg_temp.consume(1,'synthetic-v1',2000000,'b4250000-0000-4000-8000-000000000009'),false,'another parent is refused');
reset role;
update public.enquiry_files set upload_state='pending',uploaded_at=null where id=pg_temp.image(1);
set local role authenticated;
select pg_temp.act(1);
select is(pg_temp.consume(1),false,'the record is authorised again at consume');
reset role;
update public.enquiry_files set upload_state='ready',uploaded_at=now() where id=pg_temp.image(1);
select is(pg_temp.state(),'READY','refusals spend nothing');
set local role authenticated;
select pg_temp.act(1);
select is(pg_temp.consume(1),true,'the admitted call claims the permit');
select is(pg_temp.consume(1),false,'it cannot be claimed twice');
reset role;
select is(pg_temp.state(),'CLAIMED','claim closes admission');

select throws_ok($$select pg_temp.admit(2,2,'review-slot2-unverified')$$,'55000',null,'slot 2 waits for verification');
select throws_ok($$select public.service_verify_image_preview_canary(2,'review-wrong-slot')$$,'55000',null,'only the claimed slot can be verified');
select lives_ok($$select public.service_verify_image_preview_canary(1,'review-slot1-terminal')$$,'slot 1 verified');
select throws_ok($$select pg_temp.admit(2,2,'review-slot1')$$,'23505',null,'slot 2 needs its own decision');
select throws_ok($$select pg_temp.admit(2,1,'review-same-object')$$,'23505',null,'one object pays once');
select is(pg_temp.state(),'CLAIMED','a refused admission leaves the gate closed');
select lives_ok($$select pg_temp.admit(2,2,'review-slot2')$$,'slot 2 admitted by a later decision');

select is(public.service_stop_image_preview_canary(),'STOPPED','stop');
select is(public.service_stop_image_preview_canary(),'STOPPED','stop is idempotent');
set local role authenticated;
select pg_temp.act(1);
select is(pg_temp.consume(2),false,'a stopped gate refuses the unspent permit');
reset role;
select throws_ok($$select pg_temp.admit(2,3,'review-after-stop')$$,'55000',null,'no admission after stop');
select throws_ok($$update crm_private.mcp_image_preview_canary_gate set state='READY',active_slot=2$$,'55000',null,'STOPPED is permanent');
select throws_ok($$delete from crm_private.mcp_image_preview_canary_gate$$,'55000',null,'the gate cannot be deleted');
select throws_ok($$update crm_private.mcp_image_preview_canary_permit set expires_at=expires_at$$,'55000',null,'permits are immutable');
select throws_ok($$delete from crm_private.mcp_image_preview_canary_event$$,'55000',null,'events cannot be deleted');
select throws_ok($$truncate crm_private.mcp_image_preview_canary_event$$,'55000',null,'events cannot be truncated');
select is((select jsonb_agg(e->>'kind'||coalesce(e->>'slot','') order by ord)
  from jsonb_array_elements(public.service_read_image_preview_canary()->'events') with ordinality x(e,ord)),
  '["admitted1","claimed1","verified1","admitted2","stopped"]'::jsonb,'the history reads back in order');

select * from finish(true);
rollback;
