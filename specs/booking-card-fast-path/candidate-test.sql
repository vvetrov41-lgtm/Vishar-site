\set ON_ERROR_STOP on
-- Rollback-only synthetic WhatsApp route and actor from canonical dispatch regression.

begin;
\ir candidate.sql
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Ensure the synthetic artist has the provider routes the dispatch contract
-- expects. Everything is rolled back and no provider is contacted.
update public.artist_integrations
set is_enabled = true,
    external_account_label = coalesce(external_account_label, 'synthetic@example.test')
where artist_id = 'a1111111-1111-4111-8111-111111111111'
  and integration_type in (
    'email'::public.artist_integration_type,
    'whatsapp'::public.artist_integration_type
  );

insert into public.artist_integrations (
  artist_id, integration_type, provider, integration_key,
  external_account_label, configuration, is_enabled
)
select
  'a1111111-1111-4111-8111-111111111111',
  'whatsapp'::public.artist_integration_type,
  'meta_cloud_api',
  'vladimir-production',
  null,
  '{}'::jsonb,
  true
where not exists (
  select 1
  from public.artist_integrations i
  where i.artist_id = 'a1111111-1111-4111-8111-111111111111'
    and i.integration_type = 'whatsapp'::public.artist_integration_type
    and i.integration_key = 'vladimir-production'
);

insert into auth.users (id, email) values
  ('fc111111-1111-4111-8111-111111111111', 'booking-dispatch-owner@example.test');

insert into public.profiles (id, email, display_name, role, is_active) values
  ('fc111111-1111-4111-8111-111111111111',
   'booking-dispatch-owner@example.test',
   'Booking Dispatch Owner',
   'owner',
   true);

insert into public.clients (
  id, full_name, email, phone
) values (
  'fc211111-1111-4111-8111-111111111111',
  'Dispatch Client',
  'dispatch-client@example.test',
  '+447700900321'
);

-- Cards follow the client's real conversation. This client talks on WhatsApp.
insert into public.communication_conversations (
  id, artist_id, channel, integration_key, external_contact_id,
  client_id, link_state, state
) values (
  'fc311111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'vladimir-production', '447700900321',
  'fc211111-1111-4111-8111-111111111111', 'linked', 'open'
);

insert into public.communication_messages (
  conversation_id, artist_id, channel, direction, origin, status, message_type, body
) values (
  'fc311111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'inbound', 'contact', 'received', 'text', 'Hello'
);

insert into crm_private.booking_card_artist_settings (
  artist_id,
  email_enabled,
  whatsapp_enabled,
  studio_name,
  studio_address,
  studio_map_url,
  location_latitude,
  location_longitude,
  whatsapp_tattoo_template_name,
  whatsapp_consultation_template_name,
  whatsapp_template_language,
  whatsapp_tattoo_template_status,
  whatsapp_consultation_template_status,
  appointment_start_from,
  client_action_base_url
) values (
  'a1111111-1111-4111-8111-111111111111',
  true,
  true,
  'Synthetic Studio',
  '1 Synthetic Street, London',
  'https://maps.example.test/studio',
  51.500001,
  -0.100001,
  'booking_card_tattoo_v2',
  'booking_card_consultation_v3',
  'en_GB',
  'APPROVED',
  'APPROVED',
  null,
  'https://booking.example.test/appointments/respond/'
)
-- 20260926210000 already configures Vladimir (London, from November).
on conflict (artist_id) do update
set email_enabled = excluded.email_enabled,
    whatsapp_tattoo_template_status = excluded.whatsapp_tattoo_template_status,
    whatsapp_consultation_template_status = excluded.whatsapp_consultation_template_status,
    whatsapp_enabled = excluded.whatsapp_enabled,
    studio_name = excluded.studio_name,
    studio_address = excluded.studio_address,
    studio_map_url = excluded.studio_map_url,
    location_latitude = excluded.location_latitude,
    location_longitude = excluded.location_longitude,
    whatsapp_tattoo_template_name = excluded.whatsapp_tattoo_template_name,
    whatsapp_consultation_template_name = excluded.whatsapp_consultation_template_name,
    whatsapp_template_language = excluded.whatsapp_template_language,
    appointment_start_from = excluded.appointment_start_from,
    client_action_base_url = excluded.client_action_base_url;


-- Rollback-only reviewed Meta identity, never a real provider approval.
INSERT INTO crm_private.whatsapp_template_proposals
 (artist_id,kind,template_name,template_language,approval_status,
  provider_template_id,verified_at)
VALUES
 ('a1111111-1111-4111-8111-111111111111','booking_consultation_directions',
  'booking_card_consultation_v3','en_GB','APPROVED','123456789012345',now())
ON CONFLICT (artist_id,kind) DO UPDATE
 SET template_name=EXCLUDED.template_name,
     template_language=EXCLUDED.template_language,
     approval_status=EXCLUDED.approval_status,
     provider_template_id=EXCLUDED.provider_template_id,
     verified_at=EXCLUDED.verified_at;


-- A reviewed synthetic tattoo template, never a real Meta approval.
insert into crm_private.whatsapp_template_proposals
 (artist_id,kind,template_name,template_language,approval_status,provider_template_id,verified_at)
values ('a1111111-1111-4111-8111-111111111111','booking_tattoo',
  'booking_card_tattoo_v2','en_GB','APPROVED','123456789012346',now())
on conflict (artist_id,kind) do update
set template_name=excluded.template_name,template_language=excluded.template_language,
    approval_status=excluded.approval_status,provider_template_id=excluded.provider_template_id,
    verified_at=excluded.verified_at;

insert into public.projects (id,client_id,artist_id,title,status,currency)
values
 ('fca11111-1111-4111-8111-111111111111','fc211111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111','Synthetic live receipt','active','GBP'),
 ('fca22222-2222-4222-8222-222222222222','fc211111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111','Synthetic historical receipt','active','GBP');

insert into public.sessions (id,project_id,client_id,artist_id,appointment_type,status,start_at,end_at,duration_hours,price,currency)
values
 ('fcb11111-1111-4111-8111-111111111111','fca11111-1111-4111-8111-111111111111',
  'fc211111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
  'tattoo_session','confirmed',date_trunc('day',now())+interval '70 days 10 hours',
  date_trunc('day',now())+interval '70 days 17 hours',7,980,'GBP'),
 ('fcb22222-2222-4222-8222-222222222222','fca22222-2222-4222-8222-222222222222',
  'fc211111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
  'tattoo_session','confirmed',date_trunc('day',now())+interval '80 days 10 hours',
  date_trunc('day',now())+interval '80 days 17 hours',7,980,'GBP');

select set_config('request.jwt.claims',
  '{"sub":"fc111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}',true);
set local role authenticated;

do $test$
declare r jsonb;
begin
  r:=public.record_session_receipt('fcb11111-1111-4111-8111-111111111111',
      'fcc11111-1111-4111-8111-111111111111','deposit',100,'cash');
  if r->>'confirmed' is distinct from 'true'
     or r->>'payment_status' is distinct from 'deposit_paid'
     or (r->>'outstanding')::numeric is distinct from 880::numeric then
    raise exception 'live receipt did not settle the intended financial facts';
  end if;
  r:=public.record_session_receipt('fcb11111-1111-4111-8111-111111111111',
      'fcc11111-1111-4111-8111-111111111111','deposit',100,'cash');
  if r->>'replayed' is distinct from 'true' then
    raise exception 'same receipt was not safely replayed';
  end if;
  r:=public.record_session_receipt('fcb22222-2222-4222-8222-222222222222',
      'fcc22222-2222-4222-8222-222222222222','deposit',100,'cash',now()-interval '1 day');
  if r->>'confirmed' is distinct from 'true' then
    raise exception 'historical receipt was not preserved';
  end if;

  if not exists (
    select 1 from public.get_booking_outbox_wake_hints()
    where lane='whatsapp' and due_ms between
      floor(extract(epoch from now()+interval '10 seconds')*1000)::bigint-1
      and floor(extract(epoch from now()+interval '11 seconds')*1000)::bigint
  ) then raise exception 'authorized live card is missing its short WhatsApp wake hint'; end if;
end
$test$;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);

do $test$
declare n integer;
begin
  select count(*) into n from public.payment_transactions where idempotency_key=
    'fcc11111-1111-4111-8111-111111111111';
  if n<>1 then raise exception 'duplicate immutable credit: %',n; end if;
  select count(*) into n from crm_private.booking_cards
    where session_id='fcb11111-1111-4111-8111-111111111111';
  if n<>1 then raise exception 'expected exactly one initial card: %',n; end if;
  if not exists (
    select 1 from crm_private.booking_cards b
    where b.session_id='fcb11111-1111-4111-8111-111111111111'
      and b.revision=1 and b.superseded_at is null and b.card_kind='tattoo_deposit_paid'
      and b.session_price=980 and b.deposit_paid=100 and b.remaining_balance=880
  ) then raise exception 'incorrect canonical card facts'; end if;
  select count(*) into n from crm_private.booking_card_deliveries d
    join crm_private.booking_cards b on b.id=d.booking_card_id
    where b.session_id='fcb11111-1111-4111-8111-111111111111';
  if n<>1 then raise exception 'duplicate or missing delivery: %',n; end if;
  if not exists (
    select 1 from crm_private.booking_cards b
    join crm_private.booking_card_deliveries d on d.booking_card_id=b.id
    join public.integration_outbox o on o.communication_message_id=d.communication_message_id
    where b.session_id='fcb11111-1111-4111-8111-111111111111'
      and d.channel='whatsapp' and d.status='queued' and o.status='pending'
      and o.attempt_count=0 and o.next_attempt_at=now()+interval '10 seconds'
  ) then raise exception 'initial atomic deposit card is not queued with ten-second debounce'; end if;
  if exists (
    select 1 from crm_private.booking_cards where session_id='fcb22222-2222-4222-8222-222222222222'
  ) then raise exception 'historical payment unexpectedly created a customer card'; end if;
end
$test$;

-- An edit before pickup must supersede the old unsent card and preserve
-- the longer financial/time debounce for the replacement revision.
update public.sessions
set start_at=start_at+interval '1 day',end_at=end_at+interval '1 day',
    calendar_version=calendar_version+1
where id='fcb11111-1111-4111-8111-111111111111';

do $test$
begin
  if not exists (
    select 1 from crm_private.booking_cards b
    join crm_private.booking_card_deliveries d on d.booking_card_id=b.id
    join public.communication_messages m on m.id=d.communication_message_id
    where b.session_id='fcb11111-1111-4111-8111-111111111111'
      and b.revision=1 and b.superseded_at is not null and d.status='superseded'
      and m.status='failed' and m.error_code='booking_card_superseded'
  ) then raise exception 'stale initial card can still send'; end if;
  if not exists (
    select 1 from crm_private.booking_cards b
    join crm_private.booking_card_deliveries d on d.booking_card_id=b.id
    join public.integration_outbox o on o.communication_message_id=d.communication_message_id
    where b.session_id='fcb11111-1111-4111-8111-111111111111'
      and b.revision=2 and b.superseded_at is null and d.status='queued'
      and o.status='pending' and o.next_attempt_at=now()+interval '2 minutes'
  ) then raise exception 'replacement revision lost its protective debounce'; end if;
end
$test$;
rollback;
