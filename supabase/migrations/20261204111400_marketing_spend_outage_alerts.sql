-- M06: one notification per account, authorized recipient and stale episode.
-- Caller is the protected internal receiver, after an observed refresh failure.
create function public.service_notify_marketing_spend_outage(p_account_id text)
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_account text;
  v_artist uuid;
  v_zone text;
  v_verified timestamptz;
  v_episode timestamptz;
  v_created integer;
begin
  if crm_private.is_service_backend() is distinct from true then
    raise exception 'backend_only' using errcode = '42501';
  end if;
  if p_account_id is null or p_account_id not in ('act_2128002004809955','act_899170029105750') then
    raise exception 'invalid_spend_alert_account' using errcode = '22023';
  end if;
  v_account := substr(p_account_id,5);
  -- Same lock as snapshot storage: a recovered feed must not be alerted from
  -- an obsolete pre-transaction observation.
  perform pg_advisory_xact_lock(hashtextextended('marketing_spend:'||v_account,0));
  select artist_id,timezone_name,verified_at into v_artist,v_zone,v_verified
    from crm_private.meta_ad_account_identity where ad_account_id=v_account for share;
  if not found then return 0; end if;
  select greatest(v_verified,max(d.extracted_at)) into v_episode
    from crm_private.marketing_spend_days d
    where d.artist_id=v_artist and d.ad_account_id=v_account
      and d.currency='GBP' and d.timezone_name=v_zone
      and d.extracted_at<=statement_timestamp()+interval '1 minute';
  if v_episode is null or v_episode>=statement_timestamp()-interval '3 hours' then return 0; end if;
  with targeted as (
    select distinct r.profile_id,crm_private.profile_language(r.profile_id) as language,
      'marketing_spend:'||encode(sha256(convert_to(concat_ws(':',v_artist::text,v_account,
        extract(epoch from v_verified)::text,extract(epoch from v_episode)::text,r.profile_id::text),'UTF8')),'hex') as dedupe_key
    from crm_private.automation_notification_recipients(v_artist) r
  ), due as (
    select t.* from targeted t
    where not exists(select 1 from public.notifications n where n.dedupe_key=t.dedupe_key)
    order by t.profile_id limit 25
  ), inserted as (
    insert into public.notifications(recipient_profile_id,artist_id,notification_type,title,body,
      priority,status,dedupe_key,scheduled_at,delivered_at)
    select d.profile_id,v_artist,'system.integration_delivery_failed',
      case when d.language='ru' then 'Расходы Meta не обновляются' else 'Meta spend refresh delayed' end,
      case when d.language='ru' then 'Данные не обновлялись более трёх часов. Проверь раздел «Маркетинг → Реклама».'
        else 'Spend data has not refreshed for more than three hours. Check Marketing → Ads.' end,
      'high','delivered',d.dedupe_key,now(),now()
    from due d on conflict(dedupe_key) do nothing returning 1
  ) select count(*)::integer into v_created from inserted;
  return v_created;
end;
$$;
revoke all on function public.service_notify_marketing_spend_outage(text) from public,anon,authenticated;
grant execute on function public.service_notify_marketing_spend_outage(text) to service_role;
