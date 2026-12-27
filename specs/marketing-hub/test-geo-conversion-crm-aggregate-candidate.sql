\set ON_ERROR_STOP on
-- One disposable canonical PG17 fixture. All synthetic DDL/rows/grants roll back.
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
do $$begin
 if current_database()<>'postgres' or coalesce(current_setting('geo.conversion_ci',true),'')<>'1748-local'
    or inet_server_addr() is null or current_setting('server_version_num')::int not between 170000 and 179999
 then raise exception 'disposable_pg17_required';end if;
end$$;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table conversion_fixture(n integer, enquiry_id uuid);
insert into auth.users(id,email) values
 ('17480000-0000-4000-8000-000000000011','conversion-owner@example.test'),
 ('17480000-0000-4000-8000-000000000012','conversion-other@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('17480000-0000-4000-8000-000000000011','conversion-owner@example.test','Synthetic conversion owner','owner',true),
 ('17480000-0000-4000-8000-000000000012','conversion-other@example.test','Synthetic conversion other','booking_manager',true);
insert into public.booking_sources(id,public_source_id,artist_id,source_key,allowed_origin,form_version,is_active,source_kind,display_label,created_at,updated_at)
select '17480000-0000-4000-8000-000000000021','17480000-0000-4000-8000-000000000022',id,'conversion-fixture-website',
 'https://conversion.example.test','booking-v1',true,'external','Synthetic source','2026-05-29T00:00:00Z','2026-05-29T00:00:00Z'
from public.artists where slug='vladimir';
insert into public.booking_sources(id,public_source_id,artist_id,source_key,allowed_origin,form_version,is_active,source_kind,display_label,created_at,updated_at)
select '17480000-0000-4000-8000-000000000031','17480000-0000-4000-8000-000000000032',id,'conversion-fixture-other',
 'https://other.example.test','booking-v1',true,'external','Synthetic other source','2026-05-29T00:00:00Z','2026-05-29T00:00:00Z'
from public.artists where slug='vladimir';
grant usage on schema crm_private to service_role;
grant execute on function crm_private.marketing_geo_admit_property_candidate(uuid,uuid,text,text,jsonb,boolean) to service_role;
-- Obtain fixture artist from existing canonical seeded identity, not production.
select id::text as fixture_artist from public.artists where slug='vladimir' \gset
select set_config('geo.fixture_artist',:'fixture_artist',true);
set local role service_role;
select crm_private.marketing_geo_admit_property_candidate(
 '17480000-0000-4000-8000-000000000011',:'fixture_artist'::uuid,'conversion-fixture','conversion-fixture','["conversion.example.test"]',true) is not null as admitted \gset
reset role;
revoke execute on function crm_private.marketing_geo_admit_property_candidate(uuid,uuid,text,text,jsonb,boolean) from service_role;
do $$declare i int; r jsonb; v_id uuid; v_key uuid; v_source text;v_origin text;v_email text;
begin
 for i in 1..5 loop
   v_key:=('17480000-0000-4000-8000-0000000000'||lpad(i::text,2,'0'))::uuid;
   v_source:=case when i=3 then 'conversion-fixture-other' else 'conversion-fixture-website' end;
   v_origin:=case when i=3 then 'https://other.example.test' else 'https://conversion.example.test' end;
   v_email:=case when i<=2 then 'conversion-repeat@example.test' else 'conversion-fixture-'||i||'@example.test' end;
   r:=public.create_trusted_enquiry_intake(v_source,v_origin,'booking-v1',v_key,
     jsonb_build_object('full_name','Synthetic conversion test','email',v_email,'preferred_contact','Email'),
     jsonb_build_object('project_type','Black and grey realism','placement','Forearm','approximate_size','20 cm',
      'cover_up','No','preferred_timing','Flexible','idea','Synthetic conversion fixture only','source','/booking/',
      'landing_page',v_origin||'/booking/','privacy_acknowledged',true,'privacy_notice_version','2026-09-14'),
     jsonb_build_array(jsonb_build_object('mime_type','image/jpeg','safe_extension','jpg','byte_size',2048,'original_filename','reference.jpg')));
   v_id:=(r->>'enquiry_id')::uuid;
   if i<>5 then
     perform public.mark_enquiry_file_uploaded(f.id) from public.enquiry_files f where f.enquiry_id=v_id;
     perform public.finalize_enquiry_intake(v_id);
   end if;
   update public.enquiries set created_at=case when i=2 then '2026-06-01T23:30:00Z'::timestamptz else '2026-05-31T23:30:00Z'::timestamptz end,
     excluded_from_analytics=(i=4) where id=v_id;
   insert into conversion_fixture values(i,v_id);
 end loop;
end$$;
do $$declare e public.enquiries%rowtype;p_id uuid;v_day timestamptz;
begin
 select * into e from public.enquiries where id=(select enquiry_id from conversion_fixture where n=1);
 select id into p_id from public.projects where enquiry_id=e.id and artist_id=e.artist_id limit 1;
 if not found then
   insert into public.projects(artist_id,client_id,enquiry_id,title,status)
   values(e.artist_id,e.client_id,e.id,'Synthetic conversion project','draft') returning id into p_id;
 end if;
 v_day:=date_trunc('day',now())+interval '10 days';
 insert into public.sessions(artist_id,client_id,enquiry_id,project_id,appointment_type,status,start_at,end_at)
 values(e.artist_id,e.client_id,e.id,p_id,'tattoo_session','confirmed',v_day,v_day+interval '7 hours'),
       (e.artist_id,e.client_id,null,p_id,'tattoo_session','confirmed',v_day+interval '1 day',v_day+interval '1 day 7 hours');
end$$;
\ir geo-conversion-crm-aggregate-candidate.sql
-- Temporary fixture-only grant so real authenticated owner/nonowner calls are tested.
grant usage on schema crm_private to authenticated;
grant execute on function crm_private.geo_conversion_crm_aggregate_candidate(uuid,text,uuid,text,timestamptz,date,date,text) to authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"17480000-0000-4000-8000-000000000011"}',true);
set local role authenticated;
do $$declare v jsonb;config text:='{"schema":"geo-lead-source-v1","site":"conversion.example.test","ga4_property":"properties/123","booking_source_ids":["17480000-0000-4000-8000-000000000021"]}'; a uuid;
begin
 a:=current_setting('geo.fixture_artist')::uuid;
 if a is null then raise exception 'fixture_owner_source_not_visible';end if;
 v:=crm_private.geo_conversion_crm_aggregate_candidate(a,'conversion-fixture','17480000-0000-4000-8000-000000000022',
   'https://conversion.example.test','2026-05-30T12:00:00Z','2026-06-01','2026-06-07',config);
 if v->>'status' is distinct from 'observed'
   or v->'aggregate'->>'schema' is distinct from 'geo-lead-aggregate-v1'
   or v->'aggregate'->'days'->>'2026-06-01' is distinct from '1'
   or v->'aggregate'->'days'->>'2026-06-02' is distinct from '1'
   or v->'aggregate'->'days'->>'2026-06-07' is distinct from '0'
   or v->'aggregate'->>'distinct_clients' is distinct from '1'
   or v->'booking_cohort'->>'count' is distinct from '1'
   or v->'aggregate'->'receipt'->>'config_sha256' is distinct from encode(sha256(convert_to(config,'UTF8')),'hex')
 then raise exception 'wrong_source_or_day_or_cohort_aggregate';end if;
 v:=crm_private.geo_conversion_crm_aggregate_candidate(a,'conversion-fixture','17480000-0000-4000-8000-000000000022',
   'https://conversion.example.test','2026-06-02T00:00:00Z','2026-06-01','2026-06-07',config);
 if v->>'status' is distinct from 'unknown' or v->'aggregate' is distinct from 'null'::jsonb then
   raise exception 'historical_mapping_not_refused';end if;
 begin
   perform crm_private.geo_conversion_crm_aggregate_candidate(a,'conversion-fixture','17480000-0000-4000-8000-000000000022',
    'https://conversion.example.test','2026-05-30T12:00:00Z','2026-06-01','2026-06-07',
    replace(config,'17480000-0000-4000-8000-000000000021','17480000-0000-4000-8000-000000000022'));
   raise exception 'public_selector_as_internal_id_not_refused';
 exception when invalid_parameter_value then null;end;
end$$;
reset role;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"17480000-0000-4000-8000-000000000012"}',true);
set local role authenticated;
do $$begin
 begin
   perform crm_private.geo_conversion_crm_aggregate_candidate(current_setting('geo.fixture_artist')::uuid,'conversion-fixture','17480000-0000-4000-8000-000000000022',
    'https://conversion.example.test','2026-05-30T12:00:00Z','2026-06-01','2026-06-07','{}');
   raise exception 'nonowner_not_refused';
 exception when insufficient_privilege then null;end;
end$$;
reset role;
rollback;
select 'PASS GEO CRM aggregate exact prospective source, UK day, distinct cohort, unknown and owner scope' as result;
