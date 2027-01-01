-- Bounded Web Push content; requires preceding ordered 501 release.
-- Same spend predicate and signature; project bounded metadata from the same statement snapshot.
create or replace function public.service_web_push_spend(p_lease uuid,p_device uuid,p_version uuid,p_profile uuid,p_artist uuid,p_notification uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare a record;
begin
 if not crm_private.is_service_backend() then raise exception 'forbidden' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('web-push-pilot',0));
 with spent as (
 update crm_private.web_push_attempts x set state='spent'
 where x.id=p_lease and x.device_id=p_device and x.device_version=p_version and x.profile_id=p_profile and x.artist_id=p_artist and x.notification_id=p_notification and x.state='reserved' and x.expiry>clock_timestamp()
 and exists(select 1 from crm_private.web_push_devices d join crm_private.web_push_pilot p on p.profile_id=d.profile_id and p.artist_id=d.artist_id and p.key_version=d.key_version
 join public.notifications n on n.id=x.notification_id and n.recipient_profile_id=d.profile_id and n.artist_id=d.artist_id
 where d.id=x.device_id and d.version=x.device_version and d.profile_id=x.profile_id and d.artist_id=x.artist_id and d.revoked_at is null and p.enabled and p.starts_at<=clock_timestamp() and p.until_at>clock_timestamp()+interval '12 seconds'
 and crm_private.web_push_current(d.profile_id,d.artist_id,d.session_id,d.assurance) and crm_private.profile_can_receive_notification(d.profile_id,d.artist_id,n.workspace_id)
 and n.status in ('pending','delivered') and n.read_at is null and crm_private.web_push_event_admitted(p,d,n)
 and n.created_at>=d.enabled_at and n.scheduled_at<=clock_timestamp() and n.scheduled_at>clock_timestamp()-interval '15 minutes'
)
 returning x.*
 )
 select x.*, jsonb_build_object('v',2,'kind',m.kind,'route',m.route,
   'lang',case when p.ui_language='ru' then 'ru' else 'en' end)
   || case when m.route in ('enquiry','client','conversation','session') then jsonb_build_object('entity',n.entity_id) else '{}'::jsonb end as payload
 into a
 from spent x join public.notifications n on n.id=x.notification_id and n.recipient_profile_id=x.profile_id and n.artist_id=x.artist_id
 join public.profiles p on p.id=x.profile_id
 cross join lateral (
   select case
     when n.notification_type='enquiry.created' and n.entity_type='enquiry' then 'new_enquiry'
     when n.notification_type='client.reply_overdue' and n.entity_type in ('enquiry','conversation') then 'reply_needed'
     when n.notification_type='client_ai.next_action' and n.entity_type='client' then 'action_needed'
     when n.notification_type='appointment.attendance_confirmed' and n.entity_type='session' then 'attendance_confirmed'
     when n.notification_type='appointment.reschedule_requested' and n.entity_type='session' then 'reschedule_requested'
     when n.notification_type='appointment.cancelled_by_client' and n.entity_type='session' then 'appointment_cancelled'
     when n.notification_type='follow_up.due' and n.entity_type='follow_up' then 'follow_up'
     when n.notification_type='system.integration_delivery_failed' then 'integration_attention'
     when n.notification_type in ('system.ai_processing_failed','automation.lifecycle_execution_failed','automation.lifecycle_delivery_failed') then 'action_needed'
     when n.notification_type='system.web_push_test' then 'test'
     else 'update' end as kind,
   case
     when n.entity_id is not null and n.notification_type='enquiry.created' and n.entity_type='enquiry' then 'enquiry'
     when n.entity_id is not null and n.notification_type='client.reply_overdue' and n.entity_type in ('enquiry','conversation') then n.entity_type
     when n.entity_id is not null and n.notification_type='client_ai.next_action' and n.entity_type='client' then 'client'
     when n.entity_id is not null and n.notification_type in ('appointment.attendance_confirmed','appointment.reschedule_requested','appointment.cancelled_by_client') and n.entity_type='session' then 'session'
     else 'notifications' end as route
 ) m;
 if not found then return null;end if;
 return jsonb_build_object('authorized',true,'leaseId',a.id,'deviceId',a.device_id,'deviceVersion',a.device_version,'actorProfileId',a.profile_id,'recipientProfileId',a.profile_id,'artistId',a.artist_id,'notificationId',a.notification_id,'payload',a.payload);
end $$;

revoke all on function public.service_web_push_spend(uuid,uuid,uuid,uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.service_web_push_spend(uuid,uuid,uuid,uuid,uuid,uuid) to service_role;
