-- Read-only evidence candidate. No live functions or data changed.
-- Input columns: label (text), conversation_id (uuid), event_id (uuid).
-- Verified on three historical false-alert conversation sequences, no client data in this file.
with input as (select 'candidate'::text as label,p_conversation_id as conversation_id,p_event_id as event_id)

, event as (
 select p.label,c.id conversation_id,c.artist_id,c.client_id,c.integration_key,c.enquiry_id,
   m.id event_id,coalesce(m.provider_timestamp,m.created_at) event_at,
   btrim(regexp_replace(lower(m.body),'[[:space:],.!👍🏻🏼🏽🏾🏿]+',' ','g')) body
 from input p
 join public.communication_conversations c on c.id=p.conversation_id and c.channel='whatsapp'
   and c.state='open' and c.client_id is not null and c.not_crm_at is null
 join public.communication_messages m on m.id=p.event_id and m.conversation_id=c.id and m.artist_id=c.artist_id
   and m.direction='inbound' and m.origin='contact' and m.message_type='text'
   and coalesce(m.attachments,'[]'::jsonb)='[]'::jsonb and m.body is not null and m.body !~ '[?¿؟]'
 join public.artist_integrations i on i.artist_id=c.artist_id and i.integration_key=c.integration_key
   and i.integration_type='whatsapp' and i.is_enabled
 where crm_private.client_ai_scope(c.artist_id,c.client_id) is not null
   and not exists (select 1 from public.communication_messages x where x.conversation_id=c.id and x.artist_id=c.artist_id
     and x.direction='inbound' and crm_private.communication_event_is_actionable(x.message_type)
     and x.id<>m.id and coalesce(x.provider_timestamp,x.created_at)>=coalesce(m.provider_timestamp,m.created_at))
   and not exists(select 1 from crm_private.client_reply_marks k where k.artist_id=c.artist_id and k.client_id=c.client_id
     and k.message_at=coalesce(m.provider_timestamp,m.created_at) and k.source='operator' and k.reply_state='reply_required')
), latest_outbound as (
 select e.*,a.id automation_id,a.sent_at automation_at
 from event e
 join lateral (
  select x.* from public.communication_messages x where x.conversation_id=e.conversation_id and x.artist_id=e.artist_id
   and x.direction='outbound' and x.status in ('sent','delivered','read')
   and crm_private.communication_event_is_actionable(x.message_type)
   and coalesce(x.sent_at,x.provider_timestamp,x.created_at)<e.event_at
  order by coalesce(x.sent_at,x.provider_timestamp,x.created_at) desc,x.id desc limit 1
 ) a on a.origin='automation' and a.message_type='template' and a.status in ('delivered','read')
   and a.sent_at is not null and a.provider_message_id is not null
 join public.artist_integrations i on i.artist_id=e.artist_id and i.integration_type='whatsapp'
   and i.integration_key=e.integration_key and i.is_enabled and i.connected_at is not null and i.connected_at<=a.sent_at
 where e.event_at<=a.sent_at+interval '48 hours'
   and exists(select 1 from public.integration_outbox o where o.communication_message_id=a.id
     and o.kind='whatsapp_message' and o.status='succeeded' and o.artist_id=e.artist_id and o.client_id=e.client_id
     and o.payload->>'communication_message_id'=a.id::text)
   and not exists(select 1 from public.communication_messages x where x.conversation_id=e.conversation_id
     and x.artist_id=e.artist_id and x.direction='inbound' and x.id<>e.event_id
     and crm_private.communication_event_is_actionable(x.message_type)
     and coalesce(x.provider_timestamp,x.created_at)>=a.sent_at and coalesce(x.provider_timestamp,x.created_at)<=e.event_at)
), typed as (
 select a.*,
  case when b.card_kind='consultation_booked' and b.appointment_type='in_person_consultation'
     and nullif(btrim(p.location_address),'') is not null then 'consultation_card'
   when b.card_kind='tattoo_deposit_paid' and b.appointment_type='tattoo_session'
     and b.deposit_paid>0 and b.remaining_balance>0 and p.template_name='booking_card_tattoo_cash_v4' then 'paid_cash_card' end as kind
 from latest_outbound a
 join crm_private.booking_card_whatsapp_payloads p on p.communication_message_id=a.automation_id
 join crm_private.booking_card_deliveries d on d.communication_message_id=a.automation_id and d.booking_card_id=p.booking_card_id
   and d.channel='whatsapp' and d.status='sent' and d.sent_at=a.automation_at
 join crm_private.booking_cards b on b.id=p.booking_card_id and b.artist_id=a.artist_id and b.client_id=a.client_id and b.superseded_at is null
 join public.sessions s on s.id=b.session_id and s.artist_id=a.artist_id and s.client_id=a.client_id
   and s.status='confirmed' and s.cancelled_at is null and s.calendar_version=b.calendar_version
 where (a.enquiry_id is null or a.enquiry_id=b.enquiry_id)
 union all
 select a.*,'post_session_checkin'::text
 from latest_outbound a
 join crm_private.lifecycle_whatsapp_payloads p on p.communication_message_id=a.automation_id and p.artist_id=a.artist_id
   and p.purpose='post_session_checkin'
 join public.automation_jobs j on j.id=p.automation_job_id and j.artist_id=a.artist_id and j.session_id=p.session_id
   and j.status='completed' and j.message_purpose=p.purpose and j.completed_at<=a.automation_at
 join public.sessions s on s.id=p.session_id and s.artist_id=a.artist_id and s.client_id=a.client_id
   and s.status='completed' and s.cancelled_at is null and s.end_at<=a.automation_at
), human as (
 select t.*,h.sent_at human_at,h.body human_body
 from typed t
 join lateral (
   select x.sent_at,x.body from public.communication_messages x
   where x.conversation_id=t.conversation_id and x.artist_id=t.artist_id
     and x.direction='outbound' and x.origin in ('crm','provider_app')
     and x.status in ('sent','delivered','read') and crm_private.communication_event_is_actionable(x.message_type)
     and x.sent_at is not null and x.sent_at<t.automation_at
   order by x.sent_at desc,x.id desc limit 1
 ) h on true
 where t.kind is not null
), prior_turns as (
 select h.label,h.event_id,x.id,x.message_type,x.body,coalesce(x.provider_timestamp,x.created_at) event_at,
  h.kind,h.human_body,h.artist_id,h.client_id,h.conversation_id,h.automation_at,
  btrim(regexp_replace(lower(coalesce(x.body,'')),'[[:space:],.!👍🏻🏼🏽🏾🏿🙏]+',' ','g')) norm,
  coalesce(x.attachments,'[]'::jsonb) attachments
 from human h join public.communication_messages x on x.conversation_id=h.conversation_id and x.artist_id=h.artist_id
   and x.direction='inbound' and crm_private.communication_event_is_actionable(x.message_type)
   and coalesce(x.provider_timestamp,x.created_at)>=h.human_at and coalesce(x.provider_timestamp,x.created_at)<h.automation_at
), prior_resolved as (
 select x.*,
  case
   when exists(select 1 from crm_private.client_reply_marks k where k.artist_id=x.artist_id and k.client_id=x.client_id
     and k.message_at=x.event_at and k.source='operator' and k.reply_state='reply_required') then false
   when exists(select 1 from public.attention_acknowledgements k where k.artist_id=x.artist_id
     and k.entity_id=x.conversation_id and k.item_kind='conversation_reply' and k.observed_at>=x.event_at
     and k.acknowledged_at<=x.automation_at and k.resurface_at is null) then true
   when x.kind='consultation_card' and x.message_type='text' and x.attachments='[]'::jsonb
     and x.norm~'^(oh )?((could|can) (i|you) (have|send me|give me) (your|the) (studio )?address( please)?|what is (your|the) (studio )?address( please)?)[?]?$'
     and crm_private.inbound_message_handled_by_booking(x.id) is not null then true
   when x.kind='paid_cash_card' and x.message_type='image' and nullif(btrim(x.body),'') is null
     and lower(x.human_body)~'\mscreenshot\M' and lower(x.human_body)~'\mpayment confirmation\M'
     and crm_private.inbound_message_handled_by_booking(x.id) is not null
     and (select count(*) from prior_turns y where y.label=x.label and y.event_id=x.event_id and y.message_type='image')=1 then true
   when x.kind in ('consultation_card','paid_cash_card') and x.message_type='text' and x.attachments='[]'::jsonb
     and x.body !~ '[?¿؟]' and x.norm !~ '\m((can|could|would|will|do|did|may) you|please|need|want|cancel|change|move|reschedule|refund|address|cost|price|deposit|payment|problem)\M'
     and x.norm~'\m(thank|thanks|appreciate|look forward|looking forward|excellent|now sending)\M'
     and not exists(select 1 from regexp_split_to_table(replace(lower(x.body),'’',''''),'[.!,;\n]+|[[:space:]]+and[[:space:]]+') as part(raw)
       cross join lateral (select btrim(regexp_replace(part.raw,'[[:space:]👍🏻🏼🏽🏾🏿🙏😊🙂]+',' ','g')) as clause) c
       where c.clause<>'' and c.clause!~'^(thanks?( you)?( (so|very) much)?( mate)?|cheers( mate)?|appreciate (it|that)|((that''s|that is) )?(excellent|great|perfect|brilliant|amazing|lovely)|((i''m|i am) )?now sending( it)?( now)?|(i )?(really )?(look|looking) forward( to (it|this|that|seeing you))?|see you (soon|then|there)|ok(ay)?|no worries|will do)$')
     and crm_private.inbound_message_handled_by_booking(x.id) is not null then true
   when x.kind='post_session_checkin' and x.message_type='text' and x.attachments='[]'::jsonb
     and x.body !~ '[?¿؟]' and x.norm !~ '\m((can|could|would|will|do|did|may) you|please|need|want|cancel|change|move|reschedule|refund|address|cost|price|deposit|payment|problem)\M'
     and lower(x.human_body)~'\mwhen (would you like|do you want) to start\M'
     and x.norm~'\mas soon as\M.*\m(design|concept)\M' and x.norm~'^(hi (mate )?)?(as soon as (we|you|i) (get|have|finalise|finalize|sort) the (design|concept)( (right|sorted|ready|done))?|as soon as the (design|concept) is (right|sorted|ready|done))( mate)?( (thanks|thank you|cheers))?$' then true
   else false end as resolved
 from prior_turns x
), resolved as (
 select h.label,h.event_id,h.kind,
 case when h.kind='consultation_card' and (crm_private.is_closing_message(h.body)
       or h.body~'^(thank you|thanks)( and)? see you soon$') then true
      when h.kind='paid_cash_card' and h.body~'^(hi (mate )?)?(no problem |okay |ok |yes )?(i )?(will |i''ll )(sort|bring|pay) (the )?cash( for (the )?(final payment|balance))?( thanks| thank you)?$' then true
      when h.kind='post_session_checkin' and h.body~'^(hi (mate )?)?(everything is |i (am|was) |all )?(fine|okay|ok|good)( yesterday| today)? (thank you|thanks)( mate)?$' then true
      else false end as current_closes,
  not exists(select 1 from prior_resolved x where x.label=h.label and x.event_id=h.event_id and x.resolved is distinct from true) as prior_covered
 from human h
)
select p.label,r.kind,r.current_closes,r.prior_covered,
 coalesce(r.current_closes and r.prior_covered,false) as candidate_no_reply
from input p left join resolved r on r.label=p.label and r.event_id=p.event_id
order by p.label
;
