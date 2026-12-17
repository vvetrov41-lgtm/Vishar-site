\set ON_ERROR_STOP on
begin;
-- Isolated candidate: neither deployed SQL nor a canonical migration.
-- All evidence arguments are trusted server-derived facts in this probe.
create function pg_temp.reply_actionability(
  event_key text, revision_key text, mark_event text, mark_revision text,
  mark_state text, scope_current boolean, context_complete boolean,
  handled_exact boolean, first_contact boolean, explicit_request boolean,
  prior_unresolved boolean, unseen_attachment boolean,
  prior_studio_exchange boolean, strong_closure boolean, mark_source text
) returns text language sql immutable as $$
  select case
    when nullif(btrim(event_key),'') is null or nullif(btrim(revision_key),'') is null or scope_current is distinct from true then 'needs_review'
    when handled_exact is true then 'no_reply_needed'
    when mark_event = event_key and mark_revision = revision_key and mark_source = 'operator'
      and mark_state in ('reply_required','no_reply_needed') then mark_state
    when first_contact is true or explicit_request is true or prior_unresolved is true then 'reply_required'
    when handled_exact is distinct from false or context_complete is distinct from true
      or first_contact is distinct from false or explicit_request is distinct from false
      or prior_unresolved is distinct from false or unseen_attachment is distinct from false
      then 'needs_review'
    when prior_studio_exchange is true and strong_closure is true then 'no_reply_needed'
    when mark_event = event_key and mark_revision = revision_key
      and mark_source = 'classifier' and mark_state = 'no_reply_needed' and prior_studio_exchange is true then 'no_reply_needed'
    when mark_event = event_key and mark_revision = revision_key
      and mark_source = 'classifier' and mark_state = 'reply_required' then 'reply_required'
    else 'needs_review'
  end
$$;

-- The legacy predicate's relevant counterexample: after a human outbound,
-- no later studio reply/booking/reaction and not an exact short ack,
-- the old decision stays waiting despite a no_reply_needed mark.
-- This is a model of the inspected branch, not a full installed-function replay.
create function pg_temp.legacy_waiting(inbound_after_studio boolean, short_ack boolean,
  within_24h boolean, classifier_requires boolean)
returns boolean language sql immutable as $$
  select inbound_after_studio and not (short_ack and within_24h and not classifier_requires)
$$;
do $$
begin
  if not pg_temp.legacy_waiting(true,false,false,false) then
    raise exception 'legacy counterexample not reproduced';
  end if;
end $$;

create temp table cases (
 label text, event_key text, revision_key text, mark_event text, mark_revision text,
 mark_state text, scope_current boolean, context_complete boolean,
 handled_exact boolean, first_contact boolean, explicit_request boolean,
 prior_unresolved boolean, unseen_attachment boolean,
 prior_studio_exchange boolean, strong_closure boolean, expected text, mark_source text default 'classifier'
);
insert into cases (label,event_key,revision_key,mark_event,mark_revision,mark_state,scope_current,context_complete,handled_exact,first_contact,explicit_request,prior_unresolved,unseen_attachment,prior_studio_exchange,strong_closure,expected) values
('wellbeing exact closure after days','wa:1','v2','wa:1','v2','no_reply_needed',true,true,false,false,false,false,false,true,false,'no_reply_needed'),
('polite close wrong classifier','wa:2','v1','wa:2','v1','reply_required',true,true,false,false,false,false,false,true,true,'no_reply_needed'),
('cash confirmation contextual close','wa:3','v1','wa:3','v1','reply_required',true,true,false,false,false,false,false,true,true,'no_reply_needed'),
('new enquiry unlinked','ig:1','v1',null,null,null,true,false,false,true,false,false,false,false,false,'reply_required'),
('question appended to thanks','wa:4','v1','wa:4','v1','no_reply_needed',true,true,false,false,true,false,false,true,true,'reply_required'),
('appointment cancellation','wa:5','v1','wa:5','v1','no_reply_needed',true,true,false,false,true,false,false,true,false,'reply_required'),
('earlier unresolved question','wa:6','v1','wa:6','v1','no_reply_needed',true,true,false,false,false,true,false,true,true,'reply_required'),
('different channel same timestamp','wa:7','v1','ig:7','v1','no_reply_needed',true,true,false,false,false,false,false,true,false,'needs_review'),
('old message in same thread','wa:8','v2','wa:7','v2','no_reply_needed',true,true,false,false,false,false,false,true,false,'needs_review'),
('edit invalidates old revision','wa:9','v2','wa:9','v1','no_reply_needed',true,true,false,false,false,false,false,true,false,'needs_review'),
('unknown attachment','wa:10','v1','wa:10','v1','no_reply_needed',true,true,false,false,false,false,true,true,true,'needs_review'),
('scope invalid even when request','wa:11','v1','wa:11','v1','reply_required',false,true,false,true,true,false,false,false,false,'needs_review'),
('operator resolved exact event','wa:12','v1','wa:12','v1','reply_required',true,true,true,false,true,false,false,true,false,'no_reply_needed'),
('human reply arrives before claim','wa:13','v1','wa:13','v1','reply_required',true,true,true,false,true,false,false,true,false,'no_reply_needed'),
('new question reopens after old closure','wa:14','v2','wa:13','v1','no_reply_needed',true,true,false,false,true,false,false,true,false,'reply_required'),
('missing classifier no closure evidence','wa:15','v1',null,null,null,true,true,false,false,false,false,false,true,false,'needs_review'),
('missing classifier verified closure','wa:16','v1',null,null,null,true,true,false,false,false,false,false,true,true,'no_reply_needed'),
('valid current classifier request','wa:17','v1','wa:17','v1','reply_required',true,true,false,false,false,false,false,true,false,'reply_required'),
('Gmail subject only incomplete','gmail:1','v1','gmail:1','v1','no_reply_needed',true,false,false,false,false,false,false,true,false,'needs_review'),
('Gmail complete exact thread close','gmail:2','v1','gmail:2','v1','no_reply_needed',true,true,false,false,false,false,false,true,false,'no_reply_needed'),
('unbound timestamp-only mark','wa:18','v1',null,'v1','no_reply_needed',true,true,false,false,false,false,false,true,false,'needs_review'),
('unknown prior debt cannot close','wa:19','v1','wa:19','v1','no_reply_needed',true,true,false,false,false,null,false,true,true,'needs_review'),
('unknown scope cannot close','wa:20','v1','wa:20','v1','no_reply_needed',null,true,false,false,false,false,false,true,true,'needs_review'),
('no studio exchange no semantic close','wa:21','v1','wa:21','v1','no_reply_needed',true,true,false,false,false,false,false,false,true,'needs_review'),
('missing event identity','',null,null,null,null,true,true,false,false,false,false,false,true,true,'needs_review');
insert into cases values
('blank event cannot close','  ','v1','  ','v1','no_reply_needed',true,true,false,false,false,false,false,true,true,'needs_review','classifier'),
('blank revision cannot close','wa:22','','wa:22','','no_reply_needed',true,true,false,false,false,false,false,true,true,'needs_review','classifier'),
('operator explicit reply overrides close','wa:23','v1','wa:23','v1','reply_required',true,true,false,false,false,false,false,true,true,'reply_required','operator'),
('operator explicitly resolves current event','wa:24','v1','wa:24','v1','no_reply_needed',true,true,false,false,true,false,false,true,false,'no_reply_needed','operator'),
('old operator decision cannot close new request','wa:25','v2','wa:24','v1','no_reply_needed',true,true,false,false,true,false,false,true,false,'reply_required','operator'),
('untrusted source cannot close','wa:26','v1','wa:26','v1','no_reply_needed',true,true,false,false,false,false,false,true,false,'needs_review','unknown'),
('unknown handled evidence cannot close','wa:27','v1','wa:27','v1','no_reply_needed',true,true,null,false,false,false,false,true,true,'needs_review','classifier');
do $$
declare failures text; n int;
begin
  select string_agg(label, ', ' order by label) into failures
  from cases where pg_temp.reply_actionability(event_key,revision_key,mark_event,mark_revision,mark_state,scope_current,context_complete,handled_exact,first_contact,explicit_request,prior_unresolved,unseen_attachment,prior_studio_exchange,strong_closure,mark_source) is distinct from expected;
  if failures is not null then raise exception 'failed: %', failures; end if;
  select count(*) into n from cases;
  if n <> 32 then raise exception 'unexpected fixture count: %', n; end if;
  raise notice 'PASS: % synthetic decision cases; legacy counterexample branch reproduced', n;
end $$;
rollback;
