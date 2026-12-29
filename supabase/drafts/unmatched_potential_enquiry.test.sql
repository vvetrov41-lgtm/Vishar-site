-- Synthetic regression for the unmatched potential-enquiry draft. Not run by CI:
-- the draft is not a migration. Against a database built from the canonical
-- migrations, with pgTAP installed, everything is rolled back:
--   psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -f supabase/drafts/unmatched_potential_enquiry.test.sql

begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
\ir unmatched_potential_enquiry.sql

insert into auth.users (id, email) values ('f4301111-1111-4111-8111-111111111111', 'owner-430@example.test'),
  ('f4302222-1111-4111-8111-111111111111', 'stranger-430@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('f4301111-1111-4111-8111-111111111111', 'owner-430@example.test', 'Owner', 'owner', true);
insert into public.artist_integrations (artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values ('a1111111-1111-4111-8111-111111111111', 'instagram', 'instagram_login', 'vladimir-instagram',
  '{"instagram_user_id":"17841400000000430"}'::jsonb, true)
on conflict do nothing;

create function pg_temp.fp(p text default null) returns text language sql as $$
  select encode(sha256(convert_to('vishar-provider-account:v1:instagram:' || coalesce(p,
    (select configuration ->> 'instagram_user_id' from public.artist_integrations
     where integration_key = 'vladimir-instagram')), 'UTF8')), 'hex');
$$;
-- Contact n says p_body, ingested as the signed webhook does.
create function pg_temp.say(n int, p_body text, p_fp text default pg_temp.fp(), p_id text default '1',
  p_ago interval default '5 minutes') returns void language sql as $$
  select public.service_record_communication_inbound_with_account(
    p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'instagram',
    p_integration_key := 'vladimir-instagram', p_external_contact_id := '900000000000' || (100 + n),
    p_provider_message_id := 'ig_mid_POT430-' || n || '-' || p_id, p_provider_timestamp := now() - p_ago,
    p_message_type := 'text', p_body := p_body, p_account_fingerprint := p_fp);
$$;
create function pg_temp.conv(n int) returns uuid language sql as $$
  select id from public.communication_conversations
  where channel = 'instagram' and external_contact_id = '900000000000' || (100 + n);
$$;
create function pg_temp.seen() returns text language sql as $$
  select coalesce(string_agg(right(c.external_contact_id, 2) || ':' || replace(p.reason, 'first_contact_', ''), ' '
    order by c.external_contact_id), '')
  from public.list_unmatched_potential_enquiries('a1111111-1111-4111-8111-111111111111',
    (select array_agg(id) from public.communication_conversations)) p
  join public.communication_conversations c on c.id = p.conversation_id;
$$;

select pg_temp.say(1, 'Hi');
select pg_temp.say(2, 'Привет, где вы находитесь?');
select pg_temp.say(3, 'Hello', null);                                    -- no evidence
select pg_temp.say(4, 'Hi', pg_temp.fp(), '1', '1 hour');                -- superseded
select pg_temp.say(4, 'I want a sleeve', pg_temp.fp(), '2');
select pg_temp.say(5, 'Hi 👋');                                          -- emoji
select pg_temp.say(6, 'Hi, thanks, see you');                            -- not only a greeting
select pg_temp.say(7, 'Hello!');                                         -- then a picture
select public.record_communication_inbound_message('a1111111-1111-4111-8111-111111111111', 'instagram',
  'vladimir-instagram', '900000000000107', 'ig_mid_POT430-7-2', now(), 'image', null);
select pg_temp.say(8, 'Hi');                                             -- already answered
select public.record_communication_outbound_echo('a1111111-1111-4111-8111-111111111111', 'instagram',
  'vladimir-instagram', '900000000000108', 'ig_mid_POT430-8-S', now() - interval '4 minutes', 'text', 'Studio');
select pg_temp.say(8, 'Hello', pg_temp.fp(), '2', '1 minute');
select pg_temp.say(9, 'Hi');                                             -- a known client's handle
update public.communication_conversations set external_username = 'known.client' where id = pg_temp.conv(9);
insert into public.clients (id, full_name, email, instagram) values
  ('f4303333-1111-4111-8111-111111111111', 'Known', 'known-430@example.test', '@Known.Client');
select pg_temp.say(10, 'Hi');                                            -- linked
update public.communication_conversations set link_state = 'linked',
  client_id = 'f4303333-1111-4111-8111-111111111111' where id = pg_temp.conv(10);
select pg_temp.say(11, 'Hi');                                            -- then a targetless reaction
insert into public.communication_messages (conversation_id, artist_id, channel, direction, origin, status,
  message_type, provider_timestamp)
values (pg_temp.conv(11), 'a1111111-1111-4111-8111-111111111111', 'instagram', 'inbound', 'contact', 'received',
  'reaction', now()),
  (pg_temp.conv(3), 'a1111111-1111-4111-8111-111111111111', 'instagram', 'inbound', 'contact', 'received',
  'reaction', now());

select set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"f4301111-1111-4111-8111-111111111111"}', true);
select is(pg_temp.seen(), '01:greeting 02:location 11:greeting',
  'only proven, current, unanswered greetings and location questions of unknown contacts');
select throws_ok($$ select * from public.list_unmatched_potential_enquiries(
  'a1111111-1111-4111-8111-111111111111', array_fill(gen_random_uuid(), array[101])) $$, '22023', null, 'bounded');
select is((select count(*)::int from public.list_unmatched_potential_enquiries(
  (select id from public.artists where id <> 'a1111111-1111-4111-8111-111111111111' order by id limit 1),
  array[pg_temp.conv(1), pg_temp.conv(2)])), 0, 'asked under another artist, nothing of this one is told');

savepoint rebound;
update public.artist_integrations set configuration = '{"instagram_user_id":"17841400000009999"}'::jsonb
  where integration_key = 'vladimir-instagram';
select is(pg_temp.seen(), '', 'the integration now names another account');
rollback to savepoint rebound;
savepoint other_account;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select pg_temp.say(12, 'Hi', pg_temp.fp('17841400000009999'));
select set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"f4301111-1111-4111-8111-111111111111"}', true);
select is(pg_temp.seen(), '', 'another account behind the same key keeps everything in review');
rollback to savepoint other_account;
savepoint disabled;
update public.artist_integrations set is_enabled = false where integration_key = 'vladimir-instagram';
select is(pg_temp.seen(), '', 'a disabled integration');
rollback to savepoint disabled;

select set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"f4302222-1111-4111-8111-111111111111"}', true);
select throws_ok($$ select * from public.list_unmatched_potential_enquiries(
  'a1111111-1111-4111-8111-111111111111', '{}') $$, '42501', null, 'an account without a CRM profile');
select ok(not has_function_privilege('anon', 'public.list_unmatched_potential_enquiries(uuid,uuid[])', 'execute')
  and not has_function_privilege('service_role', 'public.list_unmatched_potential_enquiries(uuid,uuid[])', 'execute'),
  'signed-in operators only');

select * from finish();
rollback;
