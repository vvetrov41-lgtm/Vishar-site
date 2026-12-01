\set ON_ERROR_STOP on
-- Disposable local Supabase only. All fixtures and candidate DDL roll back.
begin;
\ir registry-candidate.sql
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
create temporary table funnel_fixture (n int, enquiry_id uuid);
do $$
declare i int; r jsonb; v_id uuid; v_key uuid;
begin
  for i in 1..4 loop
    v_key := ('bbbbbbbb-4444-4444-8444-00000000000' || i)::uuid;
    r := public.create_enquiry_intake(v_key,
      jsonb_build_object('full_name','Funnel Test '||i,'email','funnel'||i||'@example.test','preferred_contact','Email'),
      jsonb_build_object('project_type','Black and grey realism','placement','Forearm','approximate_size','20 cm',
        'cover_up','No','preferred_timing','Flexible','idea','Tattoo test, not sent to Meta','source','/booking/',
        'landing_page','https://vishartattoo.com/booking/','privacy_acknowledged',true,'privacy_notice_version','2026-09-14'),
      jsonb_build_array(jsonb_build_object('mime_type','image/jpeg','safe_extension','jpg','byte_size',2048,'original_filename','reference.jpg')));
    v_id := (r->>'enquiry_id')::uuid;
    perform public.mark_enquiry_file_uploaded(f.id) from public.enquiry_files f where f.enquiry_id = v_id;
    perform public.finalize_enquiry_intake(v_id);
    if i <= 3 then
      perform public.service_record_meta_attribution(v_id, v_key::text, true, null, null, 'https://vishartattoo.com/booking/');
    end if;
    perform public.service_record_enquiry_touch_attribution(v_id, v_key, true,
      jsonb_build_object('kind','utm','path','/booking/','referrerHost','facebook.com','utmSource','fb','utmMedium','paid',
        'utmCampaign','120247800617380778','utmContent','120248212423350778','utmTerm','120248210889150778',
        'observedAt',to_char(statement_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      jsonb_build_object('kind','utm','path','/booking/','referrerHost','facebook.com','utmSource','fb','utmMedium','paid',
        'utmCampaign','120247800617380778','utmContent','120248212423350778','utmTerm','120248210889150778',
        'observedAt',to_char(statement_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
    insert into funnel_fixture values (i, v_id);
  end loop;
  update public.enquiries set excluded_from_analytics = true
  where id = (select enquiry_id from funnel_fixture where n = 3);
end $$;


create temporary table booked_project_fixture(n int, project_id uuid);
do $$
declare r jsonb; fixture_row record; v_project uuid; v_day timestamptz;
begin
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from 'null'::jsonb then
    raise exception 'Hidden enquiry cohort disclosed booked count';
  end if;
  update public.enquiries set excluded_from_analytics=false
    where id=(select enquiry_id from funnel_fixture where n=3);
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from '0'::jsonb then
    raise exception 'Visible cohort with no bookings must return zero';
  end if;
  for fixture_row in select ff.n,e.id,e.artist_id,e.client_id from funnel_fixture ff
    join public.enquiries e on e.id=ff.enquiry_id order by ff.n loop
    insert into public.projects(artist_id,client_id,enquiry_id,title,status)
    values(fixture_row.artist_id,fixture_row.client_id,fixture_row.id,'Local booking fixture','draft')
    returning id into v_project;
    insert into booked_project_fixture values(fixture_row.n,v_project);
    v_day:=date_trunc('day',now())+interval '10 days'+fixture_row.n*interval '2 days';
    -- Proposed tattoo and confirmed consultation must not count.
    insert into public.sessions(artist_id,client_id,enquiry_id,project_id,appointment_type,status,start_at,end_at)
    values(fixture_row.artist_id,fixture_row.client_id,fixture_row.id,v_project,'tattoo_session','proposed',v_day,v_day+interval '7 hours'),
      (fixture_row.artist_id,fixture_row.client_id,fixture_row.id,null,'video_consultation','confirmed',v_day-interval '1 hour',v_day-interval '30 minutes');
  end loop;
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from '0'::jsonb then
    raise exception 'Proposed tattoos or consultations counted';
  end if;
  -- Confirm tattoos one by one; the fourth enquiry is deliberately unconsented.
  -- One project-only link, one direct link, one dual link.
  update public.sessions s set status='confirmed', enquiry_id=case when f.n=2 then null else s.enquiry_id end
  from booked_project_fixture f where s.project_id=f.project_id and s.appointment_type='tattoo_session' and f.n in(1,4);
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from 'null'::jsonb then
    raise exception 'One booked enquiry not suppressed';
  end if;
  update public.sessions s set status='confirmed',enquiry_id=null
  from booked_project_fixture f where s.project_id=f.project_id and s.appointment_type='tattoo_session' and f.n=2;
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from 'null'::jsonb then
    raise exception 'Two booked enquiries not suppressed';
  end if;
  update public.sessions s set status='confirmed'
  from booked_project_fixture f where s.project_id=f.project_id and s.appointment_type='tattoo_session' and f.n=3;
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from '3'::jsonb
    or r->'rows'->0->'confirmed_projects' is distinct from '0'::jsonb then
    raise exception 'Three confirmed tattoo bookings in draft projects not counted separately';
  end if;
  insert into public.sessions(artist_id,client_id,enquiry_id,project_id,appointment_type,status,start_at,end_at)
  select s.artist_id,s.client_id,s.enquiry_id,s.project_id,'tattoo_session','confirmed',
    s.start_at+interval '1 day',s.end_at+interval '1 day'
  from public.sessions s join booked_project_fixture f on f.project_id=s.project_id
  where f.n=1 and s.appointment_type='tattoo_session';
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from '3'::jsonb then
    raise exception 'Multiple sessions counted more than once';
  end if;
  r := public.service_meta_crm_funnel('2128002004809955',
    date_trunc('month',now() at time zone 'Africa/Cairo')::date,
    (date_trunc('month',now() at time zone 'Africa/Cairo')+interval '1 month - 1 day')::date);
  if r->'campaign_totals'->0->'booked_tattoo_enquiries' is distinct from '3'::jsonb then
    raise exception 'Visible full-month booking total missing';
  end if;
  update public.projects set status='cancelled' where id=(select project_id from booked_project_fixture where n=3);
  r := public.service_meta_crm_funnel('2128002004809955',current_date-2,current_date+2);
  if r->'rows'->0->'booked_tattoo_enquiries' is distinct from 'null'::jsonb then
    raise exception 'Cancelled project counted';
  end if;
  r := public.service_meta_crm_funnel('2128002004809955',
    date_trunc('month',now() at time zone 'Africa/Cairo')::date,
    (date_trunc('month',now() at time zone 'Africa/Cairo')+interval '1 month - 1 day')::date);
  if r->'campaign_totals'->0->'booked_tattoo_enquiries' is distinct from 'null'::jsonb then
    raise exception 'Suppressed booking cell reconstructed in monthly total';
  end if;
end $$;
rollback;
