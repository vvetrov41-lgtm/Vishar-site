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


-- BEGIN EXTRACTABLE SERVER CANDIDATE (rollback-only until promotion).
-- No message contents, provider secrets, or raw leases stored in new tables.
create table crm_private.reply_event_captures_v1 (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.crm_agent_jobs(id) on delete cascade,
  attempt integer not null,
  artist_id uuid not null,
  client_id uuid not null,
  conversation_id uuid not null references public.communication_conversations(id) on delete cascade,
  event_id uuid not null references public.communication_messages(id) on delete cascade,
  revision text not null,
  watermark text not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(job_id,attempt)
);
create table crm_private.reply_event_decisions_v1 (
  capture_id uuid primary key references crm_private.reply_event_captures_v1(id) on delete cascade,
  artist_id uuid not null,
  conversation_id uuid not null references public.communication_conversations(id) on delete cascade,
  event_id uuid not null references public.communication_messages(id) on delete cascade,
  revision text not null,
  state text not null check(state in ('reply_required','no_reply_needed')),
  created_at timestamptz not null default clock_timestamp(),
  unique(artist_id,conversation_id,event_id,revision)
);
alter table crm_private.reply_event_captures_v1 enable row level security;
alter table crm_private.reply_event_decisions_v1 enable row level security;
revoke all on crm_private.reply_event_captures_v1,crm_private.reply_event_decisions_v1
  from public,anon,authenticated,service_role;

create function crm_private.reply_event_snapshot_v1(p_artist uuid,p_conversation uuid)
returns table(event_id uuid,revision text,event_at timestamptz)
language sql stable security definer
set search_path to 'pg_catalog','public','crm_private'
set timezone to 'UTC'
as $fn$
  select m.id,
    encode(sha256(convert_to(jsonb_build_object(
      'artist',c.artist_id,'conversation',c.id,'channel',c.channel,
      'integration',c.integration_key,'binding',i.id,'connected_at',i.connected_at,
      'configuration',i.configuration,'client',c.client_id,'enquiry',c.enquiry_id,
      'link_state',c.link_state,'state',c.state,'not_crm_at',c.not_crm_at,
      'messages',(select coalesce(jsonb_agg(jsonb_build_object(
        'id',x.id,'direction',x.direction,'origin',x.origin,
        'status',case when x.status in ('sent','delivered','read') then 'accepted' else x.status::text end,
        'type',x.message_type,'body',x.body,'attachments',x.attachments,
        'media_state',x.media_state,'provider_id',x.provider_message_id,
        'provider_at',x.provider_timestamp,'sent_at',x.sent_at,'created_at',x.created_at
      ) order by x.id),'[]'::jsonb)
        from public.communication_messages x
        where x.conversation_id=c.id and x.artist_id=c.artist_id)
    )::text,'UTF8')),'hex'),
    coalesce(m.provider_timestamp,m.created_at)
  from public.communication_conversations c
  join public.artist_integrations i on i.artist_id=c.artist_id
    and i.integration_type::text=c.channel::text and i.integration_key=c.integration_key
    and i.is_enabled
  join lateral (
    select x.* from public.communication_messages x
    where x.conversation_id=c.id and x.artist_id=c.artist_id
      and x.direction='inbound' and crm_private.communication_event_is_actionable(x.message_type)
    order by coalesce(x.provider_timestamp,x.created_at) desc,x.id desc limit 1
  ) m on true
  where c.id=p_conversation and c.artist_id=p_artist and c.state='open'
    and c.client_id is not null and c.not_crm_at is null
    and crm_private.client_ai_scope(p_artist,c.client_id) is not null
$fn$;
revoke all on function crm_private.reply_event_snapshot_v1(uuid,uuid)
  from public,anon,authenticated,service_role;

create function public.service_capture_reply_event_v1(p_job_id uuid,p_lease_token uuid,p_timeline jsonb)
returns jsonb language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
set timezone to 'UTC'
as $fn$
declare
  j public.crm_agent_jobs%rowtype;
  v_item record; v_event record; v_prior record; v_conv uuid; v_id uuid; v_matches integer;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode='42501';
  end if;
  if jsonb_typeof(p_timeline) is distinct from 'array' then
    return jsonb_build_object('status','not_admitted');
  end if;
  if jsonb_array_length(p_timeline) not between 1 and 20 or pg_column_size(p_timeline)>16384 then
    return jsonb_build_object('status','not_admitted');
  end if;
  select * into j from public.crm_agent_jobs where id=p_job_id for update;
  if not found or j.job_type<>'refresh_client_ai_state' or j.status<>'processing'
    or j.lease_token is null or j.lease_token is distinct from p_lease_token
    or j.lease_until is null or j.lease_until<=clock_timestamp()
    or j.snapshot_hash is null
    or crm_private.client_ai_scope(j.artist_id,j.client_id) is distinct from j.workspace_id
    or crm_private.client_ai_watermark(j.artist_id,j.client_id) is distinct from j.snapshot_hash
  then return jsonb_build_object('status','not_admitted'); end if;

  -- The old classifier is client-wide. Only a unique latest inbound that
  -- can be bound to an actual conversation is eligible for this first slice.
  select t.source,t.source_id,t.occurred_at into v_item
  from crm_private.client_timeline_items(j.artist_id,j.client_id) t
  where t.direction='inbound'
  order by t.occurred_at desc,t.source_id desc limit 1;
  if not found or v_item.source<>'communication' or v_item.occurred_at is null
    or (select count(*) from crm_private.client_timeline_items(j.artist_id,j.client_id) t
        where t.direction='inbound' and t.occurred_at=v_item.occurred_at)<>1
  then return jsonb_build_object('status','not_admitted'); end if;

  select c.id into v_conv from public.communication_messages m
  join public.communication_conversations c on c.id=m.conversation_id and c.artist_id=m.artist_id
  where m.id=v_item.source_id and c.artist_id=j.artist_id and c.client_id=j.client_id
    and m.direction='inbound' and m.message_type='text' and nullif(btrim(m.body),'') is not null
    and coalesce(m.attachments,'[]'::jsonb)='[]'::jsonb;
  if not found then return jsonb_build_object('status','not_admitted'); end if;
  select * into v_event from crm_private.reply_event_snapshot_v1(j.artist_id,v_conv);
  if not found or v_event.event_id is distinct from v_item.source_id
  then return jsonb_build_object('status','not_admitted'); end if;

  select m.id,coalesce(m.sent_at,m.provider_timestamp,m.created_at) as sent_at into v_prior
  from public.communication_messages m
  where m.conversation_id=v_conv and m.artist_id=j.artist_id and m.direction='outbound'
    and m.origin in ('crm','provider_app') and m.status in ('sent','delivered','read')
    and crm_private.communication_event_is_actionable(m.message_type)
  order by coalesce(m.sent_at,m.provider_timestamp,m.created_at) desc,m.id desc limit 1;
  if not found or v_prior.sent_at>=v_event.event_at
    or not exists(select 1 from public.communication_messages m where m.id=v_prior.id
       and m.message_type='text' and nullif(btrim(m.body),'') is not null
       and coalesce(m.attachments,'[]'::jsonb)='[]'::jsonb)
    or (select count(*) from public.communication_messages m
       where m.conversation_id=v_conv and m.artist_id=j.artist_id and m.direction='inbound'
         and crm_private.communication_event_is_actionable(m.message_type)
         and coalesce(m.provider_timestamp,m.created_at)>=v_prior.sent_at)<>1
  then return jsonb_build_object('status','not_admitted'); end if;

  -- Compare the actual projected input receipt against FULL stored text and
  -- deterministic timeline positions. A truncation, dropped turn, wrong
  -- channel, or missing digest cannot silently become a closing decision.
  with ranked as (
    select t.*,row_number() over(order by t.occurred_at desc,t.source_id desc) as pos
    from crm_private.client_timeline_items(j.artist_id,j.client_id) t
  )
  select count(*) into v_matches from ranked t
  where t.source='communication' and t.source_id in (v_event.event_id,v_prior.id)
    and t.pos<=jsonb_array_length(p_timeline)
    and t.body is not null
    and p_timeline->((t.pos-1)::integer)->>'position'=t.pos::text
    and p_timeline->((t.pos-1)::integer)->>'source'=t.source
    and p_timeline->((t.pos-1)::integer)->>'direction'=t.direction
    and p_timeline->((t.pos-1)::integer)->>'occurred_at'=(to_jsonb(t.occurred_at)#>>'{}')
    and p_timeline->((t.pos-1)::integer)->>'sha256'=encode(sha256(convert_to(t.body,'UTF8')),'hex');
  if v_matches<>2 then return jsonb_build_object('status','not_admitted'); end if;

  insert into crm_private.reply_event_captures_v1(job_id,attempt,artist_id,client_id,conversation_id,event_id,revision,watermark)
  values(j.id,j.attempts,j.artist_id,j.client_id,v_conv,v_event.event_id,v_event.revision,j.snapshot_hash)
  on conflict(job_id,attempt) do nothing;
  select id into v_id from crm_private.reply_event_captures_v1 c
  where c.job_id=j.id and c.attempt=j.attempts and c.artist_id=j.artist_id and c.client_id=j.client_id
    and c.conversation_id=v_conv and c.event_id=v_event.event_id and c.revision=v_event.revision
    and c.watermark=j.snapshot_hash;
  if not found then return jsonb_build_object('status','not_admitted'); end if;
  return jsonb_build_object('status','captured','capture_id',v_id);
end;
$fn$;
revoke all on function public.service_capture_reply_event_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.service_capture_reply_event_v1(uuid,uuid,jsonb) to service_role;

create function public.service_record_reply_event_v1(p_job_id uuid,p_capture_id uuid,p_reply_state text)
returns jsonb language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
as $fn$
declare j public.crm_agent_jobs%rowtype; c crm_private.reply_event_captures_v1%rowtype; e record;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  if p_reply_state is null or p_reply_state not in ('reply_required','no_reply_needed') then
    return jsonb_build_object('status','not_admitted');
  end if;
  select * into j from public.crm_agent_jobs where id=p_job_id for update;
  if not found or j.job_type<>'refresh_client_ai_state' or j.status<>'succeeded'
    or j.snapshot_hash is null
    or crm_private.client_ai_scope(j.artist_id,j.client_id) is distinct from j.workspace_id
    or crm_private.client_ai_watermark(j.artist_id,j.client_id) is distinct from j.snapshot_hash
    or exists(select 1 from public.crm_agent_jobs n where n.artist_id=j.artist_id and n.client_id=j.client_id
      and n.job_type=j.job_type and n.created_at>j.created_at)
  then return jsonb_build_object('status','not_admitted'); end if;
  select * into c from crm_private.reply_event_captures_v1
  where id=p_capture_id and job_id=j.id and attempt=j.attempts and artist_id=j.artist_id
    and client_id=j.client_id and watermark=j.snapshot_hash;
  if not found then return jsonb_build_object('status','not_admitted'); end if;
  select * into e from crm_private.reply_event_snapshot_v1(c.artist_id,c.conversation_id);
  if not found or e.event_id is distinct from c.event_id or e.revision is distinct from c.revision then
    return jsonb_build_object('status','not_admitted');
  end if;
  insert into crm_private.reply_event_decisions_v1(capture_id,artist_id,conversation_id,event_id,revision,state)
  values(c.id,c.artist_id,c.conversation_id,c.event_id,c.revision,p_reply_state) on conflict do nothing;
  if not found then return jsonb_build_object('status','already_recorded'); end if;
  return jsonb_build_object('status','recorded');
end;
$fn$;
revoke all on function public.service_record_reply_event_v1(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.service_record_reply_event_v1(uuid,uuid,text) to service_role;

-- Narrow first consumer: exact current classifier capture plus independent
-- closure evidence. Unclear, mixed, unseen, and unclassified requests retain
-- the existing waiting path. Operator reply-required overrides all closure.
create function crm_private.reply_event_no_reply_v1(p_conversation uuid,p_event uuid)
returns boolean language plpgsql stable security definer
set search_path to 'pg_catalog','public','crm_private'
as $fn$
declare
  c public.communication_conversations%rowtype; m public.communication_messages%rowtype;
  e record; v_state text; v_body text; v_prior text;
begin
  select * into c from public.communication_conversations where id=p_conversation;
  if not found or c.state<>'open' or c.client_id is null then return false; end if;
  if not exists(select 1 from crm_private.reply_event_decisions_v1 d
    where d.artist_id=c.artist_id and d.conversation_id=c.id and d.event_id=p_event)
  then return false; end if;
  select * into e from crm_private.reply_event_snapshot_v1(c.artist_id,c.id);
  if not found or e.event_id is distinct from p_event then return false; end if;
  select d.state into v_state from crm_private.reply_event_decisions_v1 d
  where d.artist_id=c.artist_id and d.conversation_id=c.id and d.event_id=p_event and d.revision=e.revision;
  if not found then return false; end if;
  select * into m from public.communication_messages where id=p_event and conversation_id=c.id and artist_id=c.artist_id;
  if not found or m.message_type<>'text' or coalesce(m.attachments,'[]'::jsonb)<>'[]'::jsonb
    or m.body is null or m.body~'[?¿؟]'
    or exists(select 1 from crm_private.client_reply_marks k
      where k.artist_id=c.artist_id and k.client_id=c.client_id and k.message_at=e.event_at
        and k.source='operator' and k.reply_state='reply_required')
  then return false; end if;
  select x.body into v_prior from public.communication_messages x
  where x.conversation_id=c.id and x.artist_id=c.artist_id and x.direction='outbound'
    and x.origin in ('crm','provider_app') and x.status in ('sent','delivered','read')
    and crm_private.communication_event_is_actionable(x.message_type)
  order by coalesce(x.sent_at,x.provider_timestamp,x.created_at) desc,x.id desc limit 1;
  if not found or v_prior is null then return false; end if;
  v_body:=btrim(regexp_replace(lower(m.body),'[[:space:],.!👍🏻🏼🏽🏾🏿]+',' ','g'));
  -- Reuse the existing reviewed closure vocabulary, with thumb modifiers
  -- removed only after the explicit question guard. No unanchored keywords.
  if crm_private.is_closing_message(v_body) then return true; end if;
  -- Positive status answer to an actual wellbeing question. The classifier
  -- must agree; an ambiguous statement remains a normal waiting item.
  if v_state='no_reply_needed' and position('?' in v_prior)>0
    and lower(v_prior)~'\m(how|healing|feeling)\M'
    and v_body~'^(hi (mate )?)?(everything is |i (am|was) |all )?(fine|okay|ok|good)( yesterday| today)? (thank you|thanks)( mate)?$'
  then return true; end if;
  -- Explicit affirmative commitment following a studio cash instruction.
  -- This only overrides a classifier for a complete standalone commitment.
  if lower(v_prior)~'\mplease\M' and lower(v_prior)~'\mcash\M'
    and lower(v_prior)~'\m(payment|balance)\M'
    and lower(v_prior)!~'\m(not|never|no|instead|don''t|cannot)\M'
    and v_body~'^(hi (mate )?)?(no problem |okay |ok |yes )?(i )?(will |i''ll )(sort|bring|pay) (the )?cash( for (the )?(final payment|balance))?( thanks| thank you)?$'
  then return true; end if;
  return false;
end;
$fn$;
revoke all on function crm_private.reply_event_no_reply_v1(uuid,uuid) from public,anon,authenticated,service_role;

-- A reply-ending acknowledgement in an ongoing exchange is not a new request.
-- Both Today and the unanswered-reply reminder use this internal function.

CREATE OR REPLACE FUNCTION crm_private.conversation_awaiting_reply_since(p_conversation_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
  with latest as (
    select m.id as inbound_id, m.body as inbound_body, m.message_type as inbound_type,
           coalesce(m.provider_timestamp, m.created_at) as inbound_at
    from public.communication_messages m
    where m.conversation_id = p_conversation_id
      and m.direction = 'inbound'
      and crm_private.communication_event_is_actionable(m.message_type)
    order by coalesce(m.provider_timestamp, m.created_at) desc, m.id desc
    limit 1
  )
  select case
    when x.inbound_at is not null
      and x.inbound_at > coalesce(s.studio_at, '-infinity'::timestamptz)
      and crm_private.inbound_message_handled_by_booking(x.inbound_id) is null
      and crm_private.studio_reaction_acknowledged_at(x.inbound_id) is null
      and not crm_private.reply_event_no_reply_v1(p_conversation_id,x.inbound_id)
      and not (
        s.studio_at is not null
        and x.inbound_at <= s.studio_at + interval '24 hours'
        -- An explicit close in an ongoing exchange does not need a second reply.
        -- A classifier can still override ambiguous acknowledgements.
        and (a.is_explicit_close or crm_private.is_short_reply_acknowledgement(x.inbound_body))
        and not exists (
          select 1
          from public.communication_conversations c
          join crm_private.client_reply_marks m
            on m.artist_id = c.artist_id and m.client_id = c.client_id
          where c.id = p_conversation_id
            and c.client_id is not null
            and m.message_at = x.inbound_at
            and m.reply_state = 'reply_required'
            and (m.source is distinct from 'classifier' or not a.is_explicit_close)
        )
      )
    then x.inbound_at
  end
  from latest x
  cross join lateral (
    select crm_private.conversation_last_studio_reply_at(p_conversation_id) as studio_at
  ) s
  cross join lateral (
    select coalesce(
      x.inbound_type = 'text'
      and btrim(regexp_replace(lower(x.inbound_body), '[[:space:].!,]+', ' ', 'g'))
        ~ '^((ok(ay)? )?(mate )?(thanks|thank you|cheers)( mate)?|never mind i found (it|the (button|door|exit|entrance))( (ha ha|haha))?( (thanks|thank you|cheers))?)$',
      false
    ) as is_explicit_close
  ) a;
$function$;

-- END EXTRACTABLE SERVER CANDIDATE.
-- Exercise the actual installed waiting and claim functions in the same
-- rollback transaction. The candidate is not activated in any environment.
select ok(not has_function_privilege('anon','public.service_capture_reply_event_v1(uuid,uuid,jsonb)','execute')
  and not has_function_privilege('authenticated','public.service_record_reply_event_v1(uuid,uuid,text)','execute')
  and has_function_privilege('service_role','public.service_capture_reply_event_v1(uuid,uuid,jsonb)','execute')
  and not has_table_privilege('authenticated','crm_private.reply_event_decisions_v1','select'),
  'new capture and record endpoints are service-only and decisions private');

select pg_temp.seed_case(4,'c1639000-0000-4000-8000-000000000004','Hi mate, I was okay yesterday thank you.','2026-10-01 05:00:00+00');
select pg_temp.seed_case(5,'c1639000-0000-4000-8000-000000000005','Thank you and see you soon 👍🏽','2026-10-01 05:00:00+00');
select pg_temp.seed_case(6,'c1639000-0000-4000-8000-000000000006','Hi no problem will sort cash for final payment','2026-10-01 05:00:00+00');
select pg_temp.seed_case(7,'c1639000-0000-4000-8000-000000000007','Thank you, could we change Friday?','2026-10-01 05:00:00+00');
select pg_temp.seed_case(8,'c1639000-0000-4000-8000-000000000008','Fine thanks.','2026-10-01 05:00:00+00');
select pg_temp.seed_case(9,'c1639000-0000-4000-8000-000000000009','Thank you and see you soon','2026-10-01 05:00:00+00');
-- Use the local test database's own artist binding. If the canonical test
-- fixture has an inactive binding, enable it only in this rolled-back test.
do $fn$
declare v_key text; a uuid:='a1111111-1111-4111-8111-111111111111';
begin
  select integration_key into v_key from public.artist_integrations
  where artist_id=a and integration_type='whatsapp' order by is_enabled desc,id limit 1;
  if not found then
    select slug||'-reply1639-test' into v_key from public.artists where id=a;
    insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,is_enabled,configuration)
    values(a,'whatsapp','meta_cloud_api',v_key,true,'{}'::jsonb);
  else
    update public.artist_integrations set is_enabled=true
      where artist_id=a and integration_type='whatsapp' and integration_key=v_key and not is_enabled;
  end if;
  update public.communication_conversations set integration_key=v_key
    where id in (select conversation from reply_scope_cases where n>=4);
end;
$fn$;
update public.communication_messages set body='How is it healing?'
  where conversation_id in(select conversation from reply_scope_cases where n in (4,8)) and direction='outbound';
update public.communication_messages set body='Please bring cash for the final payment.'
  where conversation_id=(select conversation from reply_scope_cases where n=6) and direction='outbound';
update public.communication_messages set body=repeat('x',1000)||' How is it healing?'
  where conversation_id=(select conversation from reply_scope_cases where n=8) and direction='outbound';

create temp table job_cases(n integer primary key,job_id uuid,lease uuid,receipt jsonb,capture uuid);
insert into job_cases(n,job_id,lease)
select n,gen_random_uuid(),gen_random_uuid() from reply_scope_cases where n>=4;
insert into public.crm_agent_jobs(id,artist_id,workspace_id,client_id,job_type,source_event_id,status,attempts,lease_token,lease_until,snapshot_hash)
select j.job_id,s.artist,a.workspace_id,s.client,'refresh_client_ai_state','reply1639:'||j.n,
  'processing',1,j.lease,clock_timestamp()+interval '5 minutes',crm_private.client_ai_watermark(s.artist,s.client)
from job_cases j join reply_scope_cases s using(n) join public.artists a on a.id=s.artist;
-- Exactly the production SQL projection's timestamp/ordering; SHA-256 of the
-- 1000-character DB preview simulates the actual Worker receipt. Node CI
-- separately exercises the real Worker projector and further truncation.
set local timezone='UTC';
update job_cases j set receipt=(
  select jsonb_agg(jsonb_build_object('position',t.pos,'source',t.source,'direction',t.direction,
    'occurred_at',to_jsonb(t.occurred_at)#>>'{}','sha256',encode(sha256(convert_to(left(t.body,1000),'UTF8')),'hex')) order by t.pos)
  from (select u.*,row_number() over(order by u.occurred_at desc,u.source_id desc) pos
    from reply_scope_cases s cross join lateral crm_private.client_timeline_items(s.artist,s.client) u
    where s.n=j.n order by u.occurred_at desc,u.source_id desc limit 20) t
);
select is(public.service_capture_reply_event_v1(job_id,gen_random_uuid(),receipt)->>'status','not_admitted',
  'incorrect lease cannot capture a decision') from job_cases where n=4;
select is(public.service_capture_reply_event_v1(job_id,lease,jsonb_set(receipt,'{0,sha256}','"invalid"'))->>'status','not_admitted',
  'altered actual prompt digest cannot authorize closure') from job_cases where n=4;
select is(public.service_capture_reply_event_v1(job_id,lease,'[]'::jsonb)->>'status','not_admitted',
  'dropped prompt context cannot authorize closure') from job_cases where n=4;
select is(public.service_capture_reply_event_v1(job_id,lease,receipt)->>'status','not_admitted',
  'stored outbound longer than actual projection cannot be admitted') from job_cases where n=8;

update job_cases set capture=(public.service_capture_reply_event_v1(job_id,lease,receipt)->>'capture_id')::uuid where n in(4,5,6,7,9);
select is((select count(*)::integer from job_cases where capture is not null),5,
  'five complete actual-context captures are admitted');
select is(public.service_capture_reply_event_v1(job_id,lease,receipt)->>'capture_id',capture::text,
  'same attempt capture is idempotent') from job_cases where n=4;
select is(public.service_record_reply_event_v1(job_id,capture,'no_reply_needed')->>'status','not_admitted',
  'uncompleted job cannot publish closure') from job_cases where n=4;
select ok(crm_private.unanswered_waiting_since('conversation',artist,conversation)=event_at,
  'no closure before successful classification') from reply_scope_cases where n=4;
-- Simulate successful completion of the existing tested job lifecycle;
-- no external model or service completion RPC is invoked by this fixture.
update public.crm_agent_jobs set status='succeeded',lease_token=null,lease_until=null
where id in(select job_id from job_cases where n in(4,5,6,7,9));
select is(public.service_record_reply_event_v1(job_id,gen_random_uuid(),'no_reply_needed')->>'status','not_admitted',
  'unknown capture id cannot publish closure') from job_cases where n=4;
select is(public.service_record_reply_event_v1(job_id,capture,'no_reply_needed')->>'status','recorded',
  'exact completed wellbeing classification becomes bound evidence') from job_cases where n=4;
select is(public.service_record_reply_event_v1(job_id,capture,'reply_required')->>'status','recorded',
  'classifier false positives remain independently checkable') from job_cases where n in(5,6);
select is(public.service_record_reply_event_v1(job_id,capture,'no_reply_needed')->>'status','recorded',
  'classifier result is recorded but mixed question must not be suppressed') from job_cases where n=7;
select is(public.service_record_reply_event_v1(job_id,capture,'no_reply_needed')->>'status','recorded',
  'operator override fixture has current bound mark') from job_cases where n=9;
select is(public.service_record_reply_event_v1(job_id,capture,'reply_required')->>'status','already_recorded',
  'same captured result cannot overwrite its original state') from job_cases where n=4;

select is(crm_private.conversation_awaiting_reply_since(conversation),null::timestamptz,
  'actual shared conversation predicate suppresses completed wellbeing reply') from reply_scope_cases where n=4;
select is(crm_private.unanswered_waiting_since('conversation',artist,conversation),null::timestamptz,
  'actual reminder predicate suppresses the same wellbeing reply') from reply_scope_cases where n=4;
select is(crm_private.unanswered_waiting_since('conversation',artist,conversation),null::timestamptz,
  'standalone farewell with emoji overrides classifier false positive') from reply_scope_cases where n=5;
select is(crm_private.unanswered_waiting_since('conversation',artist,conversation),null::timestamptz,
  'cash confirmation after exact cash instruction overrides classifier false positive') from reply_scope_cases where n=6;
select ok(crm_private.unanswered_waiting_since('conversation',artist,conversation)=event_at,
  'mixed thank-you and genuine appointment question stays actionable') from reply_scope_cases where n=7;
select ok(crm_private.unanswered_waiting_since('conversation',artist,conversation)=event_at,
  'incomplete context keeps normal waiting behavior') from reply_scope_cases where n=8;
insert into crm_private.client_reply_marks(artist_id,client_id,message_at,reply_state,source)
select artist,client,event_at,'reply_required','operator' from reply_scope_cases where n=9;
select ok(crm_private.unanswered_waiting_since('conversation',artist,conversation)=event_at,
  'operator explicit reply request overrides exact classifier closure') from reply_scope_cases where n=9;

-- Claim-time predicate uses the very same current decision. No actual
-- notification/outbox row is created in this test.
select ok(not crm_private.unanswered_reminder_is_current(
  jsonb_populate_record(null::public.notifications,jsonb_build_object(
    'notification_type','client.reply_overdue','artist_id',artist,'entity_type','conversation','entity_id',conversation,
    'dedupe_key','unanswered:conversation:'||conversation::text||':'||floor(extract(epoch from event_at))::bigint||':6h:synthetic')),
  '2026-10-01 12:00:00+00'::timestamptz),
  'actual claim predicate rejects queued closure reminder') from reply_scope_cases where n=4;
select ok(crm_private.unanswered_reminder_is_current(
  jsonb_populate_record(null::public.notifications,jsonb_build_object(
    'notification_type','client.reply_overdue','artist_id',artist,'entity_type','conversation','entity_id',conversation,
    'dedupe_key','unanswered:conversation:'||conversation::text||':'||floor(extract(epoch from event_at))::bigint||':6h:synthetic')),
  '2026-10-01 12:00:00+00'::timestamptz),
  'actual claim predicate still permits genuine appointment question') from reply_scope_cases where n=7;
update public.communication_messages set body='Fine thanks. Could we move Friday?'
  where id=(select event from reply_scope_cases where n=4);
select ok(crm_private.unanswered_waiting_since('conversation',artist,conversation)=event_at,
  'edited event invalidates bound closure and reopens actual waiting predicate') from reply_scope_cases where n=4;

select * from finish(true);
rollback;
