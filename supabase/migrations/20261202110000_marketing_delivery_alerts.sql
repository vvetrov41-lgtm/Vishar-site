begin;

create function public.service_sweep_marketing_delivery_alerts(p_limit integer default 25)
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_created integer;
begin
  if crm_private.is_service_backend() is distinct from true then
    raise exception 'backend_only' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception 'invalid_alert_limit' using errcode = '22023';
  end if;

  with signals as (
    select j.id, j.artist_id, j.due_at,
      case
        when m.active and j.asset_version = m.asset_version and (
          j.step = 0 or (m.nurture_enabled and e.marketing_enabled and c.marketing_suppressed_at is null
            and e.converted_at is null and exists (
              select 1 from crm_private.lead_magnet_delivery_jobs first
              where first.enrolment_id = j.enrolment_id and first.asset_version = j.asset_version
                and first.step = 0 and first.status = 'sent'
            ))
        ) then case
          when j.status = 'dead_letter' then 'send_failed'
          when j.status in ('pending', 'failed') and j.due_at < now() - interval '30 minutes' then 'send_delayed'
          when j.status = 'leased' and j.lease_expires_at < now() - interval '30 minutes' then 'send_delayed'
        end
      end as reason
    from crm_private.lead_magnet_delivery_jobs j
    join crm_private.lead_magnet_enrolments e on e.id = j.enrolment_id and e.artist_id = j.artist_id
    join crm_private.lead_magnets m on m.id = e.magnet_id and m.artist_id = j.artist_id
    join crm_private.lead_magnet_contacts c on c.id = e.contact_id and c.artist_id = j.artist_id
    where j.status in ('pending', 'failed', 'leased', 'dead_letter')
      and not crm_private.is_lead_magnet_test_contact(c.email)
  ), targeted as (
    select s.*, r.profile_id, crm_private.profile_language(r.profile_id) as language,
      'marketing_delivery:' || s.reason || ':' || s.id::text || ':' || r.profile_id::text as dedupe_key
    from signals s
    cross join lateral crm_private.automation_notification_recipients(s.artist_id) r
    where s.reason is not null
  ), due as (
    select t.* from targeted t
    where not exists (select 1 from public.notifications n where n.dedupe_key = t.dedupe_key)
    order by (t.reason = 'send_failed') desc, t.due_at, t.id, t.profile_id
    limit p_limit
  ), inserted as (
    insert into public.notifications (
      recipient_profile_id, artist_id, notification_type, title, body,
      priority, status, dedupe_key, scheduled_at, delivered_at
    )
    select d.profile_id, d.artist_id, 'system.integration_delivery_failed',
      case d.reason
        when 'send_failed' then case when d.language = 'ru' then 'Сбой письма из цепочки гайда' else 'Guide sequence email failed' end
        else case when d.language = 'ru' then 'Задержка письма из цепочки гайда' else 'Guide sequence email delayed' end
      end,
      case when d.language = 'ru' then 'Проверь статус в разделе «Маркетинг → Рассылки».'
        else 'Check the email status under Marketing → Email sequences.' end,
      'high', 'delivered', d.dedupe_key, now(), now()
    from due d on conflict (dedupe_key) do nothing returning 1
  )
  select count(*)::integer into v_created from inserted;
  return v_created;
end;
$$;

revoke all on function public.service_sweep_marketing_delivery_alerts(integer) from public, anon, authenticated;
grant execute on function public.service_sweep_marketing_delivery_alerts(integer) to service_role;

commit;
