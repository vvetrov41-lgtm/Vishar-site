-- Inserted immediately before finish()/rollback in canonical test 323.
-- No provider calls, no production data or credentials.
select ok(has_function_privilege('authenticated','public.gpt_get_enquiry_reply_state(uuid)','execute'),'first reply: authenticated grant');
select ok(not has_function_privilege('anon','public.gpt_get_enquiry_reply_state(uuid)','execute'),'first reply: anon denied');
select ok(not has_function_privilege('service_role','public.gpt_get_enquiry_reply_state(uuid)','execute'),'first reply: service role denied');
-- Canonical assertions have already run. This later inbound must not rewrite first-reply evidence.
select pg_temp.msg(2, 'inbound', 'contact', 'received', interval '1 day');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"c3230000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.configure_gpt_action_client('vishar-unified-gpt','oauth-first-reply-candidate',true,true);
select public.configure_gpt_enquiry_read_access('vishar-unified-gpt',true);
select public.configure_gpt_full_management('vishar-unified-gpt',false,false,false);
select throws_ok($$select public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000')$$,'42501','a Supabase OAuth client token is required','first reply: ordinary CRM token denied');
select set_config('request.jwt.claims','{"sub":"c3230000-0000-4000-8000-000000000001","role":"authenticated","client_id":"oauth-first-reply-candidate"}',true);
select public.gpt_artist_context('a1111111-1111-4111-8111-111111111111');
select is(public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000'),public.get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000'),'first reply: exact canonical evidence');
select is((public.gpt_get_enquiry_reply_state('e3230006-0000-4000-8000-000000000000')->>'answered')::boolean,false,'first reply: unsent draft not answered');
select is((public.gpt_get_enquiry_reply_state('e3230015-0000-4000-8000-000000000000')->>'answered')::boolean,true,'first reply: attestation counts');
select is(public.gpt_get_enquiry_reply_state('e3230015-0000-4000-8000-000000000000')->>'first_reply_at',null::text,'first reply: attestation invents no time');
select ok(not (public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000') ?| array['body','metadata','provider_message_id']),'first reply: no private payload');
select throws_ok($$select public.gpt_get_enquiry_reply_state('f0000000-0000-4000-8000-000000000999')$$,'23503','enquiry not found in active artist scope','first reply: missing enquiry');
-- Freeze the exact read contract, including nullable keys. Never expose a later-inbound decision here.
select is((select array_agg(k order by k) from jsonb_object_keys(public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000')) k),
  array['answered','attestation_source','enquiry_id','first_reply_at','first_reply_source','outside_crm_channel','outside_crm_recorded_at']::text[],
  'first reply: exact seven-key observed reply summary');
select is((select array_agg(k order by k) from jsonb_object_keys(public.gpt_get_enquiry_reply_state('e3230015-0000-4000-8000-000000000000')) k),
  array['answered','attestation_source','enquiry_id','first_reply_at','first_reply_source','outside_crm_channel','outside_crm_recorded_at']::text[],
  'first reply: exact seven-key attested reply summary');
select is(public.gpt_get_enquiry_reply_state('e3230006-0000-4000-8000-000000000000')->>'first_reply_at',null::text,'first reply: draft invents no time');
select is((public.gpt_get_enquiry_reply_state('e3230012-0000-4000-8000-000000000000')->>'answered')::boolean,false,'first reply: older enquiry not answered by later enquiry reply');
select is((public.gpt_get_enquiry_reply_state('e3230012-bbbb-4000-8000-000000000000')->>'answered')::boolean,true,'first reply: later enquiry has its own reply');
select is((public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000')->>'first_reply_at')::timestamptz,now()-interval '9 days','first reply: later inbound does not rewrite first reply');
select public.gpt_artist_context('a2222222-2222-4222-8222-222222222222');
select throws_ok($$select public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000')$$,'23503','enquiry not found in active artist scope','first reply: foreign enquiry indistinguishable');
select public.gpt_artist_context('a1111111-1111-4111-8111-111111111111');
select set_config('request.jwt.claims','{"sub":"c3230000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('request.jwt.claims','{"sub":"c3230000-0000-4000-8000-000000000001","role":"authenticated","client_id":"oauth-first-reply-unknown"}',true);
select throws_ok($$select public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000')$$,'42501','this GPT OAuth client is not enabled','first reply: unregistered OAuth denied');
select set_config('request.jwt.claims','{"sub":"c3230000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.configure_gpt_enquiry_read_access('vishar-unified-gpt',false);
select set_config('request.jwt.claims','{"sub":"c3230000-0000-4000-8000-000000000001","role":"authenticated","client_id":"oauth-first-reply-candidate"}',true);
select throws_ok($$select public.gpt_get_enquiry_reply_state('e3230002-0000-4000-8000-000000000000')$$,'42501','this GPT client cannot read enquiries','first reply: enquiry read ceiling enforced');
reset role;
select set_config('request.jwt.claims','',true);
