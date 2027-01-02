-- Synthetic isolated fixture only. Roll back all rows; never execute live.
begin;
select plan(1);
create function pg_temp.refused(p_sql text,p_reason text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlerrm like '%'||p_reason||'%' then return; end if;
    raise exception 'expected %, got %',p_reason,sqlerrm;
  end;
  raise exception 'operation was not refused';
end $$;

insert into auth.users(id,email) values
 ('ea100000-0000-4000-8000-000000000001','manual-reel-fixture@example.test'),
 ('ea100000-0000-4000-8000-000000000002','manual-reel-denied@example.test');
insert into public.profiles(id,email,role,is_active) values
 ('ea100000-0000-4000-8000-000000000001','manual-reel-fixture@example.test','booking_manager',true),
 ('ea100000-0000-4000-8000-000000000002','manual-reel-denied@example.test','booking_manager',true);
insert into public.artists(id,slug,display_name,timezone,default_currency,is_active) values
 ('ea200000-0000-4000-8000-000000000001','manual-reel-fixture','Manual Reel Fixture','Europe/London','GBP',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active)
values ('ea100000-0000-4000-8000-000000000001','ea200000-0000-4000-8000-000000000001','artist',false,false,false,true,true);
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
values ('ea200000-0000-4000-8000-000000000001','instagram','instagram_login','manual-reel-fixture-instagram',
        '{"instagram_user_id":"17841400000000991"}',true);

select pg_temp.refused($q$select public.service_register_manual_reel_observation(null,null,null,null,null,null)$q$,'backend-only');
select set_config('request.jwt.claims','{"role":"service_role"}',true);

do $$
declare
  p uuid := 'ea100000-0000-4000-8000-000000000001';
  denied uuid := 'ea100000-0000-4000-8000-000000000002';
  a uuid := 'ea200000-0000-4000-8000-000000000001';
  k text := 'manual-reel-fixture-instagram';
  account text := '17841400000000991';
  manual text := '18000000000000991';
  variant text := '18000000000000992';
  fresh timestamptz := date_trunc('second',clock_timestamp())-interval '1 hour';
  due timestamptz := date_trunc('second',clock_timestamp())-interval '24 hours 5 minutes';
  claim uuid; captured_bundle jsonb;
begin
  assert has_function_privilege('service_role','public.service_register_manual_reel_observation(uuid,uuid,text,timestamptz,text,text)','execute');
  assert not has_function_privilege('authenticated','public.service_register_manual_reel_observation(uuid,uuid,text,timestamptz,text,text)','execute');
  assert not has_function_privilege('anon','public.service_list_manual_reel_observations(uuid,uuid)','execute');
  assert not has_function_privilege('authenticated','public.service_delete_manual_reel_observation(uuid,uuid,text)','execute');
  perform pg_temp.refused(format('select public.service_register_manual_reel_observation(%L,%L,%L,%L,%L,%L)',denied,a,manual,fresh,k,account),'artist access missing');
  perform pg_temp.refused(format('select public.service_register_manual_reel_observation(%L,%L,%L,%L,%L,%L)',p,a,manual,fresh,k,'17841400000000992'),'connection changed');
  perform pg_temp.refused(format('select public.service_register_manual_reel_observation(%L,%L,%L,%L,%L,%L)',p,a,manual,due,k,account),'before its first window');
  assert public.service_register_manual_reel_observation(p,a,manual,fresh,k,account);
  assert not public.service_register_manual_reel_observation(p,a,manual,fresh,k,account);
  assert exists(select 1 from crm_private.reel_insight_posts x where x.media_id=manual and x.source_kind='manual_owned' and x.placement='unknown' and x.variant_id is null and x.render_sha256 is null);
  assert public.service_register_reel_post(a,variant,fresh,'regular',repeat('a',64),repeat('b',64));
  perform pg_temp.refused(format('select public.service_register_manual_reel_observation(%L,%L,%L,%L,%L,%L)',p,a,variant,fresh,k,account),'different receipt');
  perform pg_temp.refused(format('select public.service_register_reel_post(%L,%L,%L,%L,%L,%L)',a,manual,fresh,'regular',repeat('c',64),repeat('d',64)),'different receipt');
  assert (select count(*)=3 from public.service_list_manual_reel_observations(p,a));
  assert not exists(select 1 from public.service_list_manual_reel_observations(p,a) x where x.media_id<>manual or x.placement<>'unknown');
  assert (select count(*)=3 from public.service_list_reel_insights(a));
  assert not exists(select 1 from public.service_list_reel_insights(a) x where x.media_id<>variant);
  assert not public.service_delete_reel_post(a,manual);
  assert not public.service_delete_manual_reel_observation(p,a,variant);
  assert not exists(select 1 from public.service_claim_reel_insights(5));
  -- Advance only the synthetic publication time to an exact future-slot test.
  update crm_private.reel_insight_posts x set published_at=due where x.media_id=manual;
  select c.claim_token into strict claim from public.service_claim_reel_insights(5) c where c.media_id=manual and c.age_hours=24;
  assert not exists(select 1 from public.service_claim_reel_insights(5));
  captured_bundle:=jsonb_build_object('captured_at',to_char(clock_timestamp() at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'media',jsonb_build_object('id',manual,'owner',jsonb_build_object('id',account),'timestamp',to_char(due at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS"+0000"')),
    'insights',jsonb_build_object('data',jsonb_build_array(
      jsonb_build_object('id',manual||'/insights/views/lifetime','name','views','period','lifetime','values','[{"value":7}]'::jsonb),
      jsonb_build_object('id',manual||'/insights/reels_skip_rate/lifetime','name','reels_skip_rate','period','lifetime','values','[]'::jsonb))));
  assert public.service_record_reel_insights(claim,'v25.0',captured_bundle);
  assert exists(select 1 from public.service_list_manual_reel_observations(p,a) x where x.age_hours=24 and x.status='captured' and x.bundle=captured_bundle);
  assert not exists(select 1 from public.service_list_reel_insights(a) x where x.bundle is not null);
  update public.artist_memberships set can_manage_integrations=false where profile_id=p and artist_id=a;
  perform pg_temp.refused(format('select public.service_delete_manual_reel_observation(%L,%L,%L)',p,a,manual),'cannot manage integrations');
  update public.artist_memberships set can_manage_integrations=true where profile_id=p and artist_id=a;
  assert public.service_delete_manual_reel_observation(p,a,manual);
  assert not exists(select 1 from crm_private.reel_insight_readings x where x.media_id=manual);
  assert exists(select 1 from crm_private.reel_insight_posts x where x.media_id=variant and x.source_kind='variant');
end $$;
select pass('Manual-owned Reel exact contract: service scope, provenance, receipt, claim, capture and deletion');
select * from finish();
rollback;
