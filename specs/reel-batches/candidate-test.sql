-- Synthetic contract test of the draft. Everything is rolled back.
begin;
create function pg_temp.refused(p_sql text, p_code text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate = p_code then return; end if;
    raise exception 'expected %, got % %', p_code, sqlstate, sqlerrm;
  end;
  raise exception 'not refused: %', p_sql;
end $$;
create function pg_temp.package(p_seed text) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('position', n, 'variant_id', encode(sha256((p_seed || 'v' || n)::bytea), 'hex'),
    'render_sha256', encode(sha256((p_seed || 'r' || n)::bytea), 'hex'), 'bytes', 1000, 'duration_ms', 9000,
    'style', 'reveal_first', 'tempo_bpm', 80, 'caption', 'Synthetic ' || n, 'cover_ms', 0))
  from generate_series(1, 5) n $$;

insert into auth.users(id, email) values
  ('eb100000-0000-4000-8000-000000000001', 'reel-batch-fixture@example.test'),
  ('eb100000-0000-4000-8000-000000000002', 'reel-batch-denied@example.test');
insert into public.profiles(id, email, role, is_active) values
  ('eb100000-0000-4000-8000-000000000001', 'reel-batch-fixture@example.test', 'booking_manager', true),
  ('eb100000-0000-4000-8000-000000000002', 'reel-batch-denied@example.test', 'booking_manager', true);
insert into public.artists(id, slug, display_name, timezone, default_currency, is_active) values
  ('eb200000-0000-4000-8000-000000000001', 'reel-batch-one', 'Reel Batch One', 'Europe/London', 'GBP', true),
  ('eb200000-0000-4000-8000-000000000002', 'reel-batch-two', 'Reel Batch Two', 'Europe/London', 'GBP', true);
insert into public.artist_memberships(profile_id, artist_id, access_level, can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active)
select 'eb100000-0000-4000-8000-000000000001', a.id, 'artist', false, false, false, true, true
from public.artists a where a.slug in ('reel-batch-one', 'reel-batch-two');
insert into public.artist_integrations(artist_id, integration_type, provider, integration_key, configuration, is_enabled) values
  ('eb200000-0000-4000-8000-000000000001', 'instagram', 'instagram_login', 'reel-batch-one-instagram', '{"instagram_user_id":"17841400000000881"}', true),
  ('eb200000-0000-4000-8000-000000000002', 'instagram', 'instagram_login', 'reel-batch-two-instagram', '{"instagram_user_id":"17841400000000882"}', true);

select pg_temp.refused($q$select * from public.service_claim_reel_publications(5, true)$q$, '42501');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Test helpers use a fixed synthetic consent generation, never a provider.
create function pg_temp.approve(p uuid,a uuid,b uuid,r integer) returns integer language sql as $$
  select public.service_approve_reel_batch(p,a,b,r,repeat('a',64),'eb300000-0000-4000-8000-000000000001') $$;
create function pg_temp.begin_publish(t uuid) returns boolean language sql as $$
  select public.service_record_reel_publication(t,'begin',null,repeat('a',64),'eb300000-0000-4000-8000-000000000001') $$;

do $$
declare
  p uuid := 'eb100000-0000-4000-8000-000000000001';
  denied uuid := 'eb100000-0000-4000-8000-000000000002';
  a uuid := 'eb200000-0000-4000-8000-000000000001';
  other uuid := 'eb200000-0000-4000-8000-000000000002';
  v_batch uuid; v_rev integer; v_items uuid[]; v_edit jsonb; v_claim record; v_token uuid; v_row record;
  v_start timestamptz := date_trunc('second', clock_timestamp()) + interval '1 day';
  v_done timestamptz; v_attempt uuid; v_old_attempt uuid; v_upload jsonb; v_gen jsonb; v_version text; v_new_anchor uuid := 'eb300000-0000-4000-8000-000000000002';
begin
  assert not has_function_privilege('authenticated', 'public.service_approve_reel_batch(uuid,uuid,uuid,integer,text,uuid)', 'execute');
  assert not has_table_privilege('service_role', 'crm_private.reel_batch_items', 'select');
  assert (select not public from storage.buckets where id = 'reel-packages');

  v_gen:=public.service_reel_consent_binding(p,a);
  perform public.service_record_reel_consent(p,a,repeat('a',64),'eb300000-0000-4000-8000-000000000001',
    clock_timestamp()+interval '2 days',(v_gen->>'integration_id')::uuid,(v_gen->>'integration_updated_at')::timestamptz);
  -- Import: exact five, idempotent, per artist, authorised.
  perform pg_temp.refused(format('select public.service_import_reel_batch(%L,%L,%L,%L)', denied, a, repeat('a', 64), pg_temp.package('x')), '42501');
  perform pg_temp.refused(format('select public.service_import_reel_batch(%L,%L,%L,%L)', p, a, repeat('a', 64), pg_temp.package('x') - 4), '22023');
  v_batch := public.service_import_reel_batch(p, a, repeat('a', 64), pg_temp.package('x'));
  assert v_batch = public.service_import_reel_batch(p, a, repeat('a', 64), pg_temp.package('x'));
  perform pg_temp.refused(format('select public.service_import_reel_batch(%L,%L,%L,%L)', p, a, repeat('b', 64), pg_temp.package('x')), '23505');
  assert public.service_list_reel_batches(p, other) = '[]'::jsonb;
  perform pg_temp.refused(format('select public.service_import_reel_batch(%L,%L,%L,%L)', p, other, repeat('a',64),pg_temp.package('x')), '23505');
  perform pg_temp.refused(format('select pg_temp.approve(%L,%L,%L,1)', p, other, v_batch), 'P0002');
  select array_agg(i.id order by i.position) into v_items from crm_private.reel_batch_items i where i.batch_id = v_batch;

  -- Review: one save, stale screens refused, a manual track is not publishable.
  select jsonb_agg(jsonb_build_object('id', v_items[n], 'caption', 'Edited ' || n, 'cover_ms', 1500,
    'audio', case when n = 1 then '{"source":"library","audio_id":"587784541076604","title":"T"}' else '{"source":"none"}' end::jsonb,
    'scheduled_at', v_start + (n - 1) * interval '1 hour')) into v_edit from generate_series(1, 5) n;
  v_rev := public.service_save_reel_batch(p, a, v_batch, 1, v_edit);
  assert v_rev = 2;
  perform pg_temp.refused(format('select public.service_save_reel_batch(%L,%L,%L,1,%L)', p, a, v_batch, v_edit), '55006');
  perform pg_temp.refused(format('select pg_temp.approve(%L,%L,%L,2)', p, a, v_batch), '22023'); -- no files yet
  for n in 1..5 loop
    perform pg_temp.refused(format('select public.service_reel_batch_item(%L,%L,%L,%L)', p, a, v_items[n], 'upload_verified'), '55000');
    v_upload:=public.service_reel_batch_item(p,a,v_items[n],'upload_issued');
    v_attempt:=(v_upload->>'upload_attempt')::uuid;
    if n=1 then
      v_old_attempt:=v_attempt;
      v_upload:=public.service_reel_batch_item(p,a,v_items[n],'upload_issued');
      v_attempt:=(v_upload->>'upload_attempt')::uuid;
      assert v_attempt<>v_old_attempt;
      perform pg_temp.refused(format('select public.service_reel_batch_item(%L,%L,%L,%L,%L)',p,a,v_items[n],'upload_probe',v_old_attempt),'55000');
    end if;
    assert v_upload->>'path'=format('artists/%s/%s/%s/%s.mp4',a,v_batch,v_items[n],v_attempt);
    v_version:=gen_random_uuid()::text;
    insert into storage.objects(bucket_id,name,version) values('reel-packages',v_upload->>'path',v_version);
    assert public.service_reel_batch_item(p,a,v_items[n],'upload_probe',v_attempt)->>'object_version'=v_version;
    perform pg_temp.refused(format('select public.service_reel_batch_item(%L,%L,%L,%L,%L,%L)',p,a,v_items[n],'upload_verified',v_attempt,'stale-version'),'55000');
    perform public.service_reel_batch_item(p,a,v_items[n],'upload_verified',v_attempt,v_version);
  end loop;
  perform pg_temp.refused(format('select public.service_reel_batch_item(%L,%L,%L,%L)', p, a, v_items[1], 'upload_issued'), '55000');
  perform pg_temp.refused(format('select pg_temp.approve(%L,%L,%L,2)', p, a, v_batch), '23P01'); -- hourly is too dense
  select jsonb_agg(e || jsonb_build_object('scheduled_at', v_start + (o - 1) * interval '1 day')) into v_edit
  from jsonb_array_elements(v_edit) with ordinality x(e, o);
  v_rev := public.service_save_reel_batch(p, a, v_batch, 2, jsonb_set(v_edit, '{4,audio}', '{"source":"manual","title":"In app"}'));
  perform pg_temp.refused(format('select pg_temp.approve(%L,%L,%L,%s)', p, a, v_batch, v_rev), '22023');
  v_rev := public.service_save_reel_batch(p, a, v_batch, v_rev, v_edit);
  assert pg_temp.approve(p, a, v_batch, v_rev) = 5;
  perform pg_temp.refused(format('select public.service_save_reel_batch(%L,%L,%L,%s,%L)', p, a, v_batch, v_rev + 1, v_edit), '55000');

  -- Nothing runs early; the last one is withdrawn, edited and closed.
  assert not exists (select 1 from public.service_claim_reel_publications(5, true));
  assert public.service_withdraw_reel_batch(p, a, v_batch, v_items[5], 'reopen') = 1;
  assert public.service_withdraw_reel_batch(p, a, v_batch, v_items[5], 'cancel') = 1;
  update crm_private.reel_batch_items set upload_issued_at=clock_timestamp()-interval '4 hours' where id=v_items[5];
  select * into strict v_claim from public.service_claim_reel_publications(5, false); -- only expired upload paths handed out
  assert v_claim.item_id = v_items[5] and v_claim.state = 'cancelled';
  perform public.service_record_reel_publication(v_claim.claim_token, 'cleaned');
  assert not exists (select 1 from public.service_claim_reel_publications(5, true));

  -- Item 1: container, one begin, known media id, same registry as the readings.
  update crm_private.reel_batch_items set scheduled_at = clock_timestamp() - interval '5 minutes' where id = v_items[1];
  assert not exists (select 1 from public.service_claim_reel_publications(5, false));
  select * into strict v_claim from public.service_claim_reel_publications(5, true);
  assert v_claim.item_id = v_items[1] and v_claim.state = 'scheduled' and v_claim.audio ->> 'audio_id' = '587784541076604'
    and v_claim.caption = 'Edited 1';
  assert not exists (select 1 from public.service_claim_reel_publications(5, true)); -- leased
  perform pg_temp.refused(format('select pg_temp.begin_publish(%L)', v_claim.claim_token), '55000');
  perform public.service_record_reel_publication(v_claim.claim_token, 'container', '17900000000000001');
  update crm_private.reel_batch_items set claimed_at = claimed_at - interval '5 minutes' where id = v_items[1];
  select * into strict v_claim from public.service_claim_reel_publications(5, true);
  assert v_claim.state = 'container' and v_claim.container_id = '17900000000000001';
  update public.artist_integrations set is_enabled = false where artist_id = a;
  perform pg_temp.refused(format('select pg_temp.begin_publish(%L)', v_claim.claim_token), '55000');
  update public.artist_integrations set is_enabled = true where artist_id = a;
  -- Represent the prior transaction generation (the fixture itself is a single transaction).
  update crm_private.reel_batch_items set approved_integration_updated_at=approved_integration_updated_at-interval '1 second' where id=v_items[1];
  perform pg_temp.refused(format('select pg_temp.begin_publish(%L)',v_claim.claim_token),'55000');
  update crm_private.reel_batch_items set approved_integration_updated_at=approved_integration_updated_at+interval '1 second' where id=v_items[1];
  update crm_private.reel_publishing_consents set consent_anchor=v_new_anchor where artist_id=a;
  perform pg_temp.refused(format('select pg_temp.begin_publish(%L)',v_claim.claim_token),'55000');
  update crm_private.reel_publishing_consents set consent_anchor='eb300000-0000-4000-8000-000000000001' where artist_id=a;
  perform pg_temp.begin_publish(v_claim.claim_token);
  perform pg_temp.refused(format('select pg_temp.begin_publish(%L)', v_claim.claim_token), '55000');
  perform pg_temp.refused(format('select public.service_withdraw_reel_batch(%L,%L,%L,%L,%L)', p, a, v_batch, v_items[1], 'cancel'), '55000');
  perform public.service_record_reel_publication(v_claim.claim_token, 'media', '18000000000000881');
  v_done := date_trunc('second', clock_timestamp()) - interval '1 second';
  perform public.service_record_reel_publication(v_claim.claim_token, 'confirmed', v_done::text);
  select * into strict v_row from crm_private.reel_insight_posts x where x.media_id = '18000000000000881';
  assert v_row.placement = 'trial' and v_row.source_kind = 'variant' and v_row.published_at = v_done
    and v_row.render_sha256 = encode(sha256('xr1'), 'hex') and v_row.variant_id = encode(sha256('xv1'), 'hex');
  assert (select count(*) = 3 from public.service_list_reel_insights(a));

  -- Item 2: the worker died after begin. Unknown, never offered for publishing again.
  update crm_private.reel_batch_items set scheduled_at = clock_timestamp() - interval '5 minutes', state = 'container',
    container_id = '17900000000000002' where id = v_items[2];
  select c.claim_token into strict v_token from public.service_claim_reel_publications(5, true) c where c.item_id = v_items[2];
  perform pg_temp.begin_publish(v_token);
  update crm_private.reel_batch_items set claimed_at = claimed_at - interval '5 minutes' where id = v_items[2];
  select * into strict v_claim from public.service_claim_reel_publications(5, true) c where c.item_id = v_items[2];
  assert v_claim.state = 'unknown';
  perform pg_temp.refused(format('select pg_temp.begin_publish(%L)', v_claim.claim_token), '55000');
  perform pg_temp.refused(format('select public.service_record_reel_publication(%L,%L,%L)', v_claim.claim_token, 'container', '17900000000000003'), '55000');
  perform pg_temp.refused(format('select public.service_withdraw_reel_batch(%L,%L,%L,%L,%L)', p, a, v_batch, v_items[2], 'reopen'), '55000');
  perform pg_temp.refused(format('select public.service_link_reel_publication(%L,%L,%L,%L,%L,%L)', p, a, v_items[2], '18000000000000882', v_done, 'regular'), '55000');
  assert public.service_link_reel_publication(p, a, v_items[2], '18000000000000882', v_done, 'trial');
  assert not public.service_link_reel_publication(p, a, v_items[2], '18000000000000882', v_done, 'trial');

  -- Item 3: too late. Missed, not published; a person published it by hand.
  update crm_private.reel_batch_items set scheduled_at = clock_timestamp() - interval '3 hours' where id = v_items[3];
  assert not exists (select 1 from public.service_claim_reel_publications(5, true) c where c.item_id = v_items[3]);
  assert (select state = 'missed' from crm_private.reel_batch_items where id = v_items[3]);
  perform pg_temp.refused(format('select public.service_link_reel_publication(%L,%L,%L,%L,%L,%L)', p, a, v_items[3], '18000000000000882', v_done, 'trial'), '23505');
  assert public.service_link_reel_publication(p, a, v_items[3], '18000000000000883', v_done, 'regular');

  -- A cancelled package can come back; the published variants cannot.
  v_batch := public.service_import_reel_batch(p, other, repeat('c', 64), pg_temp.package('y'));
  assert public.service_withdraw_reel_batch(p, other, v_batch, null, 'cancel') = 5;
  assert v_batch <> public.service_import_reel_batch(p, other, repeat('c', 64), pg_temp.package('y'));
  assert jsonb_array_length(public.service_list_reel_batches(p, other)) = 2;
end $$;
rollback;
