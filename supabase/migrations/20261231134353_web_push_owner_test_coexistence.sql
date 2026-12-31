-- Owner-device Web Push pilot coexists with existing Telegram/email preferences.
-- Only the exact, already hard test-only pilot can register or send; ordinary
-- delivery rules, scope, opt-in, MFA, budgets and grants are unchanged.
-- A synthetic test notification is never enqueued or leased by Telegram.
create or replace function public.service_web_push_register(p_profile uuid,p_artist uuid,p_session uuid,p_aal text,p_endpoint_sha text,p_cipher text,p_key_version uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare d crm_private.web_push_devices%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 if not crm_private.web_push_current(p_profile,p_artist,p_session,p_aal)
 or not exists(select 1 from crm_private.web_push_pilot x where x.profile_id=p_profile and x.artist_id=p_artist and x.enabled and x.test_only is true and x.starts_at<=clock_timestamp() and x.until_at>clock_timestamp() and x.key_version=p_key_version)
 or p_endpoint_sha is null or p_endpoint_sha !~ '^[0-9a-f]{64}$' or p_cipher is null or length(p_cipher) not between 64 and 8192
 then return null;end if;
 -- Do not silently rebind or resurrect any previously registered endpoint.
 if exists(select 1 from crm_private.web_push_devices x where x.profile_id=p_profile and x.revoked_at is null) then return null;end if;
 insert into crm_private.web_push_devices(profile_id,artist_id,session_id,assurance,endpoint_sha,cipher,key_version)
 values(p_profile,p_artist,p_session,p_aal,p_endpoint_sha,p_cipher,p_key_version)
 on conflict(endpoint_sha) do nothing returning * into d;
 if not found then return null;end if;
 return jsonb_build_object('accepted',true,'sessionId',d.session_id,'actorProfileId',d.profile_id,'artistId',d.artist_id,'deviceId',d.id,'deviceVersion',d.version,'endpointSha256',d.endpoint_sha);
end $$;

create or replace function public.service_web_push_context(p_profile uuid,p_session uuid,p_aal text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare p crm_private.web_push_pilot%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 select x.* into p from crm_private.web_push_pilot x where x.profile_id=p_profile;
 if not found or not crm_private.web_push_current(p_profile,p.artist_id,p_session,p_aal) then return null;end if;
 return jsonb_build_object('actorProfileId',p_profile,'artistId',p.artist_id,'keyVersion',p.key_version,
 'eligible',p.enabled and p.test_only is true and p.starts_at<=clock_timestamp() and p.until_at>clock_timestamp()
);
end $$;

create or replace function public.service_web_push_reserve()
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare d crm_private.web_push_devices%rowtype; n public.notifications%rowtype; a crm_private.web_push_attempts%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 -- max 10 global/day; reservations count even after crashes/unknown/revocation.
 if (select count(*) from crm_private.web_push_attempts x where x.reserved_at>=date_trunc('day',clock_timestamp(),'UTC'))>=10 then return null;end if;
 select dev.* into d from crm_private.web_push_devices dev
 join crm_private.web_push_pilot p on p.profile_id=dev.profile_id and p.artist_id=dev.artist_id and p.key_version=dev.key_version
 where dev.revoked_at is null and p.enabled and p.starts_at<=clock_timestamp() and p.until_at>clock_timestamp()+interval '20 seconds'
 and crm_private.web_push_current(dev.profile_id,dev.artist_id,dev.session_id,dev.assurance)
 and (select count(*) from crm_private.web_push_attempts x where x.profile_id=dev.profile_id and x.reserved_at>=date_trunc('day',clock_timestamp(),'UTC'))<p.max_day
 and exists(select 1 from public.notifications z where z.recipient_profile_id=dev.profile_id and z.artist_id=dev.artist_id and (p.test_only is true and z.id=p.test_notification_id and z.notification_type='system.web_push_test') and z.status in ('pending','delivered') and z.read_at is null and z.created_at>=dev.enabled_at and z.scheduled_at<=clock_timestamp() and z.scheduled_at>clock_timestamp()-interval '15 minutes' and crm_private.profile_can_receive_notification(dev.profile_id,dev.artist_id,z.workspace_id)
 and not exists(select 1 from crm_private.web_push_attempts x where x.notification_id=z.id and x.device_id=dev.id and x.device_version=dev.version))
 order by dev.enabled_at,dev.id limit 1;
 if not found then return null;end if;
 select z.* into n from public.notifications z where z.recipient_profile_id=d.profile_id and z.artist_id=d.artist_id and exists(select 1 from crm_private.web_push_pilot t where t.profile_id=d.profile_id and (t.test_only is true and z.id=t.test_notification_id and z.notification_type='system.web_push_test')) and z.status in ('pending','delivered') and z.read_at is null and z.created_at>=d.enabled_at and z.scheduled_at<=clock_timestamp() and z.scheduled_at>clock_timestamp()-interval '15 minutes' and crm_private.profile_can_receive_notification(d.profile_id,d.artist_id,z.workspace_id)
 and not exists(select 1 from crm_private.web_push_attempts x where x.notification_id=z.id and x.device_id=d.id and x.device_version=d.version)
 order by z.scheduled_at,z.id limit 1;
 if not found then return null;end if;
 insert into crm_private.web_push_attempts(notification_id,device_id,device_version,profile_id,artist_id,expiry)
 values(n.id,d.id,d.version,d.profile_id,d.artist_id,clock_timestamp()+interval '20 seconds')
 on conflict do nothing returning * into a;
 if not found then return null;end if;
 return jsonb_build_object('leaseId',a.id,'deviceId',d.id,'deviceVersion',d.version,'actorProfileId',d.profile_id,'recipientProfileId',d.profile_id,'artistId',d.artist_id,'notificationId',n.id,'cipher',d.cipher,'endpointSha256',d.endpoint_sha,'keyVersion',d.key_version);
end $$;

create or replace function public.service_web_push_spend(p_lease uuid,p_device uuid,p_version uuid,p_profile uuid,p_artist uuid,p_notification uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare a crm_private.web_push_attempts%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 update crm_private.web_push_attempts x set state='spent'
 where x.id=p_lease and x.device_id=p_device and x.device_version=p_version and x.profile_id=p_profile and x.artist_id=p_artist and x.notification_id=p_notification and x.state='reserved' and x.expiry>clock_timestamp()
 and exists(select 1 from crm_private.web_push_devices d join crm_private.web_push_pilot p on p.profile_id=d.profile_id and p.artist_id=d.artist_id and p.key_version=d.key_version
 join public.notifications n on n.id=x.notification_id and n.recipient_profile_id=d.profile_id and n.artist_id=d.artist_id
 where d.id=x.device_id and d.version=x.device_version and d.profile_id=x.profile_id and d.artist_id=x.artist_id and d.revoked_at is null and p.enabled and p.starts_at<=clock_timestamp() and p.until_at>clock_timestamp()+interval '12 seconds'
 and crm_private.web_push_current(d.profile_id,d.artist_id,d.session_id,d.assurance) and crm_private.profile_can_receive_notification(d.profile_id,d.artist_id,n.workspace_id)
 and n.status in ('pending','delivered') and n.read_at is null and (p.test_only is true and n.id=p.test_notification_id and n.notification_type='system.web_push_test')
 and n.created_at>=d.enabled_at and n.scheduled_at<=clock_timestamp() and n.scheduled_at>clock_timestamp()-interval '15 minutes'
)
 returning * into a;
 if not found then return null;end if;
 return jsonb_build_object('authorized',true,'leaseId',a.id,'deviceId',a.device_id,'deviceVersion',a.device_version,'actorProfileId',a.profile_id,'recipientProfileId',a.profile_id,'artistId',a.artist_id,'notificationId',a.notification_id);
end $$;

create or replace function public.service_claim_telegram_notifications(
  p_worker_id text,
  p_limit integer default 20,
  p_lease_seconds integer default 120
)
returns table (
  delivery_id uuid,
  notification_id uuid,
  profile_id uuid,
  chat_id text,
  title text,
  body text,
  priority public.notification_priority,
  artist_id uuid,
  workspace_id uuid,
  entity_type text,
  entity_id uuid,
  language text
)
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
#variable_conflict use_column
begin
  if not crm_private.is_service_backend() then
    raise exception 'Telegram notification leasing is backend-only' using errcode = '42501';
  end if;
  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$' then
    raise exception 'Telegram worker id is invalid' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Telegram claim limit must be between 1 and 100' using errcode = '22023';
  end if;
  if p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 600 then
    raise exception 'Telegram lease must be between 30 and 600 seconds' using errcode = '22023';
  end if;

  insert into crm_private.telegram_notification_deliveries (
    notification_id, profile_id, destination_id, next_attempt_at
  )
  select n.id, n.recipient_profile_id, d.id, now()
  from public.notifications n
  join crm_private.telegram_destinations d
    on d.destination_kind = 'profile'
   and d.profile_id = n.recipient_profile_id
   and d.is_active
  join public.notification_preferences pref
    on pref.profile_id = d.profile_id
   and pref.channel = 'telegram'
   and pref.is_enabled
  where n.scheduled_at <= now()
    and n.created_at >= d.connected_at
    -- A dismissed row is history; it is never pushed.
    and n.status <> 'dismissed'
    and n.notification_type <> 'system.web_push_test'
    and crm_private.profile_can_receive_notification(
          n.recipient_profile_id, n.artist_id, n.workspace_id)
    and crm_private.client_ai_notification_is_current(n)
    and not exists (
      select 1
      from crm_private.telegram_notification_deliveries x
      where x.notification_id = n.id
    )
  on conflict (notification_id) do nothing;

  return query
  with candidates as (
    select x.id
    from crm_private.telegram_notification_deliveries x
    join public.notifications n on n.id = x.notification_id
    join crm_private.telegram_destinations d on d.id = x.destination_id
    join public.notification_preferences pref
      on pref.profile_id = x.profile_id
     and pref.channel = 'telegram'
     and pref.is_enabled
    where d.is_active
      and d.destination_kind = 'profile'
      and d.profile_id = x.profile_id
      and n.notification_type <> 'system.web_push_test'
      and crm_private.profile_can_receive_notification(x.profile_id, n.artist_id, n.workspace_id)
      and crm_private.client_ai_notification_is_current(n)
      and (
        (x.status in ('pending', 'failed') and x.next_attempt_at <= now())
        or (x.status = 'leased' and x.lease_expires_at <= now())
      )
    order by x.next_attempt_at, x.id
    for update of x skip locked
    limit p_limit
  ),
  leased as (
    update crm_private.telegram_notification_deliveries x
    set status = 'leased',
        leased_by = p_worker_id,
        leased_at = now(),
        lease_expires_at = now() + make_interval(secs => p_lease_seconds),
        updated_at = now()
    where x.id in (select id from candidates)
    returning x.*
  )
  select
    l.id,
    n.id,
    l.profile_id,
    d.chat_id,
    n.title,
    n.body,
    n.priority,
    n.artist_id,
    n.workspace_id,
    n.entity_type,
    n.entity_id,
    crm_private.profile_language(l.profile_id)
  from leased l
  join public.notifications n on n.id = l.notification_id
  join crm_private.telegram_destinations d on d.id = l.destination_id
  order by l.leased_at, l.id;
end;
$$;
