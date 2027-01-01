-- Synthetic data only; everything is rolled back.
begin;
select plan(1);

create function pg_temp.refused(p_sql text, p_reason text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm like '%' || p_reason || '%' then return; end if;
    raise exception 'expected "%", got "%" from %', p_reason, sqlerrm, p_sql;
  end;
  raise exception 'not refused: %', p_sql;
end $$;

create function pg_temp.bundle(p_media text, p_account text, p_published timestamptz,
                               p_captured timestamptz default now(), p_skip jsonb default '[]')
returns jsonb language sql as $$
  select jsonb_build_object(
    'captured_at', to_char(p_captured at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'media', jsonb_build_object('id', p_media, 'owner', jsonb_build_object('id', p_account),
      'timestamp', to_char(p_published at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"+0000"')),
    'insights', jsonb_build_object('data', jsonb_build_array(
      jsonb_build_object('id', p_media || '/insights/views/lifetime', 'name', 'views',
        'period', 'lifetime', 'values', '[{"value": 900}]'::jsonb),
      jsonb_build_object('id', p_media || '/insights/reels_skip_rate/lifetime', 'name', 'reels_skip_rate',
        'period', 'lifetime', 'values', p_skip))))
$$;

insert into public.artists (id, slug, display_name) values
  ('e1111111-1111-4111-8111-111111111111', 'reel-test-v', 'Reel Test V'),
  ('e2222222-2222-4222-8222-222222222222', 'reel-test-k', 'Reel Test K');
insert into public.artist_integrations (artist_id, integration_type, provider, integration_key, configuration, is_enabled) values
  ('e1111111-1111-4111-8111-111111111111', 'instagram', 'instagram_login', 'reel-test-v-instagram', '{"instagram_user_id": "17841400000000001"}', true),
  ('e2222222-2222-4222-8222-222222222222', 'instagram', 'instagram_login', 'reel-test-k-instagram', '{"instagram_user_id": "17841400000000002"}', true);

do $$ begin perform pg_temp.refused($q$select * from public.service_claim_reel_insights(5)$q$, 'backend-only'); end $$;
do $$ begin
  assert not has_function_privilege('authenticated', 'public.service_claim_reel_insights(integer)', 'execute');
  assert not has_function_privilege('anon', 'public.service_record_reel_insights(uuid, text, jsonb)', 'execute');
  assert has_function_privilege('service_role', 'public.service_record_reel_insights(uuid, text, jsonb)', 'execute');
  assert not has_table_privilege('service_role', 'crm_private.reel_insight_readings', 'select');
end $$;
set local request.jwt.claims = '{"role": "service_role"}';

do $$
declare
  v uuid := 'e1111111-1111-4111-8111-111111111111';
  k uuid := 'e2222222-2222-4222-8222-222222222222';
  va text := '17841400000000001';
  ka text := '17841400000000002';
  sha text := repeat('c', 64);
  day_at timestamptz := date_trunc('second', now()) - interval '24 hours 10 minutes';
  week_at timestamptz := date_trunc('second', now()) - interval '168 hours 5 minutes';
  late_at timestamptz := date_trunc('second', now()) - interval '26 hours 1 minute';
  claim record;
  v_claim uuid;
  k_claim uuid;
  first_claim uuid;
  good jsonb;
  entry jsonb;
begin
  -- Registration: idempotent, one receipt per Reel, bound to the artist's own account.
  assert public.service_register_reel_post(v, '18000000000000001', day_at, 'trial', repeat('a', 64), sha);
  assert not public.service_register_reel_post(v, '18000000000000001', day_at, 'trial', repeat('a', 64), sha);
  assert public.service_register_reel_post(k, '18000000000000002', week_at, 'trial', repeat('a', 64), sha);
  assert public.service_register_reel_post(v, '18000000000000003', late_at, 'regular', repeat('b', 64), sha);
  perform pg_temp.refused(format('select public.service_register_reel_post(%L, %L, %L, %L, %L, %L)',
    k, '18000000000000001', day_at, 'trial', repeat('d', 64), sha), 'different receipt');
  perform pg_temp.refused(format('select public.service_register_reel_post(%L, %L, %L, %L, %L, %L)',
    v, '18000000000000009', now() + interval '1 hour', 'trial', repeat('d', 64), sha), 'in the future');

  -- Claim: only open slots, each with its own artist and account; the late 24h slot is gone.
  for claim in select * from public.service_claim_reel_insights(5) loop
    if claim.media_id = '18000000000000001' then
      assert (claim.artist_id, claim.instagram_user_id, claim.integration_key, claim.age_hours)
           = (v, va, 'reel-test-v-instagram', 24);
      v_claim := claim.claim_token;
    else
      assert (claim.media_id, claim.artist_id, claim.instagram_user_id, claim.age_hours)
           = ('18000000000000002', k, ka, 168);
      k_claim := claim.claim_token;
    end if;
  end loop;
  assert v_claim is not null and k_claim is not null;
  assert not exists (select 1 from public.service_claim_reel_insights(5)), 'a live lease is not claimed twice';

  -- An abandoned lease is retried with a new token and the old token stops working.
  -- It is dead as soon as it expires, before anyone claims the slot again.
  first_claim := v_claim;
  good := pg_temp.bundle('18000000000000001', va, day_at);
  update crm_private.reel_insight_readings set claimed_at = now() - interval '5 minutes' where claim_token = v_claim;
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', first_claim, 'v25.0', good), 'expired');
  select c.claim_token into strict v_claim from public.service_claim_reel_insights(5) c;
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', first_claim, 'v25.0', good), 'replaced');

  -- Only the exact bundle of this Reel, by its own account, is accepted.
  entry := good #> '{insights,data,0}';
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0', b.bad), b.reason)
  from (values
    (good || '{"access_token": "x"}', 'own account'),
    (jsonb_set(good, '{media,access_token}', '"x"'), 'own account'),
    (jsonb_set(good, '{insights,paging}', '{"next": "x"}'), 'own account'),
    (jsonb_set(good, '{media,owner,id}', to_jsonb(ka)), 'own account'),
    (pg_temp.bundle('18000000000000002', ka, week_at), 'own account'),
    (good - 'captured_at', 'own account'),
    ('[]'::jsonb, 'own account'),
    (jsonb_set(good, '{insights,data,0,title}', '"x"'), 'not in the contract'),
    (jsonb_set(good, '{insights,data,1}', entry), 'not in the contract'),
    (jsonb_set(good, '{insights,data,0,values,0,value}', '"x"'), 'not a number'),
    (jsonb_set(good, '{insights,data,0,values,0,value}', '-1'), 'out of range'),
    (jsonb_set(good, '{insights,data}', jsonb_build_array(entry)), 'not proven to be a Reel'),
    (jsonb_set(good, '{insights,data,0,values}', '[]'), 'no metric has a value'),
    (pg_temp.bundle('18000000000000001', va, day_at - interval '1 hour'), 'disagree'),
    (pg_temp.bundle('18000000000000001', va, day_at, now() - interval '2 hours'), 'own window'),
    (pg_temp.bundle('18000000000000001', va, day_at, now() + interval '3 hours'), 'own window')
  ) as b(bad, reason);

  -- A live claim is refused once the account is disabled, replaced or its artist is inactive.
  update public.artist_integrations set is_enabled = false where artist_id = v;
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0', good), 'no longer');
  update public.artist_integrations set is_enabled = true, configuration = '{"instagram_user_id": "17841400000000003"}' where artist_id = v;
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0', good), 'no longer');
  update public.artist_integrations set configuration = jsonb_build_object('instagram_user_id', va) where artist_id = v;
  update crm_private.artist_state set is_active = false where artist_id = v;
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0', good), 'no longer');
  update crm_private.artist_state set is_active = true where artist_id = v;

  -- Record once; the same answer repeats safely, a different one never overwrites.
  assert public.service_record_reel_insights(v_claim, 'v25.0', good);
  assert not public.service_record_reel_insights(v_claim, 'v25.0', good);
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0',
    jsonb_set(good, '{insights,data,0,values,0,value}', '901')), 'already recorded');
  update crm_private.reel_insight_readings set claimed_at = now() - interval '5 minutes' where claim_token = v_claim;
  assert not exists (select 1 from public.service_claim_reel_insights(5)), 'a captured slot is never claimed again';
  assert public.service_record_reel_insights(k_claim, 'v25.0', pg_temp.bundle('18000000000000002', ka, week_at, now(), '[{"value": 41.5}]'));

  -- 24h is preliminary, a missed slot stays missed, and artists do not see each other.
  assert (select array_agg((l.media_id, l.age_hours, l.status, l.preliminary, l.audience)::text order by l.media_id, l.age_hours)
          from public.service_list_reel_insights(v) l) = array[
    '(18000000000000001,24,captured,t,non_followers)',
    '(18000000000000001,72,pending,f,)',
    '(18000000000000001,168,pending,f,)',
    '(18000000000000003,24,missed,t,)',
    '(18000000000000003,72,pending,f,)',
    '(18000000000000003,168,pending,f,)'];
  assert (select array_agg((l.age_hours, l.status, l.audience)::text order by l.age_hours)
          from public.service_list_reel_insights(k) l) = array['(24,missed,)', '(72,missed,)', '(168,captured,non_followers)'];
  assert (select l.bundle = good and l.render_sha256 = sha and l.graph_version = 'v25.0'
          from public.service_list_reel_insights(v) l where l.status = 'captured'), 'exact provenance';

  -- Graduation separates readings that include followers, even when noted afterwards.
  perform pg_temp.refused(format('select public.service_record_reel_graduation(%L, %L, now())', v, '18000000000000002'), 'no such Reel');
  perform pg_temp.refused(format('select public.service_record_reel_graduation(%L, %L, now())', v, '18000000000000003'), 'only a trial');
  assert public.service_record_reel_graduation(k, '18000000000000002', week_at + interval '100 hours');
  assert not public.service_record_reel_graduation(k, '18000000000000002', week_at + interval '100 hours');
  perform pg_temp.refused(format('select public.service_record_reel_graduation(%L, %L, now())', k, '18000000000000002'), 'different graduation');
  assert (select l.audience from public.service_list_reel_insights(k) l where l.age_hours = 168) = 'mixed_after_graduation';

  -- A claim cannot be used after its window, and another account cannot take over a post.
  assert public.service_register_reel_post(v, '18000000000000004', day_at, 'regular', repeat('e', 64), sha);
  update public.artist_integrations set configuration = '{"instagram_user_id": "17841400000000003"}' where artist_id = v;
  assert not exists (select 1 from public.service_claim_reel_insights(5)), 'reconnected to a different account';
  assert not exists (select 1 from public.service_list_reel_insights(v)), 'another account does not see earlier Reels';
  update public.artist_integrations set configuration = jsonb_build_object('instagram_user_id', va) where artist_id = v;
  select c.claim_token into strict v_claim from public.service_claim_reel_insights(5) c;
  -- One second before the exact age is too early, even though it is within the claim's clock slack.
  update crm_private.reel_insight_posts set published_at = date_trunc('second', now()) - interval '24 hours' where media_id = '18000000000000004';
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0',
    pg_temp.bundle('18000000000000004', va, date_trunc('second', now()) - interval '24 hours', date_trunc('second', now()) - interval '1 second')), 'own window');
  update crm_private.reel_insight_posts set published_at = day_at - interval '3 hours' where media_id = '18000000000000004';
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0',
    pg_temp.bundle('18000000000000004', va, day_at - interval '3 hours')), 'own window');

  -- Deleting is limited to the artist's own Reel and ends its live claim.
  -- A disabled connection shows nothing, but its own records can still be deleted.
  update public.artist_integrations set is_enabled = false where artist_id = v;
  assert not exists (select 1 from public.service_list_reel_insights(v)), 'disabled connection';
  assert not public.service_delete_reel_post(k, '18000000000000004');
  assert public.service_delete_reel_post(v, '18000000000000004');
  assert not public.service_delete_reel_post(v, '18000000000000004');
  update public.artist_integrations set is_enabled = true where artist_id = v;
  perform pg_temp.refused(format('select public.service_record_reel_insights(%L, %L, %L)', v_claim, 'v25.0', good), 'replaced');

  -- Retention: hidden at once, removed by the next claim, not registered again.
  update crm_private.reel_insight_posts set published_at = now() - interval '91 days' where media_id = '18000000000000001';
  assert not exists (select 1 from public.service_list_reel_insights(v) l where l.media_id = '18000000000000001');
  perform public.service_claim_reel_insights(5);
  assert (select array_agg(p.media_id order by p.media_id) from crm_private.reel_insight_posts p)
    = array['18000000000000002', '18000000000000003'];
  assert not exists (select 1 from crm_private.reel_insight_readings r where r.media_id = '18000000000000001');
  perform pg_temp.refused(format('select public.service_register_reel_post(%L, %L, %L, %L, %L, %L)',
    v, '18000000000000001', now() - interval '91 days', 'trial', repeat('a', 64), sha), 'retention');

  -- These records do not block deleting an artist and go with it.
  assert exists (select 1 from crm_private.reel_insight_readings r where r.media_id = '18000000000000002');
  delete from public.artist_integrations where artist_id = k;
  delete from public.artists where id = k;
  assert not exists (select 1 from crm_private.reel_insight_posts where artist_id = k);
  assert not exists (select 1 from crm_private.reel_insight_readings r where r.media_id = '18000000000000002');
  assert exists (select 1 from crm_private.reel_insight_posts where artist_id = v);
end $$;

select pass('Reel insights exact contract: isolation, receipts, windows, lease, provenance and retention');
select * from finish();
rollback;
