-- ADR 0008, slice S1: the next-action rule table as pure SQL over synthetic facts.
--
-- TEST ONLY. Every fixture lives in one rolled-back transaction.
-- All identifiers and dates are synthetic. The installed migration is under test.
--
-- Contract: specs/next-action-authority/s1-contract.md

begin;
select no_plan();

-- Exercise the function definitions already installed by the canonical migrations.

-- ---------------------------------------------------------------------------
-- Synthetic fact builders. "Now" is 2030-01-10 12:00Z; h is hours from now.
-- ---------------------------------------------------------------------------
create function pg_temp.t(h numeric) returns timestamptz language sql immutable as
  $$ select timestamptz '2030-01-10 12:00:00+00' + make_interval(secs => h * 3600) $$;
create function pg_temp.one(k text, v jsonb) returns jsonb language sql immutable as
  $$ select jsonb_build_object(k, jsonb_build_array(v)) $$;
create function pg_temp.fx(variadic parts jsonb[]) returns jsonb language sql stable as $$
  select coalesce(jsonb_object_agg(k, v), '{}') from (
    select e.key k, jsonb_agg(x.value order by p.n, x.ordinality) v
    from unnest(parts) with ordinality p(part, n), jsonb_each(p.part) e,
      jsonb_array_elements(e.value) with ordinality x
    group by e.key) q $$;
create function pg_temp.art(id text default 'A', x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('artists', jsonb_build_object('id', id, 'timezone', 'Europe/London', 'finance_access', true) || x) $$;
create function pg_temp.enq(id text, client text default 'k1', status text default 'quote_sent', x jsonb default '{}')
returns jsonb language sql stable as $$ select pg_temp.one('enquiries', jsonb_build_object('artist_id','A','id',id,
  'client_id',client,'status',status,'intake_complete',true,'created_at',pg_temp.t(-1000),
  'received_at',pg_temp.t(-1000),'status_changed_at',pg_temp.t(-1000)) || x) $$;
create function pg_temp.prj(id text, client text default 'k1', x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('projects', jsonb_build_object('artist_id','A','id',id,'client_id',client,'status','active',
  'activated_at',pg_temp.t(-1000),'status_changed_at',pg_temp.t(-1000),'scope_version','s1','price_version','p1') || x) $$;
create function pg_temp.conv(id text, client text default null, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('conversations', jsonb_build_object('artist_id','A','id',id,'client_id',client,
  'channel','whatsapp','integration_key','int-1','provider_account','acc-1','source_state','ok') || x) $$;
create function pg_temp.msg_in(id text, conv text, h numeric, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('messages', jsonb_build_object('artist_id','A','id',id,'conversation_id',conv,
  'direction','inbound','at',pg_temp.t(h),'received_at',pg_temp.t(h),'content','text','has_question',false,
  'closing',false,'short_ack',false,'bare_agreement',false,'no_reply_needed',false,
  'integration_key','int-1','provider_account','acc-1','channel','whatsapp') || x) $$;
create function pg_temp.msg_out(id text, conv text, h numeric, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('messages', jsonb_build_object('artist_id','A','id',id,'conversation_id',conv,
  'direction','outbound','at',pg_temp.t(h),'received_at',pg_temp.t(h),'sent_at',pg_temp.t(h),'content','text',
  'has_question',false,'origin','provider_app','delivery','accepted',
  'integration_key','int-1','provider_account','acc-1','channel','whatsapp') || x) $$;
create function pg_temp.react(id text, message text, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('reactions', jsonb_build_object('artist_id','A','id',id,'message_id',message,
  'actor','studio','integration_key','int-1','provider_account','acc-1','channel','whatsapp',
  'conversation_id','c1') || x) $$;
create function pg_temp.sess(id text, project text, h numeric, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('sessions', jsonb_build_object('artist_id','A','id',id,'project_id',project,'kind','tattoo',
  'status','confirmed','starts_at',pg_temp.t(h),'version','v1','changed_at',pg_temp.t(-900)) || x) $$;
create function pg_temp.dep(id text, project text, status text, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('deposits', jsonb_build_object('artist_id','A','id',id,'project_id',project,'status',status,
  'version','d1','changed_at',pg_temp.t(-900)) || x) $$;
create function pg_temp.rcpt(id text, project text, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one('receipts', jsonb_build_object('artist_id','A','id',id,'project_id',project,
  'status','succeeded','at',pg_temp.t(-900)) || x) $$;
create function pg_temp.fact(k text, id text, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.one(k, jsonb_build_object('artist_id','A','id',id) || x) $$;
create function pg_temp.turn(id text, conv text, who text, h numeric, last_message text) returns jsonb
language sql stable as $$ select pg_temp.fact('turns', id, jsonb_build_object('conversation_id',conv,'turn',who,
  'at',pg_temp.t(h),'last_message_id',last_message)) $$;
create function pg_temp.ovr(kind text, unit_kind text, unit_id text, seq int, h numeric, x jsonb default '{}')
returns jsonb language sql stable as $$ select pg_temp.one('overrides', jsonb_build_object('artist_id','A',
  'unit_kind',unit_kind,'unit_id',unit_id,'seq',seq,'kind',kind,'created_at',pg_temp.t(h)) || x) $$;
create function pg_temp.agree(project text, x jsonb default '{}') returns jsonb language sql stable as
  $$ select pg_temp.ovr('confirm_agreement','project',project,1,-800, jsonb_build_object('author_role','owner',
  'scope_version','s1','price_version','p1','deposit_version','d1') || x) $$;

create temp table na_case (name text primary key, facts jsonb) on commit drop;
create function pg_temp.def(name text, variadic parts jsonb[]) returns void language sql as
  $$ insert into pg_temp.na_case values (name, pg_temp.fx(variadic parts || pg_temp.art())) $$;
create function pg_temp.r(n text) returns jsonb language sql stable as
  $$ select crm_private.na_resolve(facts, pg_temp.t(0)) from pg_temp.na_case where name = n $$;
-- "unit=rule+rule; unit=rule" in rank order
create function pg_temp.codes(n text) returns text language sql stable as $$
  select coalesce(string_agg((u->>'unit_key') || '=' || (select string_agg(o->>'rule_code', '+' order by i)
    from jsonb_array_elements(u->'obligations') with ordinality x(o, i)), '; ' order by ui), '')
  from jsonb_array_elements(pg_temp.r(n)->'units') with ordinality y(u, ui) $$;
create function pg_temp.has(n text, rule text) returns boolean language sql stable as $$
  select exists (select 1 from jsonb_array_elements(pg_temp.r(n)->'units') u,
    jsonb_array_elements(u->'obligations') o where o->>'rule_code' = rule) $$;
create function pg_temp.ob(n text, rule text) returns jsonb language sql stable as $$
  select o from jsonb_array_elements(pg_temp.r(n)->'units') u, jsonb_array_elements(u->'obligations') o
  where o->>'rule_code' = rule order by u->>'unit_key', o->>'basis_id' limit 1 $$;
create function pg_temp.row1(n text) returns jsonb language sql stable as
  $$ select pg_temp.r(n)->'rows'->0 $$;

-- ---------------------------------------------------------------------------
-- Acceptance matrix (spec.md). Storage rows H2, I1-I3 and J5 belong to S2-S5.
-- ---------------------------------------------------------------------------
select pg_temp.def('A1', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-1));
select is(pg_temp.codes('A1'), 'conversation:c1=reply_required', 'A1 unknown "Hi" needs a reply');
select pg_temp.def('A2', pg_temp.conv('c1'), pg_temp.conv('c2'), pg_temp.msg_in('m1','c1',-1), pg_temp.msg_in('m2','c2',-1));
select is(jsonb_array_length(pg_temp.r('A2')->'rows'), 2, 'A2 unknown senders are never merged');
select pg_temp.def('A3', pg_temp.prj('p1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m0','c1',-9,'{"closing":true}'),
  pg_temp.msg_out('o1','c1',-8), pg_temp.msg_in('m1','c1',-1));
select is(pg_temp.codes('A3'), 'project:p1=message_unclear+agreement_unproven', 'A3 "hi" after a closed exchange');
select pg_temp.def('A4', pg_temp.conv('c1', null, jsonb_build_object('not_crm_at', pg_temp.t(-5))),
  pg_temp.msg_in('m0','c1',-9,'{"has_question":true}'), pg_temp.msg_in('m1','c1',-1,'{"has_question":true}'));
select is(pg_temp.codes('A4'), 'conversation:c1=personal_new_signal', 'A4 possible new request in a personal chat');
select is(pg_temp.ob('A4','personal_new_signal')->'message_ids', '["m1"]', 'A4 the mark still covers the earlier message');
select pg_temp.def('A5', pg_temp.conv('c1', null, jsonb_build_object('not_crm_at', pg_temp.t(-5))),
  pg_temp.msg_in('m1','c1',-2,'{"closing":true}'), pg_temp.msg_in('m2','c1',-1,'{"content":"reaction"}'));
select is(pg_temp.codes('A5'), '', 'A5 routine chat stays personal');
select pg_temp.def('A6', pg_temp.conv('c1', null, jsonb_build_object('not_crm_at', pg_temp.t(-5))),
  pg_temp.msg_in('m1','c1',-1,'{"content":"voice"}'));
select is(pg_temp.codes('A6'), 'conversation:c1=personal_new_signal', 'A6 unreadable message is shown');
select pg_temp.def('A7', pg_temp.conv('c1', null, jsonb_build_object('not_crm_at', pg_temp.t(-9))),
  pg_temp.msg_in('m1','c1',-5,'{"content":"voice"}'), pg_temp.msg_in('m2','c1',-1,'{"has_question":true}'),
  pg_temp.ovr('attest_answered','conversation','c1',1,-3,'{"message_ids":["m1"],"attest_as":"personal"}'));
select is(pg_temp.ob('A7','personal_new_signal')->'message_ids', '["m2"]', 'A7 attested message closed, new one shown');

select pg_temp.def('B1', pg_temp.prj('p1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-2,'{"closing":false,"no_reply_needed":true}'),
  pg_temp.react('r1','m1'));
select is(pg_temp.codes('B1'), 'project:p1=agreement_unproven', 'B1 studio reaction closes a marked message; next obligation is primary');
select pg_temp.def('B2', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-2,'{"has_question":true,"no_reply_needed":true}'), pg_temp.react('r1','m1'));
select is(pg_temp.codes('B2'), 'conversation:c1=reply_required', 'B2 reaction never closes a question');
select pg_temp.def('B3', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-3,'{"has_question":true}'),
  pg_temp.msg_in('m2','c1',-2,'{"no_reply_needed":true}'), pg_temp.react('r1','m2'));
select is(pg_temp.ob('B3','reply_required')->>'basis_id', 'm1', 'B3 first question remains open');
select pg_temp.def('B4', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-2,'{"no_reply_needed":true}'),
  pg_temp.react('r1','m1', jsonb_build_object('removed_at', pg_temp.t(-1))),
  pg_temp.react('r2','m1','{"integration_key":"int-other"}'));
select is(pg_temp.codes('B4'), 'conversation:c1=reply_required', 'B4 removed or other-account reaction closes nothing');
select pg_temp.def('B5', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-3),
  pg_temp.msg_in('m1','c1',-2,'{"content":"reaction"}'));
select is(pg_temp.codes('B5'), 'enquiry:e1=next_step_unknown', 'B5 client reaction changes no turn and accepts nothing');
select pg_temp.def('B6', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-3), pg_temp.msg_in('m1','c1',-2));
select is(pg_temp.codes('B6'), 'enquiry:e1=message_unclear', 'B6 thumbs-up sent as text is not a reaction');

select pg_temp.def('C1', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-3),
  pg_temp.msg_in('m1','c1',-2,'{"has_question":true}'));
select is(pg_temp.ob('C1','reply_required')->>'basis_id', 'm1', 'C1 basis is the new message');
select pg_temp.def('C2', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-30), pg_temp.msg_in('m2','c1',-2,'{"has_question":true}'),
  pg_temp.ovr('wait_until','enquiry','e1',1,-20,'{"target_rule":"message_unclear","target_id":"m1","until_date":"2030-02-01"}'));
select is(pg_temp.codes('C2'), 'enquiry:e1=reply_required+message_unclear', 'C2 new question supersedes the wait');
select pg_temp.def('C3', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-30), pg_temp.msg_in('m2','c1',-2,'{"closing":true}'),
  pg_temp.ovr('wait_until','enquiry','e1',1,-20,'{"target_rule":"message_unclear","target_id":"m1","until_date":"2030-02-01"}'));
select is(pg_temp.codes('C3'), 'enquiry:e1=waiting', 'C3 thanks leaves the wait running');
select pg_temp.def('C4', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-30), pg_temp.msg_in('m2','c1',-2,'{"content":"voice"}'),
  pg_temp.ovr('wait_until','enquiry','e1',1,-20,'{"target_rule":"message_unclear","target_id":"m1","until_date":"2030-02-01"}'));
select is(pg_temp.codes('C4'), 'enquiry:e1=message_unclear+message_unclear', 'C4 voice note ends the wait');
select pg_temp.def('C5', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-3,'{"has_question":true}'), pg_temp.msg_in('m2','c1',-2,'{"closing":true}'));
select is(pg_temp.codes('C5'), 'conversation:c1=reply_required', 'C5 thanks closes only itself');
select pg_temp.def('C6', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-3,'{"has_question":true}'),
  pg_temp.msg_in('m2','c1',-2,'{"has_question":true}'), pg_temp.msg_out('o1','c1',-1,'{"origin":"crm","seen_ids":["m1"]}'));
select is(pg_temp.ob('C6','reply_required')->'message_ids', '["m2"]', 'C6 only seen messages close');
select pg_temp.def('C7', pg_temp.conv('c1'), pg_temp.msg_out('o1','c1',-2),
  pg_temp.msg_in('m1','c1',-3, jsonb_build_object('received_at', pg_temp.t(-1), 'has_question', true)));
select is(pg_temp.codes('C7'), 'conversation:c1=reply_required', 'C7 late arrival stays open');
select pg_temp.def('C8', pg_temp.prj('p1'), pg_temp.conv('c1','k1'), pg_temp.sess('s1','p1',100,'{"status":"proposed"}'),
  pg_temp.msg_out('o1','c1',-3,'{"has_question":true}'), pg_temp.msg_in('m1','c1',-2,'{"bare_agreement":true,"short_ack":true}'));
select is(pg_temp.codes('C8'), 'project:p1=message_unclear+date_unconfirmed', 'C8 "perfect" neither closes nor books');
select pg_temp.def('C9', pg_temp.prj('p1'), pg_temp.conv('c1','k1'), pg_temp.sess('s1','p1',100),
  pg_temp.dep('d1','p1','requested'), pg_temp.msg_in('m1','c1',-1,'{"has_question":true}'),
  pg_temp.ovr('snooze','project','p1',1,-20,'{"target_rule":"deposit_due_soon","target_id":"d1","until_date":"2030-01-12"}'));
select is(pg_temp.codes('C9'), 'project:p1=reply_required+snoozed', 'C9 the deposit stays snoozed, the question is primary');
select pg_temp.def('C10', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-3,'{"has_question":true}'), pg_temp.msg_out('o1','c1',-2));
select is(pg_temp.codes('C10'), 'enquiry:e1=answer_unproven', 'C10 a provider-app reply proves nothing');
select pg_temp.def('C11', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-3,'{"has_question":true}'),
  pg_temp.msg_out('o1','c1',-2), pg_temp.ovr('attest_answered','enquiry','e1',1,-1,'{"message_ids":["m1"]}'),
  pg_temp.turn('t1','c1','client',-1,'m1'));
select is(pg_temp.codes('C11'), 'enquiry:e1=awaiting_client', 'C11 attested with client next');
select pg_temp.def('C12', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-4,'{"has_question":true}'),
  pg_temp.msg_in('m2','c1',-3,'{"has_question":true}'), pg_temp.msg_out('o1','c1',-2),
  pg_temp.ovr('attest_answered','conversation','c1',1,-1,'{"message_ids":["m1"]}'));
select is(pg_temp.ob('C12','answer_unproven')->'message_ids', '["m2"]', 'C12 the other stays unproven');
select pg_temp.def('C13', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-3,'{"has_question":true}'), pg_temp.msg_out('o1','c1',-2,'{"origin":"crm"}'));
select is(pg_temp.codes('C13'), 'conversation:c1=answer_unproven', 'C13 CRM reply without a seen record');
select pg_temp.def('C14', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-9000), pg_temp.msg_in('m2','c1',-8000), pg_temp.msg_out('o1','c1',-7000));
select is((pg_temp.row1('C14')->>'block') || ' ' || (pg_temp.ob('C14','answer_unproven')->>'message_count') || ' ' ||
  ((pg_temp.ob('C14','answer_unproven')->>'oldest_at')::timestamptz = pg_temp.t(-9000))::text,
  'to_confirm 2 true', 'C14 one To confirm item with count and oldest date');
select pg_temp.def('C15', pg_temp.conv('c1','k1'), pg_temp.conv('c2','k1','{"channel":"instagram"}'),
  pg_temp.msg_in('m1','c1',-3,'{"has_question":true}'), pg_temp.msg_out('o1','c2',-2,'{"channel":"instagram"}'));
select is(pg_temp.ob('C15','answer_unproven')->'message_ids', '["m1"]', 'C15 reply in another channel');
select pg_temp.def('C16', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-4), pg_temp.msg_in('m2','c1',-1,'{"has_question":true}'),
  pg_temp.ovr('attest_answered','conversation','c1',1,-2,'{"message_ids":["m1"]}'));
select is(pg_temp.ob('C16','reply_required')->>'basis_id', 'm2', 'C16 attestation does not cover a newer message');
select pg_temp.def('C17', pg_temp.conv('c1','k1','{"channel":"gmail"}'), pg_temp.msg_out('o1','c1',-2));
select is(pg_temp.codes('C17') || ' ' || coalesce(pg_temp.ob('C17','answer_unproven')->>'message_count','unknown'),
  'gmail:k1=answer_unproven unknown', 'C17 outbound Gmail snapshot, count unknown');

select pg_temp.def('D1', pg_temp.prj('p1'), pg_temp.dep('d1','p1','requested'), pg_temp.agree('p1'));
select is(pg_temp.codes('D1'), 'project:p1=deposit_requested', 'D1 await deposit');
select pg_temp.def('D2', pg_temp.prj('p1'), pg_temp.dep('d1','p1','requested'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-1));
select is(pg_temp.codes('D2'), 'project:p1=message_unclear+agreement_unproven+deposit_requested', 'D2 "I paid" changes no payment fact');
select pg_temp.def('D3', pg_temp.prj('p1'), pg_temp.dep('d1','p1','requested'), pg_temp.fact('bank_matches','b1',
  jsonb_build_object('project_id','p1','status','pending','at',pg_temp.t(-1))), pg_temp.agree('p1'));
select is(pg_temp.codes('D3'), 'project:p1=payment_unconfirmed+deposit_requested', 'D3 bank match is not "paid"');
select pg_temp.def('D4', pg_temp.prj('p1'), pg_temp.dep('d1','p1','requested'), pg_temp.rcpt('rc1','p1'));
select is(pg_temp.codes('D4'), 'project:p1=deposit_paid_unbooked', 'D4 receipt for this project, nothing booked');
select pg_temp.def('D5', pg_temp.prj('p1'), pg_temp.dep('d1','p1','not_required'), pg_temp.agree('p1'));
select is(pg_temp.ob('D5','deposit_not_requested')->>'ready_for', 'deposit', 'D5 ready for a deposit');
select pg_temp.def('D6', pg_temp.prj('p1'), pg_temp.dep('d1','p1','not_required','{"amount":0}'), pg_temp.agree('p1'));
select is(pg_temp.codes('D6'), 'project:p1=deposit_waived_unbooked', 'D6 waived: book, never ask for a deposit');
select pg_temp.def('D7', pg_temp.prj('p1'), pg_temp.dep('d1','p1','forfeited'), pg_temp.agree('p1'));
select is(pg_temp.codes('D7'), 'project:p1=deposit_reversed', 'D7 reversed deposit needs review');
insert into pg_temp.na_case select 'D8', jsonb_set(facts, '{artists,0,finance_access}', 'false') from pg_temp.na_case where name = 'D3';
select is(pg_temp.codes('D8') || ' ' || (pg_temp.r('D8')->'units'->0->>'restricted'), 'project:p1=no_rule true',
  'D8 finance rows omitted, restricted flag only');
select pg_temp.def('D9', pg_temp.prj('p1'), pg_temp.sess('s1','p1',100), pg_temp.dep('d1','p1','paid'), pg_temp.rcpt('rc1','p1'));
select is(pg_temp.codes('D9'), 'project:p1=visit_booked', 'D9 await the visit');
select pg_temp.def('D10', pg_temp.prj('p1'), pg_temp.dep('d1','p1','not_required'), pg_temp.enq('e2','k2','accepted'),
  pg_temp.prj('p3','k3'), pg_temp.dep('d3','p3','not_required','{"amount":0}'));
select is(pg_temp.codes('D10'), 'enquiry:e2=agreement_unproven; project:p1=agreement_unproven; project:p3=agreement_unproven',
  'D10 existence or "accepted" is not agreement');
select pg_temp.def('D11', pg_temp.prj('p1','k1','{"price_version":"p2"}'), pg_temp.dep('d1','p1','not_required'), pg_temp.agree('p1'));
select is(pg_temp.codes('D11'), 'project:p1=agreement_unproven', 'D11 price changed');
select pg_temp.def('D12', pg_temp.prj('p1'), pg_temp.dep('d1','p1','paid'), pg_temp.agree('p1'));
select is(pg_temp.codes('D12'), 'project:p1=agreement_unproven', 'D12 paid flag without a receipt');
select pg_temp.def('D13', pg_temp.prj('p1'), pg_temp.prj('p2'), pg_temp.dep('d1','p1','not_required'),
  pg_temp.dep('d2','p2','not_required'), pg_temp.agree('p1'));
select is(pg_temp.codes('D13'), 'project:p1=deposit_not_requested; project:p2=agreement_unproven', 'D13 only A is ready');
select pg_temp.def('D14', pg_temp.prj('p1'), pg_temp.dep('d1','p1','not_required'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-1));
select is(pg_temp.codes('D14'), 'project:p1=message_unclear+agreement_unproven', 'D14 "yes let''s do it" is no agreement');

select pg_temp.def('E1', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-30));
select is(pg_temp.codes('E1'), 'enquiry:e1=message_unclear', 'E1 a promise is not parsed');
select pg_temp.def('E2', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-30),
  pg_temp.ovr('wait_until','enquiry','e1',1,-20,'{"target_rule":"message_unclear","target_id":"m1","until_date":"2030-02-01"}'));
select is(pg_temp.ob('E2','waiting')->>'state', 'client_turn', 'E2 operator sets the wait');
select pg_temp.def('E3', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-1));
select is(pg_temp.codes('E3'), 'enquiry:e1=next_step_unknown', 'E3 studio promise without a record is not "await client"');
select pg_temp.def('E4', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-30),
  pg_temp.ovr('no_contact','enquiry','e1',1,-20,'{"target_rule":"message_unclear","target_id":"m1"}'));
select is(pg_temp.ob('E4','waiting')->>'due_at', null, 'E4 no_contact has no date and no silence age');
select pg_temp.def('E5', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-1), pg_temp.turn('t1','c1','studio',-1,'o1'));
select is(pg_temp.codes('E5'), 'enquiry:e1=studio_owes', 'E5 recorded studio promise stays a studio obligation');
select pg_temp.def('E6', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-1),
  pg_temp.fact('follow_ups','f1', jsonb_build_object('enquiry_id','e1','status','open','due_at',pg_temp.t(48))));
select is(pg_temp.codes('E6'), 'enquiry:e1=follow_up_planned', 'E6 planned follow-up');
select is((select crm_private.na_resolve(facts, pg_temp.t(49))->'units'->0->'primary'->>'rule_code' from pg_temp.na_case where name='E6'),
  'follow_up_due', 'E6 then due');

select pg_temp.def('F1', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-600), pg_temp.turn('t1','c1','client',-600,'o1'));
select is((select string_agg(coalesce(crm_private.na_resolve(facts, pg_temp.t(h))->'units'->0->'primary'->>'silence_stage','-')
  || ':' || (crm_private.na_resolve(facts, pg_temp.t(h))->'units'->0->'primary'->>'rule_code'), ' ' order by h)
  from pg_temp.na_case, unnest(array[-599,-400,0]) h where name='F1'),
  '-:awaiting_client due:awaiting_client cold:awaiting_client', 'F1 silence is an age, not a new item');
select pg_temp.def('F2', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-300),
  pg_temp.ovr('wait_until','conversation','c1',1,-200,'{"target_rule":"reply_required","target_id":"m1","until_date":"2030-01-09"}'));
select is(pg_temp.codes('F2'), 'conversation:c1=wait_elapsed', 'F2 one wait_elapsed');
select pg_temp.def('F3', pg_temp.enq('e1'), pg_temp.conv('c1','k1','{"channel":"gmail","source_state":"stale"}'),
  pg_temp.msg_out('o1','c1',-600), pg_temp.turn('t1','c1','client',-600,'o1'));
select ok(pg_temp.has('F3','source_stale') and not pg_temp.has('F3','awaiting_client'), 'F3 stale source is not silence');

select pg_temp.def('G1', pg_temp.enq('e2'), pg_temp.prj('pA'), pg_temp.dep('d1','pA','requested'), pg_temp.rcpt('rc1','pA'),
  pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-1,'{"has_question":true}'),
  pg_temp.ovr('bind_unit','enquiry','e2',1,-5,'{"conversation_id":"c1"}'));
select is(pg_temp.codes('G1'), 'enquiry:e2=reply_required; project:pA=deposit_paid_unbooked', 'G1 two units');
select is((pg_temp.row1('G1')->>'primary_rule') || ' +' || (pg_temp.row1('G1')->>'more'), 'reply_required +1', 'G1 row shows reply +1');
select pg_temp.def('G2', pg_temp.prj('pA'), pg_temp.prj('pB'),
  pg_temp.fact('follow_ups','f1', jsonb_build_object('project_id','pA','status','open','due_at',pg_temp.t(48))),
  pg_temp.sess('s1','pB',-100,'{"status":"completed","outcome":"attended","next_needed":true}'));
select ok(pg_temp.has('G2','next_session_missing'), 'G2 follow-up on A does not mask B');
select pg_temp.def('G3', pg_temp.prj('pA'), pg_temp.prj('pB'),
  pg_temp.fact('follow_ups','f1', jsonb_build_object('client_id','k1','status','open','due_at',pg_temp.t(-1))));
select is(pg_temp.codes('G3'), 'client:k1=follow_up_due; project:pA=agreement_unproven; project:pB=agreement_unproven',
  'G3 client follow-up is its own obligation');
select pg_temp.def('G4', pg_temp.prj('pA'), pg_temp.prj('pB'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-1,'{"has_question":true}'));
select ok(pg_temp.r('G4')->'units' @> '[{"unit_key":"conversation:c1","candidates":["project:pA","project:pB"]}]'
  and pg_temp.has('G4','message_unclear'), 'G4 ambiguous target lists both candidates');
select pg_temp.def('G5', pg_temp.enq('e1'), pg_temp.prj('p1','k1','{"enquiry_id":"e1"}'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-30),
  pg_temp.ovr('wait_until','enquiry','e1',1,-20,'{"target_rule":"message_unclear","target_id":"m1","until_date":"2030-02-01"}'));
select is(pg_temp.codes('G5'), 'enquiry:e1=agreement_unproven+waiting', 'G5 conversion keeps the unit key and override');
select pg_temp.def('G6', pg_temp.enq('e1','k1','closed'), pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-1));
select is(pg_temp.codes('G6'), 'conversation:c1=message_unclear; enquiry:e1=closed', 'G6 closed enquiry stays closed');

select pg_temp.def('H1', pg_temp.art('B','{"timezone":"Pacific/Auckland"}'), pg_temp.prj('p1'), pg_temp.prj('p1','k1','{"artist_id":"B"}'),
  pg_temp.ovr('snooze','project','p1',1,-20,'{"target_rule":"agreement_unproven","target_id":"p1","until_date":"2030-03-31"}'),
  pg_temp.ovr('snooze','project','p1',1,-20,'{"artist_id":"B","target_rule":"agreement_unproven","target_id":"p1","until_date":"2030-03-31"}'));
select is(jsonb_array_length(pg_temp.r('H1')->'rows'), 2, 'H1 one row per artist');
select results_eq($$select (u->'primary'->>'due_at')::timestamptz from jsonb_array_elements(pg_temp.r('H1')->'units')
    with ordinality x(u,i) order by i$$,
  array[timestamptz '2030-03-31 00:00+00', timestamptz '2030-03-30 11:00+00'], 'H3 local midnight per artist, across DST');
select pg_temp.def('I4', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-30),
  pg_temp.ovr('wait_until','conversation','c1',1,-20,'{"target_rule":"reply_required","target_id":"m1","until_date":"2030-02-01"}'),
  pg_temp.ovr('revoke','conversation','c1',2,-10,'{"revokes_seq":1}'));
select is(pg_temp.codes('I4'), 'conversation:c1=reply_required', 'I4 revoke restores the computed answer');
-- I5: a title edit is not a fact, so it cannot end an override (C3 and G5 keep theirs).
insert into pg_temp.na_case select 'J1', facts || '{"model_verdicts":[{"id":"x","enquiry_state":"casual"}]}' from pg_temp.na_case where name='A4';
select is(pg_temp.r('J1'), pg_temp.r('A4'), 'J1/J2 model output is never read');
select pg_temp.def('J4', pg_temp.enq('e1'));
select is(pg_temp.codes('J4'), 'enquiry:e1=no_rule', 'J4 uncovered active unit');

-- Targeted cases beyond the matrix.
select pg_temp.def('promise_then_question', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-9),
  pg_temp.turn('t1','c1','studio',-9,'o1'), pg_temp.msg_in('m1','c1',-1,'{"has_question":true}'));
select is(pg_temp.codes('promise_then_question'), 'enquiry:e1=reply_required+studio_owes',
  'a new question never drops the studio promise');
select pg_temp.def('wait_then_question', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-9),
  pg_temp.turn('t1','c1','client',-9,'o1'), pg_temp.msg_in('m1','c1',-1,'{"has_question":true}'));
select is(pg_temp.codes('wait_then_question'), 'enquiry:e1=reply_required', 'a new question ends a client wait');
select pg_temp.def('turn_revoked', pg_temp.enq('e1'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-9),
  pg_temp.fact('turns','t1', jsonb_build_object('conversation_id','c1','turn','client','at',pg_temp.t(-8),
    'last_message_id','o1','override_seq',1)),
  pg_temp.ovr('revoke','enquiry','e1',2,-1,'{"revokes_seq":1}'));
select is(pg_temp.codes('turn_revoked'), 'enquiry:e1=next_step_unknown', 'a revoked turn record counts for nothing');
select pg_temp.def('paid_flag_accepted', pg_temp.prj('p1'), pg_temp.dep('d1','p1','paid'),
  pg_temp.sess('s1','p1',100,'{"status":"proposed","accepted_version":"v1"}'));
select ok(not pg_temp.has('paid_flag_accepted','booking_accepted'), 'a paid flag without a receipt is not booking evidence');
select pg_temp.def('bind_ended', pg_temp.prj('p1'), pg_temp.prj('p2','k1', jsonb_build_object('activated_at', pg_temp.t(-2))),
  pg_temp.conv('c1','k1'), pg_temp.msg_in('m1','c1',-1),
  pg_temp.ovr('bind_unit','project','p1',1,-20,'{"conversation_id":"c1"}'));
select ok(pg_temp.has('bind_ended','message_unclear') and pg_temp.r('bind_ended')->'units' @> '[{"unit_key":"conversation:c1"}]',
  'a binding ends when another unit becomes active');

-- Exact original target: rebinding the conversation from account A to B.
select pg_temp.def('rebind_b_reaction', pg_temp.conv('c1', null, '{"integration_key":"int-2","provider_account":"acc-2"}'),
  pg_temp.msg_in('m1','c1',-2,'{"no_reply_needed":true}'),
  pg_temp.react('r1','m1','{"integration_key":"int-2","provider_account":"acc-2"}'));
select is(pg_temp.codes('rebind_b_reaction') || ' ' || (pg_temp.ob('rebind_b_reaction','reply_required')->>'provider_account')
  || ' ' || (pg_temp.ob('rebind_b_reaction','reply_required')->>'missing'),
  'conversation:c1=reply_required acc-1 ["account_binding"]', 'a B reaction never closes the A target');
select pg_temp.def('rebind_seen', pg_temp.conv('c1', null, '{"provider_account":"acc-2"}'),
  pg_temp.msg_in('m1','c1',-2,'{"has_question":true}'),
  pg_temp.msg_out('o1','c1',-1,'{"origin":"crm","provider_account":"acc-2","seen_ids":["m1"]}'));
select is(pg_temp.codes('rebind_seen'), 'conversation:c1=reply_required', 'a B reply record never closes the A target');
select pg_temp.def('no_account', pg_temp.conv('c1'), pg_temp.msg_in('m1','c1',-2,'{"no_reply_needed":true,"provider_account":null}'),
  pg_temp.react('r1','m1'));
select is(pg_temp.codes('no_account'), 'conversation:c1=reply_required', 'a missing account stays open');

-- Routine closure needs the same positive binding, on the message and on the studio message before it.
select pg_temp.def('rebind_agreement',
  pg_temp.conv('c1', null, '{"integration_key":"int-2","provider_account":"acc-2"}'),
  pg_temp.conv('c2', null, '{"integration_key":"int-2","provider_account":"acc-2"}'),
  pg_temp.msg_out('o1','c1',-3),  -- sent on A
  pg_temp.msg_in('m1','c1',-2,'{"bare_agreement":true,"short_ack":true,"integration_key":"int-2","provider_account":"acc-2"}'),
  pg_temp.msg_out('o2','c2',-3,'{"integration_key":"int-2","provider_account":"acc-2"}'),  -- control: all on B
  pg_temp.msg_in('m2','c2',-2,'{"bare_agreement":true,"short_ack":true,"integration_key":"int-2","provider_account":"acc-2"}'));
select is(pg_temp.codes('rebind_agreement'), 'conversation:c1=message_unclear; conversation:c2=closed',
  'an agreement answering a studio message on the old account stays open');
select pg_temp.def('unbound_closing', pg_temp.conv('c1'),
  pg_temp.msg_in('m1','c1',-2,'{"closing":true,"provider_account":null}'));
select is(pg_temp.codes('unbound_closing') || ' ' || (pg_temp.ob('unbound_closing','reply_required')->>'missing'),
  'conversation:c1=reply_required ["account_binding"]', 'a closing with no account identity stays open');

-- A reference to another client, to nothing, or to two things is refused.
create function pg_temp.refused(variadic parts jsonb[]) returns text language plpgsql as $$
begin
  perform crm_private.na_resolve(pg_temp.fx(variadic parts || pg_temp.art() || pg_temp.conv('c1','k1')
    || pg_temp.conv('c2','k2') || pg_temp.enq('e2','k2') || pg_temp.msg_in('m2','c2',-3)), pg_temp.t(0));
  return 'accepted';
exception when raise_exception then return sqlerrm;
end $$;
select is(pg_temp.refused(pg_temp.msg_out('o1','c1',-1,'{"origin":"crm","seen_ids":["m2"]}')),
  'cross-client reference', 'seen_ids: another client''s message');
select is(pg_temp.refused(pg_temp.msg_out('o1','c1',-1,'{"origin":"crm","seen_ids":["e2"]}')),
  'cross-client reference', 'seen_ids: another client''s enquiry');
select is(pg_temp.refused(pg_temp.msg_out('o1','c1',-1,'{"origin":"crm","seen_ids":["nothing"]}')),
  'unresolved target identity', 'seen_ids: unknown target');
select is(pg_temp.refused(pg_temp.ovr('attest_answered','conversation','c1',1,-1,'{"message_ids":["m2"]}')),
  'cross-client reference', 'attestation: another client''s message');
select is(pg_temp.refused(pg_temp.one('settlements', '{"artist_id":"A","id":"x","message_id":"m2","enquiry_id":"e1"}'),
  pg_temp.enq('e1','k1')), 'cross-client reference', 'settlement: another client''s message');
select is(pg_temp.refused(pg_temp.enq('m2','k2'), pg_temp.ovr('attest_answered','conversation','c2',1,-1,'{"message_ids":["m2"]}')),
  'ambiguous target identity', 'an id naming two targets is refused');
-- Same client, but not the unit or conversation the message is on: stays open.
select pg_temp.def('wrong_unit', pg_temp.enq('e1'), pg_temp.enq('e3','k1','closed'), pg_temp.conv('c1','k1'),
  pg_temp.msg_in('m1','c1',-2), pg_temp.ovr('attest_answered','enquiry','e3',1,-1,'{"message_ids":["m1"]}'));
select ok(pg_temp.has('wrong_unit','message_unclear'), 'attestation on another unit of the client closes nothing');

-- ---------------------------------------------------------------------------
-- Every rule: one fixture where it fires and one near miss where it does not.
-- ---------------------------------------------------------------------------
select pg_temp.def('reschedule', pg_temp.prj('p1'), pg_temp.sess('s1','p1',100,'{"reschedule_version":"v1"}'));
select pg_temp.def('reschedule_old', pg_temp.prj('p1'), pg_temp.sess('s1','p1',100,'{"reschedule_version":"v0"}'));
select pg_temp.def('email_failed', pg_temp.enq('e1'), pg_temp.fact('emails','y1','{"enquiry_id":"e1","status":"failed"}'));
select pg_temp.def('email_draft', pg_temp.enq('e1'), pg_temp.fact('emails','y1','{"enquiry_id":"e1","status":"draft"}'));
select pg_temp.def('email_sent', pg_temp.enq('e1'), pg_temp.fact('emails','y1','{"enquiry_id":"e1","status":"sent"}'));
select pg_temp.def('visit_past', pg_temp.prj('p1'), pg_temp.sess('s1','p1',-100));
select pg_temp.def('booking_ok', pg_temp.prj('p1'), pg_temp.dep('d1','p1','paid'), pg_temp.rcpt('rc1','p1'),
  pg_temp.sess('s1','p1',100,'{"status":"proposed","accepted_version":"v1"}'));
select pg_temp.def('booking_old', pg_temp.prj('p1'), pg_temp.dep('d1','p1','paid'), pg_temp.rcpt('rc1','p1'),
  pg_temp.sess('s1','p1',100,'{"status":"proposed","accepted_version":"v0","sent_version":"v1"}'));
select pg_temp.def('date_unsent', pg_temp.prj('p1'), pg_temp.sess('s1','p1',100,'{"status":"proposed"}'));
select pg_temp.def('due_soon', pg_temp.prj('p1'), pg_temp.sess('s1','p1',100), pg_temp.dep('d1','p1','requested'));
select pg_temp.def('first_new', pg_temp.enq('e1','k1','new'));
select pg_temp.def('first_answered', pg_temp.enq('e1','k1','new'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-1));
select pg_temp.def('first_seen', pg_temp.enq('e1','k1','new'), pg_temp.conv('c1','k1'),
  pg_temp.msg_out('o1','c1',-1,'{"origin":"crm","seen_ids":["e1"]}'));
select pg_temp.def('conflict', pg_temp.prj('p1'), pg_temp.dep('d1','p1','refunded'), pg_temp.rcpt('rc1','p1'));
select pg_temp.def('rebook', pg_temp.prj('p1'), pg_temp.sess('s1','p1',-100,'{"status":"no_show"}'));
select pg_temp.def('intake', pg_temp.enq('e1','k1','quote_sent','{"intake_complete":false}'));
select pg_temp.def('held', pg_temp.prj('p1','k1','{"status":"on_hold"}'));
select pg_temp.def('status_wait', pg_temp.enq('e1','k1','waiting_for_client'));

with cases(rule, yes, no) as (values
  ('reschedule_requested','reschedule','reschedule_old'), ('reply_required','A1','A5'),
  ('message_unclear','B6','C5'), ('personal_new_signal','A4','A5'),
  ('email_failed','email_failed','email_sent'), ('email_draft','email_draft','email_sent'),
  ('visit_outcome','visit_past','D9'), ('payment_unconfirmed','D3','D1'),
  ('booking_accepted','booking_ok','booking_old'), ('date_unconfirmed','date_unsent','booking_ok'),
  ('deposit_due_soon','due_soon','D1'), ('deposit_reversed','D7','D1'),
  ('deposit_paid_unbooked','D4','D9'), ('deposit_not_requested','D5','D11'),
  ('deposit_waived_unbooked','D6','D10'), ('first_reply','first_new','first_seen'),
  ('agreement_unproven','D10','D5'), ('facts_conflict','conflict','D4'),
  ('source_stale','F3','E3'), ('answer_unproven','C10','C6'),
  ('next_session_missing','G2','rebook'), ('rebooking_unclear','rebook','D9'),
  ('follow_up_due','G3','E6'), ('studio_owes','E5','E3'),
  ('wait_elapsed','F2','E2'), ('follow_up_planned','E6','G3'),
  ('deposit_requested','D1','D4'), ('awaiting_intake','intake','first_new'),
  ('awaiting_client','status_wait','E3'), ('next_step_unknown','E3','E5'),
  ('visit_booked','D9','C8'), ('on_hold','held','D13'),
  ('snoozed','C9','due_soon'), ('waiting','E2','I4'),
  ('closed','G6','A3'), ('no_rule','J4','E3'))
select is((select count(*)::int from cases), (select count(*)::int from crm_private.na_rules()), 'every rule code has a case pair')
union all
select ok(pg_temp.has(yes, rule) and not pg_temp.has(no, rule), rule || ': fires on ' || yes || ', not on ' || no) from cases;
select ok(pg_temp.has('first_answered','answer_unproven') and not pg_temp.has('first_answered','first_reply'),
  'a later reply replaces first_reply with answer_unproven');
-- "reviewing" is set by any outbound contact (F5), so it cannot settle the form.
select pg_temp.def('reviewing', pg_temp.enq('e1','k1','reviewing'), pg_temp.conv('c1','k1'), pg_temp.msg_out('o1','c1',-1));
select is(pg_temp.codes('reviewing'), 'enquiry:e1=answer_unproven', 'contact alone does not prove the form was answered');

-- ---------------------------------------------------------------------------
-- Provenance, refusals, permutations and evidence removal.
-- ---------------------------------------------------------------------------
select is(pg_temp.ob('A1','reply_required') - 'at' - 'basis_at' - 'oldest_at', '{"artist_id":"A","unit_kind":"conversation",
  "unit_id":"c1","client_id":null,"rank":20,"rule_code":"reply_required","state":"artist_turn","ready_for":null,
  "action":"Reply","due_at":null,"basis_kind":"message","basis_id":"m1","basis_version":null,"integration_key":"int-1",
  "provider_account":"acc-1","evidence":"provider","message_ids":["m1"],"message_count":1,"silence_stage":null,
  "missing":null}'::jsonb, 'obligation carries exact provenance and no message text or amount');
select throws_ok($$select crm_private.na_resolve('{"sessions":[{"artist_id":"B","id":"s","project_id":"p1"}],
  "projects":[{"artist_id":"A","id":"p1"}]}', now())$$, 'unresolved target identity', 'another artist''s project is not a target');
select throws_ok($$select crm_private.na_resolve('{"messages":[{"artist_id":"A","id":"m","body":"x"}]}', now())$$,
  'unknown field messages.body', 'free text is not an input');
select throws_ok($$select crm_private.na_resolve('{"receipts":[{"artist_id":"A","id":"r"},{"artist_id":"A","id":"r"}]}', now())$$,
  'duplicate identity in receipts', 'duplicate identity is refused');

create function pg_temp.shuffle(f jsonb, seed int) returns jsonb language sql immutable as $$
  select jsonb_object_agg(k, (select jsonb_agg(x order by md5(x::text || seed)) from jsonb_array_elements(v) x))
  from jsonb_each(f) e(k, v) $$;
select is((select string_agg(distinct name, ',') from pg_temp.na_case, generate_series(1,3) seed
  where crm_private.na_resolve(pg_temp.shuffle(facts, seed), pg_temp.t(0)) is distinct from crm_private.na_resolve(facts, pg_temp.t(0))),
  null, 'J3 input order never changes the output or decision_version');

-- Every fixture, with one piece of evidence removed at a time: no open message
-- may disappear and no new ready obligation may appear.
create function pg_temp.open_ids(r jsonb) returns setof text language sql immutable as $$
  select distinct (u->>'artist_id') || '/' || m from jsonb_array_elements(r->'units') u,
    jsonb_array_elements(u->'obligations') o,
    jsonb_array_elements_text(case when jsonb_typeof(o->'message_ids') = 'array' then o->'message_ids' else '[]' end) m $$;
create function pg_temp.ready(r jsonb) returns setof text language sql immutable as $$
  select concat_ws('/', u->>'artist_id', u->>'unit_key', o->>'rule_code') from jsonb_array_elements(r->'units') u,
    jsonb_array_elements(u->'obligations') o where o->>'state' = 'ready' $$;
create temp table na_variant on commit drop as
-- Deposit rows are current state, not proof: a receipt stands without them (ADR),
-- so only their fields are removed here.
with whole(coll) as (values ('reactions'),('acknowledgements'),('settlements'),('receipts'),('turns'),('overrides')),
field(coll, key) as (
  select 'messages', unnest(array['at','received_at','sent_at','content','has_question','closing','short_ack',
    'bare_agreement','no_reply_needed','origin','delivery','seen_ids','integration_key',
    'provider_account','channel'])
  union all select 'sessions', unnest(array['status','starts_at','version','accepted_version','sent_version','changed_at'])
  union all select 'projects', unnest(array['status_changed_at','scope_version','price_version','activated_at'])
  union all select 'enquiries', unnest(array['status_changed_at','received_at','intake_complete'])
  union all select 'deposits', unnest(array['status','version','changed_at'])
  union all select 'receipts', unnest(array['status','at'])
  union all select 'reactions', unnest(array['integration_key','actor','provider_account','channel','conversation_id'])
  union all select 'turns', unnest(array['at','last_message_id','override_seq'])
  union all select 'overrides', unnest(array['author_role','scope_version','price_version','deposit_version','message_ids'])
  union all select 'conversations', 'source_state')
select c.name, w.coll || '[' || i || ']' as removed, c.facts before,
  jsonb_set(c.facts, array[w.coll], (c.facts->w.coll) - (i - 1)::int) after
from pg_temp.na_case c join whole w on c.facts ? w.coll,
  jsonb_array_elements(c.facts->w.coll) with ordinality x(e, i)
-- a revoke is a decision being withdrawn, not evidence
where e->>'kind' is distinct from 'revoke'
union all
select c.name, f.coll || '[' || i || '].' || f.key, c.facts,
  jsonb_set(c.facts, array[f.coll, (i - 1)::text], e - f.key)
from pg_temp.na_case c join field f on c.facts ? f.coll,
  jsonb_array_elements(c.facts->f.coll) with ordinality x(e, i)
where e ? f.key;
create temp table na_outcome on commit drop as
select name, removed, crm_private.na_resolve(before, pg_temp.t(0)) a, crm_private.na_resolve(after, pg_temp.t(0)) b
from pg_temp.na_variant;
select ok((select count(*) from pg_temp.na_outcome) > 500, 'the removal sweep is not empty');
select is((select string_agg(distinct name || ' ' || removed, '; ') from pg_temp.na_outcome
  where exists (select pg_temp.open_ids(a) except select pg_temp.open_ids(b))), null,
  'removing evidence never closes a message');
select is((select string_agg(distinct name || ' ' || removed, '; ') from pg_temp.na_outcome
  where exists (select pg_temp.ready(b) except select pg_temp.ready(a))), null,
  'removing evidence never creates readiness');

-- ---------------------------------------------------------------------------
-- S2: typed read-only evidence adapter over the real schema. Unmounted: it lives
-- in pg_temp, runs as its caller and is exercised on synthetic rows only.
-- Contract: specs/next-action-authority/s2-adapter.md
-- ---------------------------------------------------------------------------
create function pg_temp.na_evidence(p_artist_id uuid, p_now timestamptz)
returns jsonb language plpgsql stable as $$
declare v_finance boolean; v_facts jsonb; v_unresolved jsonb;
begin
  if auth.uid() is null or not coalesce(public.can_access_artist(p_artist_id), false) then
    raise exception 'artist access required' using errcode = '42501';
  end if;
  v_finance := coalesce(public.can_view_artist_finance(p_artist_id), false);

  with
  art as (select id, timezone from public.artists where id = p_artist_id),
  e as (select * from public.enquiries where artist_id = p_artist_id),
  -- a project keeps its enquiry only when the pair is unique and agrees on the client
  p as (select p.*, case when e.client_id = p.client_id
          and count(*) over (partition by p.enquiry_id) = 1 then e.id end link,
        case when p.enquiry_id is null then null
             when e.id is null or e.client_id <> p.client_id then 'enquiry_mismatch'
             when count(*) over (partition by p.enquiry_id) > 1 then 'enquiry_has_several_projects' end problem
      from public.projects p left join e on e.id = p.enquiry_id where p.artist_id = p_artist_id),
  -- a record that names a project or enquiry is placed only when every name it
  -- carries is this artist's, this client's and the same unit
  ref as (select x.kind, x.id, case
        when x.project_id is null and x.enquiry_id is null then
          case when x.kind = 'session' or x.client_id is null then 'no_unit'
               when not exists (select 1 from (
                   select client_id from e union all select client_id from p
                   union all select client_id from public.sessions where artist_id = p_artist_id
                   union all select client_id from public.communication_conversations where artist_id = p_artist_id
                 ) known where known.client_id = x.client_id) then 'client_unproven' end
        when x.project_id is not null and (p.id is null or x.client_id <> p.client_id) then 'target_mismatch'
        when x.enquiry_id is not null and (e.id is null or x.client_id <> e.client_id) then 'target_mismatch'
        when x.project_id is not null and x.enquiry_id is not null and p.link is distinct from e.id
          then 'conflicting_targets' end problem
      from (select 'session' kind, id, project_id, enquiry_id, client_id from public.sessions
              where artist_id = p_artist_id
            union all select 'follow_up', id, project_id, enquiry_id, client_id from public.follow_ups
              where artist_id = p_artist_id and status = 'open'
            union all select 'email', id, project_id, enquiry_id, client_id from public.email_messages
              where artist_id = p_artist_id and status in ('failed','draft')) x
      left join p on p.id = x.project_id left join e on e.id = x.enquiry_id),
  s as (select s.*, r.problem from public.sessions s join ref r on r.kind = 'session' and r.id = s.id),
  fu as (select f.*, r.problem from public.follow_ups f join ref r on r.kind = 'follow_up' and r.id = f.id),
  em as (select m.*, r.problem from public.email_messages m join ref r on r.kind = 'email' and r.id = m.id),
  c as (select * from public.communication_conversations where artist_id = p_artist_id),
  -- identity as recorded at receipt; NULL unless every recorded value still agrees
  m as (select m.id, m.conversation_id, m.direction::text direction, m.origin::text origin,
        m.status::text status, m.message_type, m.body, m.sent_at, m.created_at, c.client_id,
        case when m.direction = 'inbound' then m.provider_timestamp
             else coalesce(m.sent_at, m.provider_timestamp) end at,
        coalesce(m.provider_timestamp, m.created_at) marked_at,
        case when a.artist_id = m.artist_id and a.conversation_id = m.conversation_id
          and a.channel = m.channel::text and a.client_id is not distinct from c.client_id
          then a.integration_key end own_key,
        c.integration_key current_key
      from public.communication_messages m
      join c on c.id = m.conversation_id
      left join crm_private.communication_message_accounts a on a.message_id = m.id
      where m.artist_id = p_artist_id),
  -- only an operator's mark, and only when it can mean one message
  mk as (select m.id, (select k.reply_state from crm_private.client_reply_marks k
          where k.artist_id = p_artist_id and k.client_id = m.client_id and k.message_at = m.marked_at
            and k.source = 'operator' order by k.created_at desc, k.id desc limit 1) mark
      from m where m.direction = 'inbound' and 1 = (select count(*) from m x
        where x.direction = 'inbound' and x.client_id = m.client_id and x.marked_at = m.marked_at)),
  g as (select * from crm_private.gmail_client_email_activity
      where artist_id = p_artist_id and last_inbound_at is not null),
  -- the legacy Today acknowledgement is a timestamp on a conversation: it proves
  -- neither the provider account nor the message, so it closes nothing
  k as (select distinct k.entity_id id from public.attention_acknowledgements k
      join c on c.id = k.entity_id
      where k.artist_id = p_artist_id and k.item_kind = 'conversation_reply'),
  dep as (select p.id, p.deposit_status::text status, p.deposit_amount, p.updated_at from p
      where v_finance),
  rc as (select t.id, q.project_id, t.occurred_at,
        case when exists (select 1 from public.payment_transactions r where r.payment_request_id = q.id
          and r.status = 'succeeded' and r.transaction_type in ('refund','partial_refund','adjustment'))
          then 'refunded' else 'succeeded' end status
      from public.payment_transactions t
      join public.payment_requests q on q.id = t.payment_request_id and q.artist_id = t.artist_id
      join p on p.id = q.project_id and p.client_id = q.client_id
      where v_finance and t.artist_id = p_artist_id and q.purpose = 'deposit' and t.status = 'succeeded'
        and t.transaction_type in ('payment','manual_payment'))
  select jsonb_build_object(
    'artists', (select jsonb_agg(jsonb_build_object('id', id, 'timezone', timezone,
        'finance_access', v_finance)) from art),
    'enquiries', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'client_id', client_id, 'status', status,
        'intake_complete', case intake_state when 'complete' then true when 'pending' then false
          when 'files_pending' then false end,
        'created_at', created_at, 'received_at', created_at, 'status_changed_at', updated_at)) from e), '[]'),
    'projects', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'client_id', client_id, 'enquiry_id', link, 'status', status, 'activated_at', created_at,
        'status_changed_at', updated_at)) from p), '[]'),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', project_id, 'enquiry_id', case when project_id is null then enquiry_id end,
        'kind', case appointment_type when 'tattoo_session' then 'tattoo' when 'touch_up' then 'touch_up'
          else 'consultation' end,
        'status', status, 'starts_at', start_at, 'version', calendar_version::text,
        'accepted_version', case when client_response = 'attendance_confirmed'
          then client_response_calendar_version::text end,
        'reschedule_version', case when client_response = 'reschedule_requested'
          then client_response_calendar_version::text end,
        'changed_at', updated_at)) from s where problem is null), '[]'),
    'deposits', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', id, 'status', status, 'changed_at', updated_at,
        -- only "none", "waived" or "some": the figure never leaves the table
        'amount', case when deposit_amount is null then null when deposit_amount = 0 then 0 else 1 end))
        from dep), '[]'),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', project_id, 'status', status, 'at', occurred_at)) from rc), '[]'),
    'follow_ups', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', project_id, 'enquiry_id', case when project_id is null then enquiry_id end,
        'client_id', client_id, 'status', status, 'due_at', due_at)) from fu where problem is null), '[]'),
    'emails', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', project_id, 'enquiry_id', case when project_id is null then enquiry_id end,
        'client_id', client_id, 'status', status, 'at', coalesce(failed_at, created_at))) from em where problem is null), '[]'),
    'conversations', coalesce((select jsonb_agg(v) from (
        select jsonb_build_object('artist_id', p_artist_id, 'id', id, 'client_id', client_id,
          'channel', channel, 'integration_key', integration_key, 'not_crm_at', not_crm_at) v from c
        union all
        select jsonb_build_object('artist_id', p_artist_id, 'id', 'gmail:' || client_id,
          'client_id', client_id, 'channel', 'gmail') from g) q), '[]'),
    'messages', coalesce((select jsonb_agg(v) from (
        select jsonb_build_object('artist_id', p_artist_id, 'id', m.id,
          'conversation_id', m.conversation_id, 'direction', m.direction, 'at', m.at,
          'received_at', m.created_at, 'sent_at', m.sent_at,
          'content', case when m.message_type = 'reaction' then 'reaction'
            when m.message_type = 'text' then 'text' else m.message_type end,
          -- a missing question mark is not proof that nothing was asked
          'has_question', case when mk.mark = 'reply_required' or m.body ~ '[?¿؟]' then true
            when crm_private.is_closing_message(m.body) then false end,
          'closing', crm_private.is_closing_message(m.body),
          'short_ack', crm_private.is_short_reply_acknowledgement(m.body),
          'no_reply_needed', mk.mark = 'no_reply_needed',
          'origin', case when m.direction = 'outbound' then m.origin end,
          'delivery', case when m.direction = 'outbound' then
            case when m.status in ('sent','delivered','read') then 'accepted' else m.status end end,
          'integration_key', m.own_key,
          'channel', case when m.own_key is not null then c.channel::text end) v
        from m join c on c.id = m.conversation_id left join mk on mk.id = m.id
        union all
        select jsonb_build_object('artist_id', p_artist_id, 'id', 'gmail:' || client_id || ':in',
          'conversation_id', 'gmail:' || client_id, 'direction', 'inbound', 'at', last_inbound_at,
          'received_at', greatest(last_inbound_at, updated_at)) from g
        union all
        select jsonb_build_object('artist_id', p_artist_id, 'id', 'gmail:' || client_id || ':out',
          'conversation_id', 'gmail:' || client_id, 'direction', 'outbound', 'at', last_message_at,
          'received_at', updated_at, 'sent_at', last_message_at, 'origin', 'provider_app',
          'delivery', 'accepted') from g where last_direction = 'outbound') q), '[]'),
    'reactions', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', r.id,
        'message_id', t.id, 'actor', case when r.direction = 'outbound' then 'studio' else 'client' end,
        'integration_key', r.own_key, 'channel', case when r.own_key is not null then c.channel::text end,
        'conversation_id', r.conversation_id,
        'removed_at', (select min(x.created_at) from m x join crm_private.communication_reaction_targets gone
            on gone.message_id = x.id
          where x.conversation_id = r.conversation_id and x.direction = r.direction and gone.emoji is null
            and coalesce(gone.target_provider_message_id, rt.target_provider_message_id)
              = rt.target_provider_message_id and x.marked_at >= r.marked_at)))
        from m r
        join crm_private.communication_reaction_targets rt on rt.message_id = r.id and rt.emoji is not null
        join c on c.id = r.conversation_id
        join public.communication_messages t on t.conversation_id = r.conversation_id
          and t.artist_id = p_artist_id and t.provider_message_id = rt.target_provider_message_id), '[]')),
  coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'id', id, 'reason', problem)
      order by kind, id) from (
      select 'project' kind, id, problem from p where problem is not null
      union all select 'acknowledgement', id, 'target_unproven' from k
      union all select 'session', id, problem from s where problem is not null
      union all select 'follow_up', id, problem from fu where problem is not null
      union all select 'email', id, problem from em where problem is not null) q), '[]')
  into v_facts, v_unresolved;
  return jsonb_build_object('facts', v_facts, 'unresolved', v_unresolved);
end $$;

-- What a reader gets: the resolver's answer and every record it could not place.
create function pg_temp.na_queue(p_artist_id uuid, p_now timestamptz)
returns jsonb language sql stable as $$
  select crm_private.na_resolve(x.ev->'facts', p_now) || jsonb_build_object('unresolved', x.ev->'unresolved')
  from (select pg_temp.na_evidence(p_artist_id, p_now) ev) x
$$;

-- Synthetic rows, rolled back with everything else. The claims let the plain
-- PostgreSQL harness satisfy FORCE RLS for fixture setup, as in 050.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
create temp table s2 on commit drop as select
  'a1111111-1111-4111-8111-111111111111'::uuid a, 'a2222222-2222-4222-8222-222222222222'::uuid b,
  'f4250000-0000-4000-8000-000000000001'::uuid member, now() - interval '3 days' t0;
create function pg_temp.id(n int) returns uuid language sql immutable as
  $$ select ('f425' || lpad(n::text, 4, '0') || '-0000-4000-8000-000000000001')::uuid $$;
insert into auth.users (id, email) select member, 'na-member@example.test' from s2;
insert into public.profiles (id, email, display_name, role, is_active)
  select member, 'na-member@example.test', 'Synthetic', 'booking_manager', true from s2;
insert into public.artist_memberships (profile_id, artist_id, access_level, can_view_finance, is_active)
  select member, a, 'manager', false, true from s2;
insert into public.clients (id, full_name, email)
  select pg_temp.id(n), 'Synthetic ' || n, 'na-' || n || '@example.test' from generate_series(1, 6) n;
insert into public.communication_conversations (id, artist_id, channel, integration_key, external_contact_id, client_id, link_state)
  select pg_temp.id(10 + n), a, 'whatsapp', 'na-key-1', '4477009004' || n, pg_temp.id(n), 'linked'
  from s2, generate_series(1, 4) n;
-- conversation n belongs to client n; message times are relative to t0
create function pg_temp.say(n int, conv int, body text, h int, stamped boolean default true, received int default null)
returns void language plpgsql as $$
begin
  insert into public.communication_messages (id, conversation_id, artist_id, channel, direction, origin, status,
    message_type, body, provider_message_id, provider_timestamp, created_at)
  select pg_temp.id(n), pg_temp.id(10 + conv), a, 'whatsapp', 'inbound', 'contact', 'received', 'text', body,
    'wamid.synthetic' || n, t0 + make_interval(hours => h), t0 + make_interval(hours => coalesce(received, h))
  from s2;
  if stamped then
    insert into crm_private.communication_message_accounts (message_id, integration_key) values (pg_temp.id(n), 'na-key-1');
  end if;
end $$;
create function pg_temp.ack(conv int, h int) returns void language sql as $$
  insert into public.attention_acknowledgements (artist_id, item_kind, entity_id, observed_at)
  select a, 'conversation_reply', pg_temp.id(10 + conv), t0 + make_interval(hours => h) from s2 $$;
select pg_temp.say(101, 1, 'Can we move it?', 1);
select pg_temp.ack(1, 2);                                   -- same key: the account may still differ
select pg_temp.say(102, 2, 'Can we move it?', 1);
select pg_temp.ack(2, 2);
update public.communication_conversations set integration_key = 'na-key-2' where id = pg_temp.id(12);
select pg_temp.say(103, 3, 'Where do I park?', 1, true, 5);  -- sent before, arrived after
select pg_temp.say(104, 3, 'Is Friday fine?', 4);            -- new
select pg_temp.ack(3, 3);
select pg_temp.say(105, 4, 'Thank you so much!', 1, false);  -- no recorded identity

insert into public.projects (id, artist_id, client_id, title, status)
  select pg_temp.id(20 + n), a, pg_temp.id(n), 'Synthetic', 'on_hold' from s2, unnest(array[5, 3]) n;
insert into public.sessions (id, artist_id, client_id, appointment_type, status, start_at, end_at)
  select pg_temp.id(30), a, pg_temp.id(6), 'in_person_consultation', 'confirmed',
    date_trunc('day', now()) + interval '2 days 11 hours', date_trunc('day', now()) + interval '2 days 11 hours 30 minutes' from s2;
insert into public.follow_ups (id, artist_id, client_id, subject, due_at, status)
  select pg_temp.id(40), a, pg_temp.id(6), 'Synthetic', now() - interval '1 hour', 'open' from s2;
-- client 6 on client 5's project; then one client naming two different units
insert into public.follow_ups (id, artist_id, client_id, project_id, subject, due_at, status)
  select pg_temp.id(41), a, pg_temp.id(6), pg_temp.id(25), 'Synthetic', now() - interval '1 hour', 'open' from s2;
insert into public.enquiries (id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint,
    status, intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at)
  select pg_temp.id(60), pg_temp.id(6), a, 'PENDING', gen_random_uuid(), repeat(md5('na'), 2), 'quote_sent',
    'complete', 'Synthetic', 'na-6@example.test', '2026-08-05', now() from s2;
insert into public.projects (id, artist_id, client_id, title, status)
  select pg_temp.id(26), a, pg_temp.id(6), 'Synthetic', 'active' from s2;
insert into public.follow_ups (id, artist_id, client_id, enquiry_id, project_id, subject, due_at, status)
  select pg_temp.id(42), a, pg_temp.id(6), pg_temp.id(60), pg_temp.id(26), 'Synthetic',
    now() - interval '1 hour', 'open' from s2;
insert into public.email_messages (id, artist_id, client_id, project_id, to_email, subject, body, status)
  select pg_temp.id(51), a, pg_temp.id(6), pg_temp.id(25), 'na-6@example.test', 'Synthetic', 'Synthetic', 'draft'
  from s2;

select set_config('request.jwt.claims', '{}', true);
select throws_ok(format('select pg_temp.na_evidence(%L, now())', (select a from s2)),
  '42501', 'artist access required', 'S2 no session, no evidence');
select set_config('request.jwt.claims', jsonb_build_object('sub', member, 'role', 'authenticated')::text, true) from s2;
select throws_ok(format('select pg_temp.na_evidence(%L, now())', (select b from s2)),
  '42501', 'artist access required', 'S2 another artist is refused');

create temp table s2q on commit drop as select pg_temp.na_queue(a, now()) q, pg_temp.na_evidence(a, now()) ev from s2;
create function pg_temp.q(unit text) returns text language sql as $$
  select (select string_agg(o->>'rule_code', '+' order by i)
    from jsonb_array_elements(u->'obligations') with ordinality x(o, i))
  from s2q, jsonb_array_elements(q->'units') u where u->>'unit_key' = unit $$;
create function pg_temp.said(n int) returns boolean language sql as $$
  select exists (select 1 from s2q, jsonb_array_elements(q->'units') u, jsonb_array_elements(u->'obligations') o
    where o->'message_ids' ? pg_temp.id(n)::text or o->>'basis_id' = pg_temp.id(n)::text) $$;

select ok(pg_temp.said(101), 'S2 same-key legacy acknowledgement closes nothing');
select ok(pg_temp.said(102), 'S2 rebound: the old acknowledgement closes nothing');
select ok(pg_temp.said(103) and pg_temp.said(104), 'S2 late and new messages stay open');
select ok(pg_temp.said(105), 'S2 thanks without recorded identity stays in review');
select is((select count(*)::int from s2q, jsonb_array_elements(ev->'facts'->'messages') m
  where m ? 'provider_account' or m->>'seen_ids' is not null), 0, 'S2 unstored identity and seen records are NULL');
select is(pg_temp.q('project:' || pg_temp.id(25)), 'on_hold+agreement_unproven', 'S2 paused: hold leads, review kept');
select is((select r->>'block' from s2q, jsonb_array_elements(q->'rows') r where r->>'client_id' = pg_temp.id(5)::text),
  'waiting', 'S2 paused row waits');
select is(split_part(pg_temp.q('project:' || pg_temp.id(23)), '+', 1), 'reply_required', 'S2 a new question surfaces over the pause');
select is(pg_temp.q('client:' || pg_temp.id(6)), 'follow_up_due', 'S2 explicit unbound follow-up shows');
select is((select string_agg((x->>'kind') || ':' || right(split_part(x->>'id', '-', 1), 4) || ':' || (x->>'reason'),
    ' ' order by x->>'kind', x->>'id') from s2q, jsonb_array_elements(q->'unresolved') x),
  'acknowledgement:0011:target_unproven acknowledgement:0012:target_unproven acknowledgement:0013:target_unproven '
  || 'email:0051:target_mismatch follow_up:0041:target_mismatch follow_up:0042:conflicting_targets session:0030:no_unit',
  'S2 unplaced records are listed, not dropped');
select is((select count(*)::int from s2q, jsonb_array_elements(q->'units') u,
    jsonb_array_elements(u->'obligations') o
  where o->>'basis_id' in (pg_temp.id(41)::text, pg_temp.id(42)::text, pg_temp.id(51)::text)), 0,
  'S2 cross-client and mixed targets land on no unit');
select is((select jsonb_array_length(ev->'facts'->'deposits') + jsonb_array_length(ev->'facts'->'receipts') from s2q),
  0, 'S2 no finance facts without finance access');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.artist_memberships set can_view_finance = true where profile_id = (select member from s2);
select set_config('request.jwt.claims', jsonb_build_object('sub', member, 'role', 'authenticated')::text, true) from s2;
select is((select string_agg(distinct d->>'status', ',') || ' ' || bool_and(d->>'amount' is null)::text
  from s2, jsonb_array_elements(pg_temp.na_evidence(a, now())->'facts'->'deposits') d),
  'not_required true', 'S2 finance access returns state, never a figure');

-- ---------------------------------------------------------------------------
-- S3: the facts interface proposed for the database. The block between the
-- markers is the single source of the future migration (slot unassigned). Here it
-- is created inside this rolled-back transaction only and granted to no role.
-- Contract: specs/next-action-authority/s3-interface.md
-- ---------------------------------------------------------------------------

select is((select prosecdef::text || ' ' || provolatile::text || ' ' || array_to_string(proconfig, ';')
    || ' ' || (pg_get_userbyid(proowner) = current_user)::text
  from pg_proc where oid = 'crm_private.next_action_facts(uuid,text,uuid)'::regprocedure),
  'true s search_path=pg_catalog, pg_temp true', 'S3 definer, read-only, fixed path, owned by the applier');
select is((select count(*)::int from unnest(array['anon','authenticated','service_role']) r
  where has_function_privilege(r, 'crm_private.next_action_facts(uuid,text,uuid)', 'execute')), 0,
  'S3 no API role may execute it');
select is((select count(*)::int from pg_proc p, aclexplode(p.proacl) x
  where p.oid = 'crm_private.next_action_facts(uuid,text,uuid)'::regprocedure and x.grantee <> p.proowner),
  0, 'S3 no grantee besides the owner');

-- The member also joins artist B, so row policies cannot stand in for the
-- function's own artist filter; one unknown sender for the conversation scope.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.artist_memberships (profile_id, artist_id, access_level, can_view_finance, is_active)
  select member, b, 'manager', false, true from s2;
update public.artist_memberships set can_view_finance = false
  where profile_id = (select member from s2);
insert into public.communication_conversations (id, artist_id, channel, integration_key, external_contact_id, link_state)
  select pg_temp.id(19), a, 'whatsapp', 'na-key-1', '447700900499', 'unmatched' from s2;
select pg_temp.say(106, 9, 'How much is a sleeve?', 1);
create function pg_temp.member() returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', member, 'role', 'authenticated')::text, true)::void
  from s2 $$;
select pg_temp.member();

create function pg_temp.f(kind text, unit uuid, artist uuid default null) returns jsonb language sql as $$
  select crm_private.next_action_facts(coalesce(artist, s2.a), kind, unit) from s2 $$;
create function pg_temp.denied(kind text, unit uuid, artist uuid default null) returns text language plpgsql as $$
begin
  perform pg_temp.f(kind, unit, artist);
  return 'answered';
exception when insufficient_privilege then return 'denied';
end $$;
-- the resolver's answer for one scope, as "rule+rule" per unit
create function pg_temp.codes3(kind text, unit uuid) returns text language sql as $$
  select string_agg((select string_agg(o->>'rule_code', '+' order by i)
    from jsonb_array_elements(u->'obligations') with ordinality x(o, i)), '; ' order by u->>'unit_key')
  from jsonb_array_elements(crm_private.na_resolve(pg_temp.f(kind, unit)->'facts', now())->'units') u $$;

select is(pg_temp.denied('client', pg_temp.id(1), b) || pg_temp.denied('conversation', pg_temp.id(19), b),
  'denieddenied', 'S3 a member of both artists cannot read one artist''s unit through the other')
from s2;
select is(pg_temp.denied('client', gen_random_uuid()) || pg_temp.denied('conversation', pg_temp.id(11))
  || pg_temp.denied('client', pg_temp.id(19)) || pg_temp.denied('project', pg_temp.id(25))
  || pg_temp.denied('client', null) || pg_temp.denied(null, pg_temp.id(1)),
  repeat('denied', 6), 'S3 unknown, linked-as-anonymous, wrong-kind and missing units are refused alike')
from s2;

select is(pg_temp.codes3('client', pg_temp.id(1)), 'reply_required+source_stale', 'S3 legacy acknowledgement closes nothing');
select is(pg_temp.codes3('client', pg_temp.id(2)), 'reply_required+source_stale', 'S3 rebound stays open');
select is(split_part(pg_temp.codes3('client', pg_temp.id(3)), '+', 1), 'reply_required', 'S3 a new question leads over the pause');
select is(pg_temp.codes3('client', pg_temp.id(4)), 'message_unclear+source_stale', 'S3 missing binding stays in review');
select is(pg_temp.codes3('client', pg_temp.id(5)), 'on_hold+agreement_unproven', 'S3 paused review is kept');
select is(pg_temp.codes3('conversation', pg_temp.id(19)), 'reply_required+source_stale', 'S3 one unknown sender');
select is((select count(*)::int from jsonb_array_elements(pg_temp.f('client', pg_temp.id(1))->'facts'->'messages') x
  where x->>'id' <> pg_temp.id(101)::text), 0, 'S3 a client scope returns that client only');
create function pg_temp.unplaced(client int) returns text language sql as $$
  select string_agg((x->>'kind') || ':' || (x->>'reason') || ':' || (x->>'count'), ' ' order by x->>'kind', x->>'reason')
  from jsonb_array_elements(pg_temp.f('client', pg_temp.id(client))->'unresolved') x $$;
select is(pg_temp.unplaced(6), 'email:target_mismatch:1 follow_up:conflicting_targets:1 '
  || 'follow_up:target_mismatch:1 session:no_unit:1', 'S3 mixed and unplaced records are counted');
select is((select count(*)::int from unnest(array[1,2,3,4,5,6]) n
  where pg_temp.f('client', pg_temp.id(n))::text ~* 'move it|park|friday|thank you|synthetic|example[.]test|447700'), 0,
  'S3 no message, subject, contact or email text leaves');
select is((select jsonb_array_length(x->'facts'->'deposits') || ' ' || (x->'unknown' ? 'finance')::text
  from (select pg_temp.f('client', pg_temp.id(5)) x) q), '0 true', 'S3 finance unknown without the capability');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.artist_memberships set can_view_finance = true where profile_id = (select member from s2);
select pg_temp.member();
select is((select jsonb_array_length(x->'facts'->'deposits') || ' ' || (x->'facts'->'deposits'->0->>'amount' is null)::text
  || ' ' || (x->'unknown' ? 'finance')::text from (select pg_temp.f('client', pg_temp.id(5)) x) q),
  '1 true false', 'S3 finance capability returns state without a figure');

-- Production's definer bypasses row policies. Here the owner is made to bypass
-- them too (rolled back), so only the function's own filters can hold.
set constraints all immediate;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
-- reverse links into the selected unit: another client's project on its enquiry,
-- another artist's follow-up for its client, a conversation moved to another client
insert into public.projects (id, artist_id, client_id, enquiry_id, title, status)
  select pg_temp.id(27), a, pg_temp.id(4), pg_temp.id(60), 'Synthetic', 'active' from s2;
-- a client is shared only inside one workspace, so the other artist lives in A's
insert into public.artists (id, slug, display_name, timezone, workspace_id)
  select pg_temp.id(70), 'na-synthetic', 'Synthetic', 'Europe/London', workspace_id
  from public.artists, s2 where id = a;
insert into public.follow_ups (id, artist_id, client_id, subject, due_at, status)
  select pg_temp.id(43), pg_temp.id(70), pg_temp.id(5), 'Synthetic', now(), 'open';
update public.communication_conversations set client_id = pg_temp.id(2) where id = pg_temp.id(13);
do $$
declare t regclass;
begin
  for t in select oid::regclass from pg_class where relforcerowsecurity and relkind in ('r','p')
      and relnamespace = 'public'::regnamespace and pg_get_userbyid(relowner) = current_user
  loop execute format('alter table %s no force row level security', t); end loop;
end $$;
select set_config('request.jwt.claims', '{}', true);
select ok(exists (select 1 from public.follow_ups where id = pg_temp.id(43)),
  'S3 the owner now reads past row policies');
select pg_temp.member();
-- true when the answer for a unit names any of these ids
create function pg_temp.leaks(client int, variadic ids uuid[]) returns boolean language sql as $$
  select exists (select 1 from unnest(ids) i where pg_temp.f('client', pg_temp.id(client))::text like '%' || i || '%') $$;
select ok(not pg_temp.leaks(5, pg_temp.id(6), pg_temp.id(41), pg_temp.id(51), pg_temp.id(43), pg_temp.id(70)),
  'S3 reverse links leak no other client or artist id');
select is(pg_temp.unplaced(5), 'email:target_mismatch:1 follow_up:target_mismatch:1',
  'S3 they are still counted');
select ok(not pg_temp.leaks(6, pg_temp.id(27), pg_temp.id(4)) and pg_temp.unplaced(6) like '%project:enquiry_mismatch:1%',
  'S3 another client''s project on this enquiry is counted, not named');
select ok(not pg_temp.leaks(3, pg_temp.id(103), pg_temp.id(104), pg_temp.id(13), pg_temp.id(2))
  and pg_temp.unplaced(3) = 'message:relinked:2', 'S3 moved messages are counted, not named');
select is((select count(*)::int from generate_series(1, 6) n,
    jsonb_array_elements(pg_temp.f('client', pg_temp.id(n))->'unresolved') x
  where (select count(*) from jsonb_object_keys(x)) <> 4), 0, 'S3 unresolved entries carry no id');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.artist_memberships set can_view_finance = false where profile_id = (select member from s2);
select pg_temp.member();
select is((select count(*)::int from generate_series(1, 6) n, lateral (select pg_temp.f('client', pg_temp.id(n))->'facts' x) q
  where jsonb_array_length(q.x->'deposits') + jsonb_array_length(q.x->'receipts') > 0), 0,
  'S3 no finance fact under owner bypass without the capability');

select set_config('request.jwt.claims', '{}', true);
select is(pg_temp.denied('client', pg_temp.id(1)), 'denied', 'S3 no session');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(pg_temp.denied('client', pg_temp.id(1)), 'denied', 'S3 service_role is not a caller');
select set_config('request.jwt.claims', jsonb_build_object('sub', member, 'role', 'anon')::text, true) from s2;
select is(pg_temp.denied('client', pg_temp.id(1)), 'denied', 'S3 anon');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.artist_memberships set is_active = false
  where profile_id = (select member from s2) and artist_id = (select a from s2);
select pg_temp.member();
select is(pg_temp.denied('client', pg_temp.id(1)), 'denied', 'S3 an inactive membership');

-- ---------------------------------------------------------------------------
-- S3 queue candidate: enumerate every unit of an artist, read each one through
-- the facts interface and resolve it. A unit is never dropped: what cannot be
-- read or placed is a review row.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.artist_memberships set is_active = true, can_view_finance = true
  where profile_id = (select member from s2) and artist_id = (select a from s2);
insert into public.clients (id, full_name, email)
  select pg_temp.id(n), 'Synthetic ' || n, 'na-' || n || '@example.test' from generate_series(7, 9) n;
-- 7 is known only from Gmail; 8 only from a conversation that then moves away
insert into crm_private.gmail_client_email_activity (artist_id, client_id, last_message_at, last_direction,
    history_checked_at, last_inbound_at)
  select a, pg_temp.id(7), now() - interval '1 day', 'inbound', now(), now() - interval '1 day' from s2;
insert into public.communication_conversations (id, artist_id, channel, integration_key, external_contact_id, client_id, link_state)
  select pg_temp.id(case n when 8 then 18 else 91 end), a, 'whatsapp', 'na-key-1', '4477009005' || n, pg_temp.id(n), 'linked'
  from s2, unnest(array[8, 9]) n;
select pg_temp.say(108, 8, 'Are you free in May?', 1);
update public.communication_conversations set client_id = pg_temp.id(2) where id = pg_temp.id(18);
-- 9 has more history than one answer may carry
insert into public.communication_messages (conversation_id, artist_id, channel, direction, origin, status,
    message_type, body, provider_message_id, provider_timestamp, created_at)
  select c.id, c.artist_id, 'whatsapp', 'inbound', 'contact', 'received', 'text', 'x', 'wamid.bulk' || n, t0, t0
  from s2, public.communication_conversations c, generate_series(1, 2001) n
  where c.client_id = pg_temp.id(9);

create function pg_temp.sweep(page int) returns table (kind text, id uuid, rule text, rank int, review boolean)
language plpgsql as $$
declare v_page jsonb; v_kind text; v_id uuid;
begin
  loop
    v_page := public.read_next_action_queue((select a from s2), v_kind, v_id, page);
    return query select r->'unit'->>'kind', (r->'unit'->>'id')::uuid, r->>'rule', (r->>'rank')::int,
      (r->>'review')::boolean from jsonb_array_elements(v_page->'rows') r;
    exit when (v_page->>'complete')::boolean;
    v_kind := v_page->'next_after'->>'kind'; v_id := (v_page->'next_after'->>'id')::uuid;
  end loop;
end $$;

select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
    unnest(array['anon','authenticated','service_role']) r
  where n.nspname = 'crm_private' and (p.proname like 'na\_%' or p.proname like 'next\_action%')
    and has_function_privilege(r, p.oid, 'execute')), 0, 'Q no API role may execute any helper');
select is((select string_agg(r || ':' || has_function_privilege(r,
    'public.read_next_action_queue(uuid,text,uuid,integer)', 'execute'), ' ' order by r)
  from unnest(array['anon','authenticated','service_role']) r), 'anon:false authenticated:true service_role:false',
  'S5 the queue is the one function a signed-in caller may run');
select ok((select prosecdef and provolatile = 's' and proconfig = array['search_path=pg_catalog, pg_temp']
    from pg_proc where oid = 'public.read_next_action_queue(uuid,text,uuid,integer)'::regprocedure),
  'S5 definer, read only, fixed search_path');
select pg_temp.member();
select set_config('na.artist', a::text, true) from s2;
set local role authenticated;
create temp table as_member on commit drop as
  select public.read_next_action_queue(current_setting('na.artist')::uuid) q;
reset role;
select ok((select q->>'version' = 'next-action-queue.v1' and jsonb_array_length(q->'rows') > 0 from as_member),
  'S5 the authenticated role reads the queue');
select throws_ok(format('select public.read_next_action_queue(%L)', pg_temp.id(70)),
  '42501', 'next-action facts are not available', 'S5 no queue for an artist without membership');
select throws_ok(format('select public.read_next_action_queue(%L, null, null, 51)', (select a from s2)),
  '22023', 'page size must be 1 to 50', 'S5 bounded page');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select throws_ok(format('select public.read_next_action_queue(%L, null, null, 51)', (select a from s2)),
  '42501', 'next-action facts are not available', 'S5 the service role is not a caller');
select pg_temp.member();
create temp table swept on commit drop as select * from pg_temp.sweep(2);
create function pg_temp.row_of(client int) returns text language sql as $$
  select rule || ' ' || rank || ' ' || review::text from swept where id = pg_temp.id(client) $$;

select is((select string_agg(kind || ':' || right(split_part(id::text, '-', 1), 4), ' ' order by kind, id) from swept),
  'client:0001 client:0002 client:0003 client:0004 client:0005 client:0006 client:0007 client:0008 client:0009 '
  || 'conversation:0019', 'Q every unit of this artist once, including Gmail-only and moved-away clients');
select results_eq('select kind, id, rule from pg_temp.sweep(50) order by 1, 2',
  'select kind, id, rule from swept order by 1, 2', 'Q page size changes nothing');
select is(pg_temp.row_of(8), 'record_unplaced 65 true', 'Q a moved-away client is a review row');
select is(pg_temp.row_of(9), 'fact_bound 22 true', 'Q an oversized unit is a review row, not a truncated answer');
select is(split_part(pg_temp.row_of(1), ' ', 1), 'reply_required', 'Q a client question leads');
-- client 6 also has a project with no agreement, which the S1 table ranks higher
select ok(split_part(pg_temp.row_of(6), ' ', 1) = 'agreement_unproven' and pg_temp.codes3('client', pg_temp.id(6))
  like '%follow_up_due%', 'Q unplaced records keep the S1 order and the due follow-up listed');
select throws_ok(format('select crm_private.next_action_units(%L, null, null, 201)', (select a from s2)),
  '22023', 'page size must be 1 to 200', 'Q bounded page');
select throws_ok(format('select crm_private.next_action_units(%L, %L, %L::uuid)', s2.a, c.kind, c.id),
  '22023', 'cursor needs both a unit kind and an id', 'Q malformed cursor: ' || c.name)
from s2, (values ('id only', null, pg_temp.id(5)), ('kind only', 'client', null), ('foreign kind', 'project', pg_temp.id(5)),
  ('empty kind', '', pg_temp.id(5))) c(name, kind, id);
select is((crm_private.next_action_units(a, 'conversation', pg_temp.id(19))->>'complete')
  || (crm_private.next_action_units(a, 'conversation', pg_temp.id(19))->'units')::text, 'true[]',
  'Q a whole cursor resumes after it') from s2;
-- other clients' due follow-up and failed email on client 5's project: counted, never urgent
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.email_messages (id, artist_id, client_id, project_id, to_email, subject, body, status, failed_at)
  select pg_temp.id(52), a, pg_temp.id(6), pg_temp.id(25), 'na-6@example.test', 'Synthetic', 'Synthetic', 'failed', now()
  from s2;
select pg_temp.member();
create function pg_temp.hot(client int) returns text language sql as $$
  select string_agg((x->>'kind') || ':' || (x->>'count') || ':' || (x->>'urgent'), ' ' order by x->>'kind', x->>'reason')
  from jsonb_array_elements(pg_temp.f('client', pg_temp.id(client))->'unresolved') x $$;
select is(pg_temp.hot(5), 'email:2:0 follow_up:1:0', 'Q foreign links carry no urgency');
select ok((select rule from pg_temp.sweep(50) where id = pg_temp.id(5)) <> 'unplaced_urgent'
  and (select review from pg_temp.sweep(50) where id = pg_temp.id(5)), 'Q they stay a review flag only');
select ok(pg_temp.hot(6) like '%follow_up:1:1%', 'Q the same client''s own unplaced due follow-up stays urgent');

select throws_ok(format('select crm_private.next_action_units(%L)', pg_temp.id(70)),
  '42501', 'next-action facts are not available', 'Q no enumeration of an artist without membership');

-- the S4 row shape, on the same synthetic data
create temp table paged_at on commit drop as select r, n from jsonb_array_elements(
  public.read_next_action_queue((select a from s2), null, null, 50)->'rows') with ordinality x(r, n);
create temp view paged as select r from paged_at;
select is((select string_agg(distinct k, ',' order by k) from paged, jsonb_object_keys(r) k),
  'also,block,conversation_id,evidence,missing,rank,review,rule,target,unit,unplaced', 'S4 exact row keys');
select is((select count(*)::int from paged where r->>'block' not in ('act','to_confirm','waiting','review','clear')
    or r->>'block' is null or (r->>'block' = 'clear' and (r->>'review')::boolean)), 0,
  'S4 every row has a block and a review row is never clear');
select ok((select r->>'block' = 'act' and r->>'conversation_id' is not null and r->>'target' is not null
    from paged where r->'unit'->>'id' = pg_temp.id(1)::text), 'S4 a question carries its own conversation');
select is((select count(*)::int from paged p where p.r->>'conversation_id' is not null and not exists (
    select 1 from jsonb_array_elements(pg_temp.f(p.r->'unit'->>'kind', (p.r->'unit'->>'id')::uuid)->'facts'->'conversations') c
    where c->>'id' = p.r->>'conversation_id')), 0, 'S4 a conversation is only ever the unit''s own');
select ok((select (r->>'block') = 'review' and r->>'target' is null
    from paged where r->'unit'->>'id' = pg_temp.id(9)::text), 'S4 an oversized unit claims no target');

with p as (select public.read_next_action_queue((select a from s2), null, null, 2) doc)
select ok((select doc->'next_after' = doc->'rows'->-1->'unit' from p), 'S4 the cursor is the last row''s unit');
select is((select string_agg(x.r->'unit'->>'id', ' ' order by x.n) from paged_at x),
  (select string_agg(x.r->'unit'->>'id', ' ' order by x.r->'unit'->>'kind' collate "C", x.r->'unit'->>'id') from paged_at x),
  'S4 rows arrive in unit order');

-- Gmail is a pseudo-conversation inside the facts: its id never leaves the queue
-- the same row is the fixture of the client adapter test (next-action-queue.test.tsx)
select is((select r from paged where r->'unit'->>'id' = pg_temp.id(7)::text), jsonb_build_object(
    'unit', jsonb_build_object('kind', 'client', 'id', pg_temp.id(7)), 'rule', 'message_unclear', 'rank', 22,
    'block', 'review', 'review', true, 'also', jsonb_build_array('source_stale'), 'unplaced', 0, 'target', null,
    'conversation_id', null, 'evidence', 'provider', 'missing', jsonb_build_array('account_binding')),
  'S5 a Gmail duty keeps its exact client, with no pseudo id');
select is((select count(*)::int from paged where r::text like '%gmail:%'), 0, 'S5 no pseudo id in any row');

-- a client reaction is not a new message
create temp table before_reaction on commit drop as select pg_temp.codes3('client', pg_temp.id(4)) codes;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.communication_messages (id, conversation_id, artist_id, channel, direction, origin, status,
    message_type, provider_message_id, provider_timestamp)
  select pg_temp.id(109), pg_temp.id(14), a, 'whatsapp', 'inbound', 'contact', 'received', 'reaction',
    'wamid.synthetic109', now() from s2;
-- urgent booking records: one that cannot be placed, one on the paused project
update public.sessions set client_response = 'reschedule_requested', client_response_at = now(),
  client_response_calendar_version = calendar_version where id = pg_temp.id(30);
insert into public.sessions (id, artist_id, client_id, project_id, appointment_type, status, start_at, end_at)
  select pg_temp.id(31), a, pg_temp.id(5), pg_temp.id(25), 'tattoo_session', 'confirmed',
    date_trunc('day', now()) + interval '20 days 11 hours', date_trunc('day', now()) + interval '20 days 15 hours' from s2;
update public.sessions set client_response = 'reschedule_requested', client_response_at = now(),
  client_response_calendar_version = calendar_version where id = pg_temp.id(31);
-- a deposit receipt on client 5's own project
insert into public.payment_requests (id, idempotency_key, artist_id, client_id, project_id, purpose, amount,
    currency, created_by)
  select pg_temp.id(80), gen_random_uuid(), a, pg_temp.id(5), pg_temp.id(25), 'deposit', 100, 'GBP', member from s2;
insert into public.payment_transactions (id, idempotency_key, payment_request_id, artist_id, transaction_type,
    direction, amount, currency, status, occurred_at, recorded_by, recorded_by_kind)
  select pg_temp.id(81), gen_random_uuid(), pg_temp.id(80), a, 'manual_payment', 'credit', 100, 'GBP', 'succeeded',
    now(), member, 'human' from s2;
select pg_temp.member();
create function pg_temp.receipts(client int) returns text language sql as $$
  select coalesce(string_agg((x->>'project_id' = pg_temp.id(25)::text)::text || ':' || (x->>'status')
    || ':' || (x ?| array['amount','currency'])::text, ' '), '')
  from jsonb_array_elements(pg_temp.f('client', pg_temp.id(client))->'facts'->'receipts') x $$;
select is(pg_temp.codes3('client', pg_temp.id(4)), (select codes from before_reaction), 'Q a reaction adds nothing to answer');
select is(pg_temp.receipts(5), 'true:succeeded:false', 'Q an own deposit receipt, without figures');
select is(pg_temp.receipts(6), '', 'Q the receipt appears in no other scope');
select is((select rule || ' ' || rank from pg_temp.sweep(50) where id = pg_temp.id(6)), 'unplaced_urgent 10',
  'Q an unplaced reschedule request is not buried');
select is((select rule from pg_temp.sweep(50) where id = pg_temp.id(5)), 'reschedule_requested',
  'Q an urgent booking leads over the pause');
select ok(pg_temp.codes3('client', pg_temp.id(5)) like '%on_hold%', 'Q and the pause stays listed');
select ok((select r->>'rule' = 'unplaced_urgent' and r->'also' ? 'agreement_unproven' and r->'also' ? 'follow_up_due'
    from jsonb_array_elements(public.read_next_action_queue((select a from s2), null, null, 50)->'rows') r
    where r->'unit'->>'id' = pg_temp.id(6)::text), 'S4 the outranked primary stays in also');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select throws_ok(format($q$insert into public.payment_transactions (idempotency_key, payment_request_id, artist_id,
    transaction_type, direction, amount, currency, status, occurred_at, recorded_by_kind)
  values (gen_random_uuid(), %L, %L, 'refund', 'debit', 100, 'GBP', 'succeeded', now(), 'system')$q$,
  pg_temp.id(80), pg_temp.id(70)), null, null, 'Q another artist cannot attach a refund to this request');
insert into public.payment_transactions (idempotency_key, payment_request_id, artist_id, transaction_type,
    direction, amount, currency, status, occurred_at, recorded_by, recorded_by_kind)
  select gen_random_uuid(), pg_temp.id(80), a, 'refund', 'debit', 100, 'GBP', 'succeeded', now(), member, 'human' from s2;
select pg_temp.member();
select is(pg_temp.receipts(5), 'true:refunded:false', 'Q a refund voids the receipt');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.artist_memberships set can_view_finance = false where profile_id = (select member from s2);
select pg_temp.member();
select is(pg_temp.receipts(5), '', 'Q no receipt or refund without the finance capability');

select * from finish(true);
rollback;
