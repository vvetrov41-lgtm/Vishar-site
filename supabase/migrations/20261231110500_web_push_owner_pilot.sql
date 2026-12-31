-- Additive Web Push pilot migration; disabled, no seeded device or authority.
-- The existing service role must be verified and the Worker route must derive
-- p_profile/p_session from verified CRM JWT, not caller JSON.
create table crm_private.web_push_pilot (
 profile_id uuid primary key, artist_id uuid not null, enabled boolean not null default false,
 starts_at timestamptz not null default clock_timestamp(), until_at timestamptz not null, key_version uuid not null,
 test_only boolean not null default true, test_notification_id uuid,
 check(test_only is true),
 check(until_at>starts_at and until_at<=starts_at+interval '7 days'),
 max_day integer not null check(max_day between 1 and 5)
);
create table crm_private.web_push_devices (
 id uuid primary key default gen_random_uuid(),
 profile_id uuid not null, artist_id uuid not null, session_id uuid not null, assurance text not null check(assurance in ('aal1','aal2')),
 version uuid not null default gen_random_uuid(), endpoint_sha text not null unique check(endpoint_sha ~ '^[0-9a-f]{64}$'),
 cipher text check(length(cipher)<=8192), key_version uuid not null,
 enabled_at timestamptz not null default clock_timestamp(), revoked_at timestamptz,
 check ((revoked_at is null) = (cipher is not null))
);
create table crm_private.web_push_attempts (
 id uuid primary key default gen_random_uuid(), notification_id uuid not null,
 device_id uuid not null, device_version uuid not null, profile_id uuid not null, artist_id uuid not null,
 reserved_at timestamptz not null default clock_timestamp(), expiry timestamptz not null,
 state text not null default 'reserved' check(state in ('reserved','spent','accepted_not_delivered','endpoint_gone','rate_limited_no_retry','unknown_or_refused_no_retry')),
 unique(notification_id,device_id,device_version)
);
-- No cascade or foreign-key deletion can refund spent budget or resurrect a delivery.
alter table crm_private.web_push_pilot enable row level security;
alter table crm_private.web_push_devices enable row level security;
alter table crm_private.web_push_attempts enable row level security;
revoke all on crm_private.web_push_pilot, crm_private.web_push_devices, crm_private.web_push_attempts from public, anon, authenticated, service_role;

create function crm_private.web_push_current(p_profile uuid,p_artist uuid,p_session uuid,p_aal text)
returns boolean language sql stable security definer set search_path=pg_catalog,public,crm_private
as $$
 select exists(select 1 from auth.sessions s where s.id=p_session and s.user_id=p_profile
   and s.oauth_client_id is null and (s.not_after is null or s.not_after > statement_timestamp())
   and exists(select 1 from auth.refresh_tokens rt where rt.session_id=s.id and rt.revoked=false))
 and (p_aal='aal2' or (p_aal='aal1' and not exists(select 1 from auth.mfa_factors f where f.user_id=p_profile and f.status='verified')))
 and exists(select 1 from public.artists a where a.id=p_artist and a.is_active)
 and crm_private.profile_can_receive_notification(p_profile,p_artist,null)
$$;
revoke all on function crm_private.web_push_current(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;

create function public.service_web_push_register(p_profile uuid,p_artist uuid,p_session uuid,p_aal text,p_endpoint_sha text,p_cipher text,p_key_version uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare d crm_private.web_push_devices%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 if not crm_private.web_push_current(p_profile,p_artist,p_session,p_aal)
 or not exists(select 1 from crm_private.web_push_pilot x where x.profile_id=p_profile and x.artist_id=p_artist and x.enabled and x.test_only is true and x.starts_at<=clock_timestamp() and x.until_at>clock_timestamp() and x.key_version=p_key_version)
 or p_endpoint_sha is null or p_endpoint_sha !~ '^[0-9a-f]{64}$' or p_cipher is null or length(p_cipher) not between 64 and 8192
 or exists(select 1 from public.notification_preferences p where p.profile_id=p_profile and p.channel in ('telegram','email') and p.is_enabled)
 then return null;end if;
 -- Do not silently rebind or resurrect any previously registered endpoint.
 if exists(select 1 from crm_private.web_push_devices x where x.profile_id=p_profile and x.revoked_at is null) then return null;end if;
 insert into crm_private.web_push_devices(profile_id,artist_id,session_id,assurance,endpoint_sha,cipher,key_version)
 values(p_profile,p_artist,p_session,p_aal,p_endpoint_sha,p_cipher,p_key_version)
 on conflict(endpoint_sha) do nothing returning * into d;
 if not found then return null;end if;
 return jsonb_build_object('accepted',true,'sessionId',d.session_id,'actorProfileId',d.profile_id,'artistId',d.artist_id,'deviceId',d.id,'deviceVersion',d.version,'endpointSha256',d.endpoint_sha);
end $$;

create function public.service_web_push_revoke(p_profile uuid,p_artist uuid,p_session uuid,p_aal text,p_device uuid,p_version uuid,p_endpoint_sha text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare d crm_private.web_push_devices%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 if not crm_private.web_push_current(p_profile,p_artist,p_session,p_aal) then return null;end if;
 update crm_private.web_push_devices x set revoked_at=coalesce(x.revoked_at,clock_timestamp()),cipher=null
 where x.id=p_device and x.version=p_version and x.profile_id=p_profile and x.artist_id=p_artist and x.endpoint_sha=p_endpoint_sha
 returning * into d;
 if not found then return null;end if;
 return jsonb_build_object('revoked',true,'actorProfileId',d.profile_id,'artistId',d.artist_id,'deviceId',d.id,'deviceVersion',d.version,'endpointSha256',d.endpoint_sha);
end $$;

create function public.service_web_push_reserve()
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
 and not exists(select 1 from public.notification_preferences pref where pref.profile_id=dev.profile_id and pref.channel in ('telegram','email') and pref.is_enabled)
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

create function public.service_web_push_spend(p_lease uuid,p_device uuid,p_version uuid,p_profile uuid,p_artist uuid,p_notification uuid)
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
 and not exists(select 1 from public.notification_preferences pref where pref.profile_id=d.profile_id and pref.channel in ('telegram','email') and pref.is_enabled))
 returning * into a;
 if not found then return null;end if;
 return jsonb_build_object('authorized',true,'leaseId',a.id,'deviceId',a.device_id,'deviceVersion',a.device_version,'actorProfileId',a.profile_id,'recipientProfileId',a.profile_id,'artistId',a.artist_id,'notificationId',a.notification_id);
end $$;

create function public.service_web_push_terminal(p_lease uuid,p_device uuid,p_version uuid,p_profile uuid,p_artist uuid,p_notification uuid,p_state text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare a crm_private.web_push_attempts%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 if p_state is null or p_state not in ('accepted_not_delivered','endpoint_gone','rate_limited_no_retry','unknown_or_refused_no_retry') then return null;end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 update crm_private.web_push_attempts x set state=p_state
 where x.id=p_lease and x.device_id=p_device and x.device_version=p_version and x.profile_id=p_profile and x.artist_id=p_artist and x.notification_id=p_notification and x.state='spent'
 returning * into a;
 if not found then return null;end if;
 if p_state='endpoint_gone' then
 update crm_private.web_push_devices d set revoked_at=coalesce(d.revoked_at,clock_timestamp()),cipher=null
 where d.id=a.device_id and d.version=a.device_version and d.profile_id=a.profile_id and d.artist_id=a.artist_id;
 end if;
 return jsonb_build_object('recorded',true,'state',a.state,'leaseId',a.id,'deviceId',a.device_id,'deviceVersion',a.device_version,'actorProfileId',a.profile_id,'recipientProfileId',a.profile_id,'artistId',a.artist_id,'notificationId',a.notification_id);
end $$;
revoke all on function public.service_web_push_register(uuid,uuid,uuid,text,text,text,uuid),public.service_web_push_revoke(uuid,uuid,uuid,text,uuid,uuid,text),public.service_web_push_reserve(),public.service_web_push_spend(uuid,uuid,uuid,uuid,uuid,uuid),public.service_web_push_terminal(uuid,uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.service_web_push_register(uuid,uuid,uuid,text,text,text,uuid),public.service_web_push_revoke(uuid,uuid,uuid,text,uuid,uuid,text),public.service_web_push_reserve(),public.service_web_push_spend(uuid,uuid,uuid,uuid,uuid,uuid),public.service_web_push_terminal(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;
-- Before reservation: protected exact migration/manifest and real pgTAP, auth.sessions
-- membership/session semantics, cross-tenant and concurrent claims, immutable
-- budget custody/retention, locked owner pilot setup, service RPC allowlist review.

create function public.service_web_push_device_status(p_profile uuid,p_artist uuid,p_session uuid,p_aal text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare d crm_private.web_push_devices%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 if not crm_private.web_push_current(p_profile,p_artist,p_session,p_aal) then return null;end if;
 -- No endpoint or encryption material. Initial pilot admits one active device.
 select x.* into d from crm_private.web_push_devices x where x.profile_id=p_profile and x.artist_id=p_artist and x.revoked_at is null;
 if not found then return jsonb_build_object('active',false);end if;
 return jsonb_build_object('active',true,'currentSession',d.session_id=p_session,'actorProfileId',d.profile_id,'artistId',d.artist_id,'deviceId',d.id,'deviceVersion',d.version,'endpointSha256',d.endpoint_sha);
end $$;
revoke all on function public.service_web_push_device_status(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.service_web_push_device_status(uuid,uuid,uuid,text) to service_role;

-- Derive the artist from the exact private pilot row, never a request header/body.
create function public.service_web_push_context(p_profile uuid,p_session uuid,p_aal text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare p crm_private.web_push_pilot%rowtype;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 select x.* into p from crm_private.web_push_pilot x where x.profile_id=p_profile;
 if not found or not crm_private.web_push_current(p_profile,p.artist_id,p_session,p_aal) then return null;end if;
 return jsonb_build_object('actorProfileId',p_profile,'artistId',p.artist_id,'keyVersion',p.key_version,
 'eligible',p.enabled and p.test_only is true and p.starts_at<=clock_timestamp() and p.until_at>clock_timestamp()
 and not exists(select 1 from public.notification_preferences a where a.profile_id=p_profile and a.channel in ('telegram','email') and a.is_enabled));
end $$;
revoke all on function public.service_web_push_context(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.service_web_push_context(uuid,uuid,text) to service_role;
-- Existing scheduled lane can erase expired/revoked session ciphertext, never
-- remove endpoint tombstone or attempt ledger. No send/retry.
create function public.service_web_push_purge()
returns integer language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare n integer;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 update crm_private.web_push_devices d set revoked_at=clock_timestamp(),cipher=null where d.revoked_at is null and
 (not crm_private.web_push_current(d.profile_id,d.artist_id,d.session_id,d.assurance)
 or not exists(select 1 from crm_private.web_push_pilot p where p.profile_id=d.profile_id and p.artist_id=d.artist_id and p.key_version=d.key_version and p.enabled and p.starts_at<=clock_timestamp() and p.until_at>clock_timestamp()));
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function public.service_web_push_purge() from public,anon,authenticated,service_role;
grant execute on function public.service_web_push_purge() to service_role;
