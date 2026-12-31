-- DRAFT ONLY. Coordinate the canonical migration number/manifest after the
-- transfer-proof lane. No seed data, grants to API roles, or live admission.
--
-- The private pilot row remains the operator-verified authority. Ordinary
-- mode is allowed only for an exact already enrolled device/version and a new,
-- explicit owner admission time. The existing 7-day window, hard daily
-- budgets, session/MFA, revocation and provider-neutral payload remain.
-- Switching modes does not enroll/rebind a device or alter Telegram/email.
alter table crm_private.web_push_pilot
  add column regular_device_id uuid,
  add column regular_device_version uuid,
  add column regular_since timestamptz,
  drop constraint web_push_pilot_test_only_check,
  add constraint web_push_pilot_mode_shape check (
    (test_only is true and regular_device_id is null and regular_device_version is null and regular_since is null)
    or (test_only is false and test_notification_id is null and regular_device_id is not null
        and regular_device_version is not null and regular_since is not null
        and regular_since>=starts_at and regular_since<until_at)
  );
-- One ordinary owner pilot at a time in this first release; synthetic tests
-- remain separately scoped. Another profile cannot also be ordinary-enabled.
create unique index web_push_pilot_one_regular_owner
  on crm_private.web_push_pilot ((true)) where test_only is false and enabled is true;

-- One predicate is reused by both reservation passes and the final spend.
-- Existing real in-app notifications remain authoritative; explicitly disabled
-- in-app preference and stale source recommendations are not converted into
-- ordinary pushes. No pre-admission backlog or synthetic test in regular mode.
create function crm_private.web_push_event_admitted(
  p crm_private.web_push_pilot, d crm_private.web_push_devices, n public.notifications
) returns boolean language sql stable set search_path=pg_catalog,public,crm_private as $$
  select p.profile_id=d.profile_id and p.artist_id=d.artist_id and p.key_version=d.key_version
    and n.recipient_profile_id=d.profile_id and n.artist_id=d.artist_id
    and (
      (p.test_only is true and n.id=p.test_notification_id and n.notification_type='system.web_push_test')
      or (
        p.test_only is false and p.regular_device_id=d.id and p.regular_device_version=d.version
        and d.enabled_at<=p.regular_since and n.created_at>=p.regular_since and n.scheduled_at>=p.regular_since
        and n.notification_type<>'system.web_push_test'
        and coalesce(crm_private.client_ai_notification_is_current(n),false)
        and not exists(select 1 from public.notification_preferences f
          where f.profile_id=d.profile_id and f.channel='in_app' and not f.is_enabled)
      )
    )
$$;
revoke all on function crm_private.web_push_event_admitted(crm_private.web_push_pilot,crm_private.web_push_devices,public.notifications)
  from public,anon,authenticated,service_role;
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
 and exists(select 1 from public.notifications z where z.recipient_profile_id=dev.profile_id and z.artist_id=dev.artist_id and crm_private.web_push_event_admitted(p,dev,z) and z.status in ('pending','delivered') and z.read_at is null and z.created_at>=dev.enabled_at and z.scheduled_at<=clock_timestamp() and z.scheduled_at>clock_timestamp()-interval '15 minutes' and crm_private.profile_can_receive_notification(dev.profile_id,dev.artist_id,z.workspace_id)
 and not exists(select 1 from crm_private.web_push_attempts x where x.notification_id=z.id and x.device_id=dev.id and x.device_version=dev.version))
 order by dev.enabled_at,dev.id limit 1;
 if not found then return null;end if;
 select z.* into n from public.notifications z where z.recipient_profile_id=d.profile_id and z.artist_id=d.artist_id and exists(select 1 from crm_private.web_push_pilot t where t.profile_id=d.profile_id and crm_private.web_push_event_admitted(t,d,z)) and z.status in ('pending','delivered') and z.read_at is null and z.created_at>=d.enabled_at and z.scheduled_at<=clock_timestamp() and z.scheduled_at>clock_timestamp()-interval '15 minutes' and crm_private.profile_can_receive_notification(d.profile_id,d.artist_id,z.workspace_id)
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
 and n.status in ('pending','delivered') and n.read_at is null and crm_private.web_push_event_admitted(p,d,n)
 and n.created_at>=d.enabled_at and n.scheduled_at<=clock_timestamp() and n.scheduled_at>clock_timestamp()-interval '15 minutes'
)
 returning * into a;
 if not found then return null;end if;
 return jsonb_build_object('authorized',true,'leaseId',a.id,'deviceId',a.device_id,'deviceVersion',a.device_version,'actorProfileId',a.profile_id,'recipientProfileId',a.profile_id,'artistId',a.artist_id,'notificationId',a.notification_id);
end $$;

create or replace function public.service_web_push_purge()
returns integer language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare n integer;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 update crm_private.web_push_devices d set revoked_at=clock_timestamp(),cipher=null where d.revoked_at is null and
 (not crm_private.web_push_current(d.profile_id,d.artist_id,d.session_id,d.assurance)
 or not exists(select 1 from crm_private.web_push_pilot p where p.profile_id=d.profile_id and p.artist_id=d.artist_id and p.key_version=d.key_version and p.enabled and p.starts_at<=clock_timestamp() and p.until_at>clock_timestamp()
 and (p.test_only is true or (p.regular_device_id=d.id and p.regular_device_version=d.version))));
 get diagnostics n=row_count;
 return n;
end $$;
