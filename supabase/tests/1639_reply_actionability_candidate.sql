-- #1639 installed-schema regression and isolated identity candidate.
-- Entirely synthetic, rollback-only; never replace a canonical function here.
begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create temp table reply_scope_cases (
  n integer primary key, artist uuid not null, client uuid not null,
  conversation uuid not null, event uuid not null, event_at timestamptz not null
);
create function pg_temp.seed_case(p_n integer, p_client uuid, p_body text,
  p_event_at timestamptz, p_has_studio boolean default true)
returns void language plpgsql as $fn$
declare
  a uuid := 'a1111111-1111-4111-8111-111111111111';
  c uuid := format('d1639000-0000-4000-8000-%s',lpad(p_n::text,12,'0'))::uuid;
  e uuid := format('e1639000-0000-4000-8000-%s',lpad(p_n::text,12,'0'))::uuid;
  ch public.communication_channel := case when p_n=2 then 'instagram' else 'whatsapp' end;
begin
  insert into public.clients(id,workspace_id,full_name,email)
    select p_client,workspace_id,'Synthetic reply case','reply-1639-'||p_client::text||'@example.test'
    from public.artists where id=a on conflict(id) do nothing;
  insert into public.communication_conversations
    (id,artist_id,channel,integration_key,external_contact_id,client_id,link_state,state)
    values(c,a,ch,'synthetic-1639','447700900'||lpad(p_n::text,3,'0'),p_client,'linked','open');
  if p_has_studio then
    insert into public.communication_messages
      (conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,sent_at,created_at)
      values(c,a,ch,'outbound','provider_app','sent','text','Studio check-in',
        p_event_at-interval '2 days',p_event_at-interval '2 days',p_event_at-interval '2 days');
  end if;
  insert into public.communication_messages
    (id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
    values(e,c,a,ch,'inbound','contact','received','text',p_body,p_event_at,p_event_at);
  insert into reply_scope_cases values(p_n,a,p_client,c,e,p_event_at);
end;
$fn$;
select pg_temp.seed_case(1,'c1639000-0000-4000-8000-000000000001','Everything is fine, thank you.',now()-interval '7 hours');
select pg_temp.seed_case(2,'c1639000-0000-4000-8000-000000000001','Could we change the appointment?',now()-interval '7 hours',false);
select pg_temp.seed_case(3,'c1639000-0000-4000-8000-000000000003','I can confirm the arrangement, thanks.',now()-interval '7 hours');
insert into crm_private.client_reply_marks(artist_id,client_id,message_at,reply_state,source)
  select artist,client,event_at,'no_reply_needed','classifier' from reply_scope_cases where n=1;

-- Red-before evidence: invoke the real installed predicates, not a model.
select ok(crm_private.conversation_awaiting_reply_since(conversation)=event_at,
  'installed conversation predicate ignores the exact-time classifier closure outside 24h')
  from reply_scope_cases where n=1;
select ok(crm_private.unanswered_waiting_since('conversation',artist,conversation)=event_at,
  'installed reminder predicate reproduces the same false positive')
  from reply_scope_cases where n=1;
select ok(crm_private.conversation_awaiting_reply_since(conversation)=event_at,
  'genuine question in a different channel remains actionable before candidate')
  from reply_scope_cases where n=2;

-- Candidate binds a trusted capture to the actual conversation and latest
-- inbound UUID. Revision includes the message history and link/scope as
-- observed in the installed schema. No legacy timestamp-only mark is promoted.
-- Live provider-account binding and classifier input admission are later gates.
create function pg_temp.event_snapshot(p_artist uuid,p_conversation uuid)
returns table(event_id uuid, revision text, event_at timestamptz)
language sql stable as $fn$
  select m.id,
    encode(extensions.digest(convert_to(jsonb_build_object(
      'artist',c.artist_id,'conversation',c.id,'channel',c.channel,
      'integration',c.integration_key,'client',c.client_id,'enquiry',c.enquiry_id,
      'link_state',c.link_state,'state',c.state,'not_crm_at',c.not_crm_at,
      'messages',(select coalesce(jsonb_agg(jsonb_build_object(
        'id',x.id,'direction',x.direction,'origin',x.origin,'status',x.status,
        'type',x.message_type,'body',x.body,'attachments',x.attachments,
        'media_state',x.media_state,'provider_id',x.provider_message_id,
        'provider_at',x.provider_timestamp,'sent_at',x.sent_at,'created_at',x.created_at
      ) order by x.id),'[]'::jsonb)
        from public.communication_messages x
        where x.conversation_id=c.id and x.artist_id=c.artist_id)
    )::text,'UTF8'),'sha256'),'hex'),
    coalesce(m.provider_timestamp,m.created_at)
  from public.communication_conversations c
  join lateral (
    select x.* from public.communication_messages x
    where x.conversation_id=c.id and x.artist_id=c.artist_id
      and x.direction='inbound' and crm_private.communication_event_is_actionable(x.message_type)
    order by coalesce(x.provider_timestamp,x.created_at) desc,x.id desc limit 1
  ) m on true
  where c.id=p_conversation and c.artist_id=p_artist and c.state='open'
$fn$;
create temp table captured as
  select s.n,s.artist,s.conversation,e.* from reply_scope_cases s
  cross join lateral pg_temp.event_snapshot(s.artist,s.conversation) e;
create temp table bound_marks (
  artist uuid not null, conversation uuid not null, event uuid not null,
  revision text not null, state text not null check(state in ('reply_required','no_reply_needed')),
  primary key(artist,conversation,event,revision)
);
create function pg_temp.record_mark(p_artist uuid,p_conversation uuid,p_event uuid,p_revision text,p_state text)
returns boolean language plpgsql as $fn$
begin
  if p_state is null or p_state not in ('reply_required','no_reply_needed')
    or p_revision is null or btrim(p_revision)='' then return false; end if;
  insert into bound_marks
    select p_artist,p_conversation,e.event_id,e.revision,p_state
    from pg_temp.event_snapshot(p_artist,p_conversation) e
    where e.event_id=p_event and e.revision=p_revision
    on conflict do nothing;
  return found;
end;
$fn$;
create function pg_temp.current_mark(p_artist uuid,p_conversation uuid)
returns text language sql stable as $fn$
  select b.state from pg_temp.event_snapshot(p_artist,p_conversation) e
  join bound_marks b on b.artist=p_artist and b.conversation=p_conversation
    and b.event=e.event_id and b.revision=e.revision
$fn$;

select is(pg_temp.current_mark(artist,conversation),null::text,
  'old timestamp-only classifier mark is not trusted by candidate')
  from captured where n=1;
select ok(pg_temp.record_mark(artist,conversation,event_id,revision,'no_reply_needed'),
  'exact captured event and revision admit a new classifier mark')
  from captured where n=1;
select is(pg_temp.current_mark(artist,conversation),'no_reply_needed',
  'new classifier mark is readable for the exact captured event')
  from captured where n=1;
select is(pg_temp.current_mark(artist,conversation),null::text,
  'same client and same timestamp in another channel cannot inherit closure')
  from captured where n=2;
select ok(not pg_temp.record_mark(b.artist,b.conversation,a.event_id,a.revision,'no_reply_needed'),
  'wrong-thread mark rejected even when client and timestamp match')
  from captured a,captured b where a.n=1 and b.n=2;
select ok(not pg_temp.record_mark(artist,conversation,event_id,revision,'reply_required'),
  'retry cannot overwrite immutable captured decision')
  from captured where n=1;
select is(pg_temp.current_mark(artist,conversation),'no_reply_needed',
  'original exact mark survives replay')
  from captured where n=1;
select ok(not pg_temp.record_mark('a2222222-2222-4222-8222-222222222222',conversation,event_id,revision,'no_reply_needed'),
  'wrong artist cannot write a mark')
  from captured where n=1;
select is(pg_temp.current_mark('a2222222-2222-4222-8222-222222222222',conversation),null::text,
  'wrong artist cannot read a mark')
  from captured where n=1;

-- Exercise actual installed row mutations in the disposable transaction.
update public.communication_messages set body='Everything is fine. Can we move Friday?'
where id=(select event from reply_scope_cases where n=1);
select is(pg_temp.current_mark(artist,conversation),null::text,
  'edited inbound invalidates original classifier closure') from captured where n=1;
select ok(not pg_temp.record_mark(artist,conversation,event_id,revision,'no_reply_needed'),
  'late old-model result rejected after edit') from captured where n=1;
select ok(crm_private.unanswered_waiting_since('conversation',artist,conversation) is not null,
  'real newly edited question remains actionable') from captured where n=1;

select ok(pg_temp.record_mark(artist,conversation,event_id,revision,'no_reply_needed'),
  'independent exact closure captured') from captured where n=3;
insert into public.communication_messages
  (conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
select conversation,artist,'whatsapp','inbound','contact','received','text','One more question',
  event_at-interval '1 minute',event_at-interval '1 minute' from reply_scope_cases where n=3;
select is(pg_temp.current_mark(artist,conversation),null::text,
  'late arriving older inbound invalidates context even when latest event is unchanged') from captured where n=3;
select ok(not pg_temp.record_mark(artist,conversation,event_id,revision,'no_reply_needed'),
  'old context cannot be recorded after late arrival') from captured where n=3;

update captured c set revision=e.revision,event_id=e.event_id
from reply_scope_cases s cross join lateral pg_temp.event_snapshot(s.artist,s.conversation) e
where c.n=s.n and s.n=3;
select ok(pg_temp.record_mark(artist,conversation,event_id,revision,'reply_required'),
  'fresh classifier decision for new context is admitted') from captured where n=3;
update public.communication_messages
set attachments='[{"kind":"image"}]'::jsonb
where id=(select event from reply_scope_cases where n=3);
select is(pg_temp.current_mark(artist,conversation),null::text,
  'new attachment changes revision and invalidates decision') from captured where n=3;

update captured c set revision=e.revision,event_id=e.event_id
from reply_scope_cases s cross join lateral pg_temp.event_snapshot(s.artist,s.conversation) e
where c.n=s.n and s.n=3;
select ok(pg_temp.record_mark(artist,conversation,event_id,revision,'reply_required'),
  'new revision can be classified independently') from captured where n=3;
update public.communication_conversations set state='archived'
where id=(select conversation from reply_scope_cases where n=3);
select is(pg_temp.current_mark(artist,conversation),null::text,
  'archived conversation is not a current candidate') from captured where n=3;

select * from finish(true);
rollback;
