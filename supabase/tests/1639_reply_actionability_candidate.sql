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

-- Exact read-only resolver from specs/1639-reply-actionability/automation-evidence-query.sql.
-- Installed solely in this disposable rollback transaction.
create function crm_private.reply_automation_no_reply_v1(p_conversation_id uuid,p_event_id uuid)
returns boolean language sql stable security definer
set search_path to 'pg_catalog','public','crm_private'
as $automation_evidence$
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
select coalesce(count(*)=1 and bool_and(current_closes and prior_covered),false) from resolved;

$automation_evidence$;
revoke all on function crm_private.reply_automation_no_reply_v1(uuid,uuid) from public,anon,authenticated,service_role;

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
      and not crm_private.reply_automation_no_reply_v1(p_conversation_id,x.inbound_id)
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


-- Preserve the exact base's set-based Today plan and apply the same guards.
CREATE OR REPLACE FUNCTION crm_private.pulse_items(p_artist_id uuid, p_include_finance boolean, p_include_integrations boolean, p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
  with now_ as (select coalesce(p_now, clock_timestamp()) as t),
  acks as (
    select a.item_kind, a.entity_id, a.observed_at, a.resurface_at
    from public.attention_acknowledgements a where a.artist_id = p_artist_id
  ),
  att as materialized (
    select * from crm_private.pulse_attention_batch(p_artist_id, (select t from now_))
  ),
  -- Visits whose actual outcome the artist has not confirmed (or postponed).
  visit_due as materialized (
    select * from crm_private.visit_outcome_due(p_artist_id, (select t from now_))
  ),
  live_sessions as (
    select s.* from public.sessions s
    where s.artist_id = p_artist_id and s.cancelled_at is null
      and s.status in ('draft', 'proposed', 'confirmed')
  ),
  conv_scope as materialized (
    select c.* from public.communication_conversations c
    where c.artist_id = p_artist_id and c.state = 'open'
  ),
  conv_latest as materialized (
    select c.id as conversation_id, m.id as inbound_id, m.body as inbound_body,
           m.message_type as inbound_type, coalesce(m.provider_timestamp,m.created_at) as inbound_at
    from conv_scope c join lateral (
      select m.id,m.body,m.message_type,m.provider_timestamp,m.created_at
      from public.communication_messages m
      where m.conversation_id=c.id and m.direction='inbound'
        and crm_private.communication_event_is_actionable(m.message_type)
      order by coalesce(m.provider_timestamp,m.created_at) desc,m.id desc limit 1
    ) m on true
  ),
  conv_studio as materialized (
    select x.*,crm_private.conversation_last_studio_reply_at(x.conversation_id) as studio_at,
      coalesce(x.inbound_type='text' and
        btrim(regexp_replace(lower(x.inbound_body),'[[:space:].!,]+',' ','g')) ~ '^((ok(ay)? )?(mate )?(thanks|thank you|cheers)( mate)?|never mind i found (it|the (button|door|exit|entrance))( (ha ha|haha))?( (thanks|thank you|cheers))?)$',false) as is_explicit_close
    from conv_latest x
  ),
  conv_reply as materialized (
    select x.conversation_id, case
      when x.inbound_at is not null
        and x.inbound_at > coalesce(x.studio_at,'-infinity'::timestamptz)
        and crm_private.inbound_message_handled_by_booking(x.inbound_id) is null
        and crm_private.studio_reaction_acknowledged_at(x.inbound_id) is null
        and not crm_private.reply_event_no_reply_v1(x.conversation_id,x.inbound_id)
        and not crm_private.reply_automation_no_reply_v1(x.conversation_id,x.inbound_id)
        and not (
          x.studio_at is not null and x.inbound_at <= x.studio_at + interval '24 hours'
          and (x.is_explicit_close or crm_private.is_short_reply_acknowledgement(x.inbound_body))
          and not exists (
            select 1 from conv_scope c
            join crm_private.client_reply_marks m on m.artist_id=c.artist_id and m.client_id=c.client_id
            where c.id=x.conversation_id and c.client_id is not null
              and m.message_at=x.inbound_at and m.reply_state='reply_required'
              and (m.source is distinct from 'classifier' or not x.is_explicit_close)
          )
        ) then x.inbound_at end as awaiting_since
    from conv_studio x
  ),
  conv as (
    select c.*,r.awaiting_since from conv_scope c
    left join conv_reply r on r.conversation_id=c.id
  ),
  -- Email grouped the way the Inbox groups it: one row per real conversation.
  email_threads as (
    select
      case when m.enquiry_id is not null then 'enquiry-' || m.enquiry_id
           when m.client_id is not null then 'client-' || m.client_id
           else 'message-' || m.id end as thread_key,
      m.*
    from public.email_messages m
    where m.artist_id = p_artist_id
  ),
  email_thread_state as (
    select t.thread_key,
      bool_or(t.status = 'failed') as send_failed,
      bool_or(t.status = 'draft' and t.created_by_kind = 'human') as awaiting_approval,
      max(t.created_at) as last_activity_at,
      (array_agg(t.subject order by t.created_at desc, t.id desc))[1] as subject,
      (array_agg(t.client_id order by t.created_at desc, t.id desc))[1] as client_id,
      (array_agg(t.to_email order by t.created_at desc, t.id desc))[1] as to_email
    from email_threads t
    where t.thread_key not like 'message-%'
    group by t.thread_key
  ),
  -- Manual follow-ups by the client they concern: directly, or through the
  -- enquiry or project they were created on.
  client_follow_ups as (
    select coalesce(f.client_id, e.client_id, p.client_id) as client_id, f.status,
           coalesce(f.completed_at, f.cancelled_at) as closed_at
    from public.follow_ups f
    left join public.enquiries e on e.id = f.enquiry_id
    left join public.projects p on p.id = f.project_id
    where f.artist_id = p_artist_id
  ),
  raw as (
    -- A client asking to move a booked time.
    select 'reschedule_requested'::text as kind, 'reschedule-' || s.id as key, s.client_id,
           null::text as subject, '/appointments/' || s.id as href, s.start_at as at, null::text as detail,
           'client_asked_to_reschedule'::text as reason, null::jsonb as ack
    from live_sessions s
    where s.client_response = 'reschedule_requested' and s.start_at >= (select t from now_)

    union all
    -- One card per visit: what happened, how long, what was paid.
    select 'visit_outcome', 'visit-outcome-' || v.session_id, v.client_id, null,
           '/appointments/' || v.session_id, v.end_at, v.appointment_type::text,
           case when v.status = 'completed' then 'visit_outcome_auto_completed'
                else 'visit_outcome_unconfirmed' end,
           null
    from visit_due v

    union all
    -- Linked conversation whose newest actionable inbound the studio has
    -- not answered (crm_private.conversation_awaiting_reply_since).
    select 'reply', 'reply-' || c.id, c.client_id,
           coalesce(c.external_display_label, c.external_username),
           '/inbox/' || c.id, c.awaiting_since, c.channel::text,
           'client_message_unanswered',
           jsonb_build_object('kind', 'conversation_reply', 'entity_id', c.id, 'observed_at', c.awaiting_since)
    from conv c
    where c.awaiting_since is not null
      and (c.client_id is not null or c.enquiry_id is not null)

    union all
    -- A known client whose newest Gmail message is inbound.
    select 'reply', 'gmail-' || g.client_id, g.client_id, null,
           '/inbox/email/client-' || g.client_id, g.last_message_at, left(g.subject, 120),
           'client_email_unanswered',
           case when g.last_message_at is not null then
             jsonb_build_object('kind', 'gmail_reply', 'entity_id', g.client_id, 'observed_at', g.last_message_at)
           end
    from public.gmail_client_metadata_snapshots g
    where g.artist_id = p_artist_id and g.direction = 'inbound'
      -- Read-only inbox snapshots must never resurface archived clients.
      -- SECURITY DEFINER bypasses the Gmail table RLS policy, so this must
      -- be explicit here as well; do not delete any historical emails.
      and exists (
        select 1 from public.clients gc
        where gc.id = g.client_id and gc.archived_at is null
      )

    union all
    -- Email the CRM failed to send or a person drafted and nobody approved.
    select case when e.send_failed then 'email_send_failed' else 'email_draft_to_approve' end,
           'email-' || e.thread_key, e.client_id, left(e.to_email, 120),
           '/inbox/email/' || e.thread_key, e.last_activity_at, left(e.subject, 120),
           case when e.send_failed then 'email_not_delivered' else 'email_awaiting_approval' end, null
    from email_thread_state e
    where e.send_failed or e.awaiting_approval

    union all
    -- Contradictory authoritative facts (Phase 2 detectors).
    select 'conflict', 'conflict-' || at.client_id || '-' || code, at.client_id, null,
           '/clients/' || at.client_id, null, code, code, null
    from att at, jsonb_array_elements_text(at.a -> 'conflicts') code
    where code <> 'ai_brief_stale'
      -- An unresolved past visit already has its own outcome card.
      and not (code = 'past_session_unresolved'
               and exists (select 1 from visit_due v where v.client_id = at.client_id))

    union all
    -- Money that landed and only needs agreeing with.
    select 'payment_to_confirm', 'payment-' || r.id, pr.client_id, null, '/payments', r.occurred_at,
           r.amount::text || ' ' || r.currency, 'payment_received_unconfirmed', null
    from public.payment_reconciliation_candidates r
    join public.payment_requests pr
      on pr.id = coalesce(r.matched_payment_request_id, r.suggested_payment_request_id)
    where p_include_finance and r.artist_id = p_artist_id
      and r.provider = 'monzo_easy_bank_transfer'
      and r.status in ('matched', 'candidate')
      -- A verified bank transfer can be linked to an already-booked manual receipt.
      -- Such evidence is settled, not an outstanding action, and must not be counted twice.
      and not exists (select 1 from public.monzo_recorded_receipt_links l
                      where l.candidate_id = r.id and l.artist_id = r.artist_id)
      and not exists (select 1 from public.payment_transactions t
                      where t.provider = r.provider and t.provider_transaction_id = r.provider_transaction_id
                        and t.status = 'succeeded')

    union all
    -- A proposed appointment nobody confirmed.
    select 'unconfirmed_appointment', 'unconfirmed-' || s.id, s.client_id, null, '/appointments/' || s.id,
           s.start_at, null, 'appointment_not_confirmed', null
    from live_sessions s
    where s.status in ('draft', 'proposed') and s.start_at >= (select t from now_)

    union all
    -- A booked session whose deposit is outstanding. A merely requested
    -- deposit waits until the session is within the week ahead.
    select 'deposit_outstanding', 'deposit-' || p.id, p.client_id, null, '/projects/' || p.id, nxt.start_at,
           p.deposit_status::text, 'deposit_not_received_for_booking',
           jsonb_build_object('kind', 'deposit_outstanding', 'entity_id', p.id, 'observed_at', p.updated_at)
    from public.projects p
    join lateral (
      select min(s.start_at) as start_at from live_sessions s
      where s.project_id = p.id and s.start_at >= (select t from now_)
    ) nxt on nxt.start_at is not null
    where p.artist_id = p_artist_id
      and p.deposit_status not in ('paid', 'not_required')
      and (p.deposit_status <> 'requested' or nxt.start_at < (select t from now_) + interval '8 days')

    union all
    -- A new enquiry the artist has not answered yet. A person's unsent draft
    -- or a failed send for it is already its own item above.
    select 'new_enquiry', 'enquiry-' || e.id, e.client_id, null, '/enquiries/' || e.id, e.created_at,
           e.project_type, 'new_enquiry_untouched',
           jsonb_build_object('kind', 'new_enquiry', 'entity_id', e.id, 'observed_at', e.created_at)
    from public.enquiries e
    where e.artist_id = p_artist_id and e.archived_at is null and e.status = 'new'
      and e.intake_state = 'complete'
      and not exists (select 1 from public.projects p where p.enquiry_id = e.id)
      and not exists (select 1 from public.sessions s where s.enquiry_id = e.id)
      and not crm_private.enquiry_has_artist_reply(e.id, (select t from now_))
      and not exists (select 1 from email_threads m
                      where m.thread_key in ('enquiry-' || e.id, 'client-' || e.client_id)
                        and m.created_at >= e.created_at
                        and ((m.status = 'draft' and m.created_by_kind = 'human') or m.status = 'failed'))

    union all
    -- Messages from somebody the CRM cannot name yet, as one row. Deciding
    -- who they are is Inbox work; Today only says how many wait. A
    -- personal (not_crm) conversation and one handled outside the CRM for
    -- its current actionable inbound do not count.
    select 'unmatched_inbound', 'unmatched-inbound', null, null, '/inbox?view=unmatched',
           max(c.awaiting_since), count(*)::text, 'unknown_sender_unanswered', null
    from conv c
    where c.client_id is null and c.enquiry_id is null
      and c.awaiting_since is not null
      and not crm_private.conversation_hidden_as_not_crm(c.not_crm_at, c.client_id, c.enquiry_id)
      and not exists (select 1 from acks k
                      where k.item_kind = 'conversation_reply' and k.entity_id = c.id
                        and k.observed_at >= c.awaiting_since)
    having count(*) > 0

    union all
    -- An open project whose latest past tattoo session left work to do, and
    -- nothing is booked next on it. "Work complete" never shows; an unknown
    -- result shows only once the visit outcome card no longer covers it.
    -- Putting the project on hold, closing it, booking a session or adding a
    -- follow-up removes the row: there is no separate dismissal.
    select 'next_session_missing', 'next-session-' || p.id, p.client_id, null,
           '/projects/' || p.id, ls.start_at, left(p.title, 120),
           case when ls.outcome = 'no_show' or ls.status = 'no_show' then 'no_show_not_rebooked'
                when ls.outcome = 'cancelled' then 'visit_cancelled_not_rebooked'
                when ls.work_result = 'touch_up_needed' then 'touch_up_not_booked'
                when ls.work_result = 'next_session_needed' then 'next_session_not_booked'
                else 'last_session_result_unknown' end,
           null
    from public.projects p
    join lateral (
      select s.id, s.start_at, s.status, vo.outcome, vo.work_result
      from public.sessions s
      left join public.visit_outcomes vo on vo.session_id = s.id and vo.state = 'confirmed'
      where s.project_id = p.id and s.artist_id = p_artist_id
        and s.appointment_type in ('tattoo_session', 'touch_up')
        -- A visit recorded as "cancelled" through its outcome card is
        -- cancelled by apply_visit_status, yet it still left the work undone.
        and ((s.cancelled_at is null and s.status in ('confirmed', 'completed', 'no_show'))
             or vo.outcome = 'cancelled')
        and s.end_at < (select t from now_)
      order by s.start_at desc, s.id desc
      limit 1
    ) ls on true
    where p.artist_id = p_artist_id and p.archived_at is null
      and p.status in ('draft', 'active')
      and (ls.outcome is null or ls.outcome in ('no_show', 'cancelled')
           or ls.work_result in ('next_session_needed', 'touch_up_needed'))
      and not exists (select 1 from live_sessions n
                      where n.project_id = p.id and n.end_at >= (select t from now_))
      -- An unconfirmed visit has its own card; "later" on it is respected.
      and not exists (select 1 from visit_due v where v.session_id = ls.id)
      and not exists (select 1 from public.visit_outcomes d
                      where d.session_id = ls.id and d.state = 'deferred'
                        and d.deferred_until > (select t from now_))
      and not exists (select 1 from public.follow_ups f
                      where f.artist_id = p_artist_id and f.status = 'open'
                        and (f.project_id = p.id or f.client_id = p.client_id))
      and exists (select 1 from public.clients pc
                  where pc.id = p.client_id and pc.archived_at is null)

    union all
    -- Operator follow-ups past due.
    select 'overdue_follow_up', 'follow-up-' || f.id, f.client_id, left(f.subject, 120),
           case when f.enquiry_id is not null then '/enquiries/' || f.enquiry_id
                when f.project_id is not null then '/projects/' || f.project_id
                when f.client_id is not null then '/clients/' || f.client_id end,
           f.due_at, null, 'follow_up_overdue', null
    from public.follow_ups f
    where f.artist_id = p_artist_id and f.status = 'open' and f.due_at < (select t from now_)

    union all
    -- The studio's last message is unanswered: one item per cycle. The 7-day
    -- and 21-day kinds share the acknowledgement keyed by the cycle, so a
    -- decision taken on day 7 still holds on day 21.
    select case when at.a ->> 'sla_state' = 'cold' then 'client_cold' else 'client_follow_up_due' end,
           'silent-' || at.client_id, at.client_id, null, '/clients/' || at.client_id,
           (at.a ->> 'last_outbound_at')::timestamptz, at.a ->> 'workflow_stage', at.a ->> 'sla_reason',
           jsonb_build_object('kind', 'client_silence', 'entity_id', at.client_id,
                              'observed_at', (at.a ->> 'last_outbound_at')::timestamptz)
    from att at
    where at.a ->> 'sla_reason' in ('client_follow_up_due', 'client_silent')
      and at.a ->> 'last_outbound_at' is not null
      -- A manual follow-up: open, or completed/cancelled during this cycle.
      and not exists (
        select 1 from client_follow_ups f
        where f.client_id = at.client_id
          and (f.status = 'open' or f.closed_at >= (at.a ->> 'last_outbound_at')::timestamptz))
      -- A proposed appointment already has its own row.
      and not exists (
        select 1 from live_sessions s
        where s.client_id = at.client_id and s.status in ('draft', 'proposed')
          and s.start_at >= (select t from now_))
      -- A paid deposit: the next step is the studio's.
      and not exists (
        select 1 from public.projects p
        where p.artist_id = p_artist_id and p.client_id = at.client_id and p.archived_at is null
          and p.status in ('draft', 'active', 'on_hold') and p.deposit_status = 'paid')

    union all
    -- Integration failures, grouped: the detail belongs on the integrations screen.
    select 'integration_failure', 'integration-failures', null, null, '/integrations', null,
           count(*)::text, 'integration_jobs_failed', null
    from public.integration_outbox o
    where p_include_integrations and o.artist_id = p_artist_id and o.status in ('failed', 'dead')
      -- Operator-cancelled attempts are terminal by choice, not provider failures.
      -- Keep the audit rows but never require corrective action for them.
      and coalesce(o.last_error_code, '') not in
          ('operator_cancelled', 'cancelled_by_artist_for_direct_gmail_send')
    having count(*) > 0
  ),
  visible as (
    select r.* from raw r
    where r.ack is null
       or not exists (select 1 from acks k
                      where k.item_kind = r.ack ->> 'kind'
                        and k.entity_id = (r.ack ->> 'entity_id')::uuid
                        and k.observed_at >= (r.ack ->> 'observed_at')::timestamptz
                        -- "Not now" covers the cycle until its time comes.
                        and (k.resurface_at is null or k.resurface_at > (select t from now_)))
  ),
  ranked as (
    select r.*, crm_private.pulse_rank(r.kind) as rank,
      -- Consequence: a booked or paying client's delay outranks a lead's.
      case when (at.a ->> 'workflow_stage') in ('booked', 'scheduling', 'deposit_pending') then 0 else 1 end as tier,
      (select jsonb_build_object('id', n.id, 'action_type', n.action_type, 'reason', left(n.reason, 300))
       from public.client_ai_next_actions n
       where n.artist_id = p_artist_id and n.client_id = r.client_id and n.status = 'open'
       order by n.created_at desc limit 1) as ai_suggestion,
      at.a ->> 'sla_state' as sla_state,
      case when r.kind in ('client_follow_up_due', 'client_cold')
        then crm_private.client_silence_context(p_artist_id, r.client_id, r.at) end as context
    from visible r
    left join att at on at.client_id = r.client_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', r.key, 'kind', r.kind, 'section', crm_private.pulse_section(r.kind), 'reason', r.reason,
    'artist_id', p_artist_id, 'client_id', r.client_id,
    'subject', coalesce(left(c.full_name, 80), r.subject),
    'href', case
      when r.context ->> 'conversation_id' is not null then '/inbox/' || (r.context ->> 'conversation_id')
      when r.context ->> 'channel' = 'email' then '/inbox/email/client-' || r.client_id
      else r.href end,
    'at', r.at, 'detail', r.detail, 'sla_state', r.sla_state,
    'ai_suggestion', r.ai_suggestion, 'acknowledgement', r.ack,
    'context', r.context,
    'rank', r.rank, 'tier', r.tier,
    'urgent', r.rank <= 35 or r.sla_state = 'overdue'
  ) order by r.rank, r.tier, r.at nulls last, r.key), '[]'::jsonb)
  from ranked r
  left join public.clients c on c.id = r.client_id;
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
    select slug||'-staging' into v_key from public.artists where id=a;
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


-- Today must not reintroduce a conversation closed by the shared predicate.
select ok(not exists(select 1 from jsonb_array_elements(crm_private.pulse_items(artist,false,false,'2026-10-01 12:00:00+00')) x
  where x->>'key'='reply-'||conversation::text),
  'Today omits an exact bound farewell, same as notification') from reply_scope_cases where n=5;
select ok(exists(select 1 from jsonb_array_elements(crm_private.pulse_items(artist,false,false,'2026-10-01 12:00:00+00')) x
  where x->>'key'='reply-'||conversation::text),
  'Today retains the genuine question') from reply_scope_cases where n=7;
select ok(not has_function_privilege('anon','crm_private.reply_automation_no_reply_v1(uuid,uuid)','execute')
 and not has_function_privilege('authenticated','crm_private.reply_automation_no_reply_v1(uuid,uuid)','execute'),
 'typed delivery proof helper is internal only');

-- Real grouped payment/card generation setup from canonical test 3383.
-- All rows and simulated provider success stay in this transaction.

insert into auth.users(id,email) values
 ('c7111111-1111-4111-8111-111111111111','group-cards-owner@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('c7111111-1111-4111-8111-111111111111','group-cards-owner@example.test','Group Cards Owner','owner',true);
update public.artist_memberships set access_level='owner',can_view_finance=true,
 can_manage_finance=true,can_manage_sessions=true,can_manage_integrations=true,is_active=true
where profile_id='c7111111-1111-4111-8111-111111111111'
 and artist_id='a1111111-1111-4111-8111-111111111111';

insert into public.clients(id,full_name,email,phone) values
 ('c7121111-1111-4111-8111-111111111111','Synthetic Group Card','group-card-client@example.test','+447700900611');
insert into public.enquiries(
 id,client_id,artist_id,reference_number,idempotency_key,intake_fingerprint,status,
 intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at
) values (
 'c7171111-1111-4111-8111-111111111111','c7121111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111','PENDING',
 'c7172222-2222-4222-8222-222222222222',repeat('7',64),'accepted','complete',
 'Synthetic Group Card','group-card-client@example.test','2026-08-05',now()
);
insert into public.projects(id,client_id,enquiry_id,artist_id,title,status,currency) values
 ('c7131111-1111-4111-8111-111111111111',
 'c7121111-1111-4111-8111-111111111111',
 'c7171111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111','Group confirmation fixture','active','GBP');
insert into crm_private.gmail_thread_contexts(artist_id,client_id,enquiry_id,provider_thread_id,subject,created_at,updated_at)
values ('a1111111-1111-4111-8111-111111111111',
 'c7121111-1111-4111-8111-111111111111',
 'c7171111-1111-4111-8111-111111111111','group-card-synthetic-thread','Tattoo booking',now()-interval '2 days',now()-interval '2 days');

insert into public.sessions(id,client_id,project_id,artist_id,appointment_type,status,
 start_at,end_at,duration_hours,price,currency) values
 ('c7141111-1111-4111-8111-111111111111','c7121111-1111-4111-8111-111111111111',
 'c7131111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
 'tattoo_session','confirmed',date_trunc('day',now())+interval '80 days 11 hours',
 date_trunc('day',now())+interval '80 days 18 hours',7,980,'GBP'),
 ('c7142222-2222-4222-8222-222222222222','c7121111-1111-4111-8111-111111111111',
 'c7131111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
 'tattoo_session','confirmed',date_trunc('day',now())+interval '81 days 11 hours',
 date_trunc('day',now())+interval '81 days 18 hours',7,910,'GBP'),
 ('c7143333-3333-4333-8333-333333333333','c7121111-1111-4111-8111-111111111111',
 'c7131111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
 'tattoo_session','confirmed',date_trunc('day',now())+interval '82 days 11 hours',
 date_trunc('day',now())+interval '82 days 18 hours',7,560,'GBP');





-- Rollback-only provider metadata, never actual approval or a real send.
update public.artist_integrations set is_enabled=false
where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='whatsapp';
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
select 'a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}'::jsonb,true
where not exists(select 1 from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='whatsapp' and integration_key='vladimir-production');
update public.artist_integrations set is_enabled=true
where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='whatsapp' and integration_key='vladimir-production';
update crm_private.booking_card_artist_settings
set email_enabled=true,whatsapp_enabled=true,instagram_enabled=false,
 whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4',whatsapp_tattoo_template_status='APPROVED',
 whatsapp_consultation_template_name='booking_card_consultation_v3',whatsapp_consultation_template_status='APPROVED',
 whatsapp_template_language='en_GB',appointment_start_from=null
where artist_id='a1111111-1111-4111-8111-111111111111';
insert into crm_private.whatsapp_template_proposals(artist_id,kind,template_name,template_language,approval_status,provider_template_id,verified_at)
values ('a1111111-1111-4111-8111-111111111111','booking_tattoo_cash_clean','booking_card_tattoo_cash_v4','en_GB','APPROVED','123456789012345',now())
on conflict(artist_id,kind) do update set template_name=excluded.template_name,template_language=excluded.template_language,
 approval_status=excluded.approval_status,provider_template_id=excluded.provider_template_id,verified_at=excluded.verified_at;
insert into public.communication_conversations(id,artist_id,channel,integration_key,external_contact_id,client_id,link_state,state)
values ('c7181111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700900611','c7121111-1111-4111-8111-111111111111','linked','open');
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp)
values ('c7181111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','Looking forward to it',now()-interval '1 minute');
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,sent_at,created_at)
values ('c7181111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','outbound','provider_app','sent','text','Please send a screenshot of the payment confirmation.',now()-interval '3 hours',now()-interval '3 hours',now()-interval '3 hours');
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,attachments,provider_timestamp,created_at)
values
 ('c7181111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','Now sending','[]'::jsonb,now()-interval '2 hours',now()-interval '2 hours'),
 ('c7181111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image',null,'[{"kind":"image"}]'::jsonb,now()-interval '90 minutes',now()-interval '90 minutes');

select set_config('request.jwt.claims',
 '{"sub":"c7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
-- Prove the fixture really selects the intended channel before recording money.

select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'studio_direct');
select set_config('request.jwt.claims','{"role":"service_role"}',true);


create temp table typed_card_case as
select b.id card_id,p.communication_message_id message_id,b.artist_id,b.client_id,
 m.conversation_id,o.id outbox_id,gen_random_uuid() event_id
from crm_private.booking_cards b join crm_private.booking_card_whatsapp_payloads p on p.booking_card_id=b.id
join public.communication_messages m on m.id=p.communication_message_id
join public.integration_outbox o on o.communication_message_id=m.id and o.kind='whatsapp_message'
where b.project_id='c7131111-1111-4111-8111-111111111111' and b.superseded_at is null;
select is((select count(*)::integer from typed_card_case),1,'one real grouped WhatsApp card fixture');
update public.artist_integrations i set connected_at=now()-interval '1 day'
from typed_card_case x join public.communication_conversations c on c.id=x.conversation_id
where i.artist_id=c.artist_id and i.integration_key=c.integration_key and i.integration_type='whatsapp';
-- Simulated acceptance of the actual generated message, not a real provider call.
update public.communication_messages m set status='read',provider_message_id='wamid.synthetic_reply_1639',
 sent_at=now()+interval '1 minute',provider_timestamp=now()+interval '1 minute',
 delivered_at=now()+interval '1 minute',read_at=now()+interval '1 minute'
from typed_card_case x where m.id=x.message_id;
update public.integration_outbox o set status='succeeded',attempt_count=1
from typed_card_case x where o.id=x.outbox_id;
update crm_private.booking_card_deliveries d set status='sent',sent_at=now()+interval '1 minute'
from typed_card_case x where d.booking_card_id=x.card_id and d.communication_message_id=x.message_id;
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
select event_id,conversation_id,artist_id,'whatsapp','inbound','contact','received','text',
 'No problem, I will bring cash for the final payment.',now()+interval '2 minutes',now()+interval '2 minutes' from typed_card_case;
select ok(crm_private.reply_automation_no_reply_v1(conversation_id,event_id),
 'typed sent paid booking card resolves exact cash acknowledgement after payment sequence') from typed_card_case;
select is(crm_private.unanswered_waiting_since('conversation',artist_id,conversation_id),null::timestamptz,
 'actual shared notification rule omits the automation acknowledgement') from typed_card_case;
select ok(not exists(select 1 from jsonb_array_elements(crm_private.pulse_items(artist_id,false,false,now()+interval '8 hours')) j
 where j->>'key'='reply-'||conversation_id::text),
 'Today omits the same typed automation acknowledgement') from typed_card_case;

-- Same text, but no successful provider receipt: must not hide a client turn.
update public.integration_outbox o set status='failed' from typed_card_case x where o.id=x.outbox_id;
select ok(not crm_private.reply_automation_no_reply_v1(conversation_id,event_id),
 'failed delivery cannot authorize automation closure') from typed_card_case;
update public.integration_outbox o set status='succeeded' from typed_card_case x where o.id=x.outbox_id;
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
select conversation_id,artist_id,'whatsapp','inbound','contact','received','text',
 'Could you change my appointment to Friday?',now()-interval '10 minutes',now()-interval '10 minutes' from typed_card_case;
select ok(not crm_private.reply_automation_no_reply_v1(conversation_id,event_id),
 'unresolved earlier question is not erased by a booking card') from typed_card_case;
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
select conversation_id,artist_id,'whatsapp','inbound','contact','received','text',
 'Can we change the design?',now()+interval '3 minutes',now()+interval '3 minutes' from typed_card_case;
select ok(not crm_private.reply_automation_no_reply_v1(conversation_id,event_id),
 'new inbound invalidates old automation closure') from typed_card_case;
select ok(crm_private.unanswered_waiting_since('conversation',artist_id,conversation_id)=now()+interval '3 minutes',
 'actual waiting predicate keeps the new question') from typed_card_case;
select ok(exists(select 1 from jsonb_array_elements(crm_private.pulse_items(artist_id,false,false,now()+interval '8 hours')) j
 where j->>'key'='reply-'||conversation_id::text),
 'Today keeps the new genuine question') from typed_card_case;


-- Consultation with real generated card and a location question in the prior
-- exchange. All provider delivery evidence below is simulated, local only.
insert into crm_private.whatsapp_template_proposals(artist_id,kind,template_name,template_language,approval_status,provider_template_id,verified_at)
values ('a1111111-1111-4111-8111-111111111111','booking_consultation_directions','booking_card_consultation_v3','en_GB','APPROVED','123456789012346',now())
on conflict(artist_id,kind) do update set template_name=excluded.template_name,template_language=excluded.template_language,
 approval_status=excluded.approval_status,provider_template_id=excluded.provider_template_id,verified_at=excluded.verified_at;
insert into public.clients(id,full_name,email,phone) values
 ('c1639500-0000-4000-8000-000000000001','Synthetic consultation','consultation-1639@example.test','+447700900639'),
 ('c1639500-0000-4000-8000-000000000002','Synthetic checkin','checkin-1639@example.test','+447700900640');
insert into public.communication_conversations(id,artist_id,channel,integration_key,external_contact_id,client_id,link_state,state)
values
 ('c1639510-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700900639','c1639500-0000-4000-8000-000000000001','linked','open'),
 ('c1639510-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700900640','c1639500-0000-4000-8000-000000000002','linked','open');
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,sent_at,created_at)
values
 ('c1639510-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','outbound','provider_app','sent','text','Tuesday at 11 works for me.',now()-interval '3 hours',now()-interval '3 hours',now()-interval '3 hours'),
 ('c1639510-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','Could I have your address please?',now()-interval '1 hour',null,now()-interval '1 hour'),
 ('c1639510-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','whatsapp','outbound','provider_app','sent','text','When would you like to start the next sleeve?',now()-interval '3 days',now()-interval '3 days',now()-interval '3 days'),
 ('c1639510-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','As soon as we get the design right.',now()-interval '2 days',null,now()-interval '2 days');
insert into public.sessions(id,artist_id,client_id,appointment_type,status,start_at,end_at,duration_hours,currency)
values ('c1639520-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','c1639500-0000-4000-8000-000000000001','in_person_consultation','confirmed',
 date_trunc('day',now())+interval '90 days 11 hours',date_trunc('day',now())+interval '90 days 11 hours 30 minutes',0.5,'GBP');
create temp table typed_consult_case as
select b.id card_id,p.communication_message_id message_id,b.artist_id,b.client_id,
 m.conversation_id,o.id outbox_id,gen_random_uuid() event_id
from crm_private.booking_cards b join crm_private.booking_card_whatsapp_payloads p on p.booking_card_id=b.id
join public.communication_messages m on m.id=p.communication_message_id
join public.integration_outbox o on o.communication_message_id=m.id and o.kind='whatsapp_message'
where b.session_id='c1639520-0000-4000-8000-000000000001' and b.superseded_at is null;
select is((select count(*)::integer from typed_consult_case),1,'real consultation card selected WhatsApp');
update public.communication_messages m set status='read',provider_message_id='wamid.synthetic_reply_consult_1639',
 sent_at=now()+interval '1 minute',provider_timestamp=now()+interval '1 minute',
 delivered_at=now()+interval '1 minute',read_at=now()+interval '1 minute'
from typed_consult_case x where m.id=x.message_id;
update public.integration_outbox o set status='succeeded',attempt_count=1
from typed_consult_case x where o.id=x.outbox_id;
update crm_private.booking_card_deliveries d set status='sent',sent_at=now()+interval '1 minute'
from typed_consult_case x where d.booking_card_id=x.card_id and d.communication_message_id=x.message_id;
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
select event_id,conversation_id,artist_id,'whatsapp','inbound','contact','received','text',
 'Thank you and see you soon 👍🏽',now()+interval '2 minutes',now()+interval '2 minutes' from typed_consult_case;
select ok(crm_private.reply_automation_no_reply_v1(conversation_id,event_id),
 'delivered consultation card with location resolves acknowledgement of address') from typed_consult_case;
select is(crm_private.unanswered_waiting_since('conversation',artist_id,conversation_id),null::timestamptz,
 'consultation acknowledgement omitted from notifications') from typed_consult_case;
select ok(not exists(select 1 from jsonb_array_elements(crm_private.pulse_items(artist_id,false,false,now()+interval '8 hours')) j
 where j->>'key'='reply-'||conversation_id::text),
 'consultation acknowledgement omitted from Today') from typed_consult_case;
select ok(not crm_private.unanswered_reminder_is_current(
 jsonb_populate_record(null::public.notifications,jsonb_build_object(
  'notification_type','client.reply_overdue','artist_id',artist_id,'entity_type','conversation','entity_id',conversation_id,
  'dedupe_key','unanswered:conversation:'||conversation_id::text||':'||floor(extract(epoch from now()+interval '2 minutes'))::bigint||':6h:synthetic')),
 now()+interval '8 hours'), 'consultation acknowledgement cancels queued reminder') from typed_consult_case;
update public.communication_messages m set body='Thank you and see you soon. Can you confirm parking?' from typed_consult_case x where m.id=x.event_id;
select ok(not crm_private.reply_automation_no_reply_v1(conversation_id,event_id),
 'new question in consultation acknowledgement stays actionable') from typed_consult_case;
update public.communication_messages m set body='Thank you and see you soon 👍🏽' from typed_consult_case x where m.id=x.event_id;
-- #1640: an earlier turn is closed only if every clause is a closing phrase.
create temp table consult_bodies(n serial,body text,closes boolean);
insert into consult_bodies(body,closes) values
 ($q$Thanks, I can't make it on that day$q$,false),
 ($q$Thank you, I am running late$q$,false),
 ($q$Thanks. Tell me where to park$q$,false),
 ($q$Great thanks, my skin has a nasty rash$q$,false),
 ($q$Thanks, I have to postpone$q$,false),
 ($q$Excellent. Send me the design before Tuesday$q$,false),
 ($q$Thank you, the time doesn't work for me$q$,false),
 ($q$Thank you so much, see you soon$q$,true),
 ($q$Excellent, now sending it$q$,true),
 ($q$That's great, thanks. Looking forward to it 🙏$q$,true),
 ($q$Perfect and thank you mate$q$,true);
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
select 'c1639590-0000-4000-8000-000000000001',conversation_id,artist_id,'whatsapp','inbound','contact','received','text','x',now()-interval '30 minutes',now()-interval '30 minutes' from typed_consult_case;
create function pg_temp.check_consult_turns() returns setof text language plpgsql as $p$
declare r record; x record;
begin
  select * into x from typed_consult_case;
  for r in select * from consult_bodies order by n loop
    update public.communication_messages set body=r.body where id='c1639590-0000-4000-8000-000000000001';
    return next is(crm_private.reply_automation_no_reply_v1(x.conversation_id,x.event_id), r.closes,
      'earlier consultation turn: '||r.body);
  end loop;
end $p$;
select pg_temp.check_consult_turns();
delete from public.communication_messages where id='c1639590-0000-4000-8000-000000000001';
insert into crm_private.client_reply_marks(artist_id,client_id,message_at,reply_state,source)
select artist_id,client_id,now()+interval '2 minutes','reply_required','operator' from typed_consult_case;
select ok(not crm_private.reply_automation_no_reply_v1(conversation_id,event_id),
 'explicit operator request overrides consultation closure') from typed_consult_case;

-- Lifecycle proof: real canonical tables and exact typed relation, with an
-- explicitly simulated completed job and sent payload. No executor/provider call.
insert into public.projects(id,client_id,artist_id,title,status) values
 ('c1639530-0000-4000-8000-000000000002','c1639500-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','Synthetic checkin','active');
insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
values ('c1639520-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','c1639500-0000-4000-8000-000000000002','c1639530-0000-4000-8000-000000000002',
 'tattoo_session',date_trunc('hour',now())-interval '35 hours',date_trunc('hour',now())-interval '30 hours','completed');
insert into public.automation_rules(id,artist_id,name,trigger_event_type,action_type,action_title,action_priority,
 schedule_anchor,anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,is_enabled)
values ('c1639540-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111',
 'Synthetic reply regression','appointment.scheduled','send_client_message','Synthetic checkin','normal',
 'session_end',1440,'tattoo_session','post_session_checkin','email','en',true);
insert into public.automation_events(id,activity_id,artist_id,event_type,entity_kind,entity_id,occurred_at)
values ('c1639550-0000-4000-8000-000000000002','c1639551-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111',
 'appointment.scheduled','session','c1639520-0000-4000-8000-000000000002',now()-interval '4 days');
insert into public.automation_jobs(id,rule_id,rule_version,event_id,artist_id,action_type,action_title,action_priority,
 scheduled_at,status,attempt_count,completed_at,schedule_anchor,anchor_offset_minutes,condition_appointment_type,
 message_purpose,message_channel,message_locale,session_id)
select 'c1639560-0000-4000-8000-000000000002',r.id,r.version,'c1639550-0000-4000-8000-000000000002',r.artist_id,
 'send_client_message','Synthetic checkin','normal',now()-interval '5 hours','completed',1,now()-interval '5 hours',
 'session_end',1440,'tattoo_session','post_session_checkin','email','en','c1639520-0000-4000-8000-000000000002'
from public.automation_rules r where r.id='c1639540-0000-4000-8000-000000000002';
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_message_id,provider_timestamp,sent_at,delivered_at,created_at)
values ('c1639570-0000-4000-8000-000000000002','c1639510-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111',
 'whatsapp','outbound','automation','delivered','template','Automatic tattoo appointment update (post_session_checkin)',
 'wamid.synthetic_reply_checkin_1639',now()-interval '5 hours',now()-interval '5 hours',now()-interval '5 hours',now()-interval '5 hours');
insert into crm_private.lifecycle_whatsapp_payloads(automation_job_id,communication_message_id,artist_id,session_id,purpose,template_name,template_language,body_parameters,members)
values ('c1639560-0000-4000-8000-000000000002','c1639570-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','c1639520-0000-4000-8000-000000000002',
 'post_session_checkin','vishar_lifecycle_checkin_v2','en_GB','["Synthetic"]'::jsonb,'[{"session_id":"c1639520-0000-4000-8000-000000000002"}]'::jsonb);
insert into public.integration_outbox(kind,dedupe_key,artist_id,client_id,communication_message_id,status,attempt_count,payload)
values ('whatsapp_message','whatsapp:synthetic_reply_checkin_1639','a1111111-1111-4111-8111-111111111111','c1639500-0000-4000-8000-000000000002',
 'c1639570-0000-4000-8000-000000000002','succeeded',1,'{"communication_message_id":"c1639570-0000-4000-8000-000000000002"}'::jsonb);
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,created_at)
values ('c1639580-0000-4000-8000-000000000002','c1639510-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111',
 'whatsapp','inbound','contact','received','text','Hi mate, I was okay yesterday thank you.',now()-interval '4 hours',now()-interval '4 hours');
select ok(crm_private.reply_automation_no_reply_v1('c1639510-0000-4000-8000-000000000002','c1639580-0000-4000-8000-000000000002'),
 'completed typed check-in followed by positive wellbeing answer');
select is(crm_private.unanswered_waiting_since('conversation','a1111111-1111-4111-8111-111111111111','c1639510-0000-4000-8000-000000000002'),null::timestamptz,
 'check-in acknowledgement omitted from notifications');
select ok(not exists(select 1 from jsonb_array_elements(crm_private.pulse_items('a1111111-1111-4111-8111-111111111111',false,false,now()+interval '8 hours')) j
 where j->>'key'='reply-c1639510-0000-4000-8000-000000000002'),
 'check-in acknowledgement omitted from Today');
create temp table checkin_bodies(body text);
insert into checkin_bodies values
 ($q$As soon as we get the design right. My arm is swollen$q$),
 ($q$As soon as the design is ready. I can't do mornings$q$),
 ($q$As soon as we get the design right, send it over tonight$q$);
create function pg_temp.check_checkin_turns() returns setof text language plpgsql as $p$
declare r record; v uuid; old text;
begin
  select id,body into v,old from public.communication_messages
    where conversation_id='c1639510-0000-4000-8000-000000000002' and body like 'As soon as%';
  for r in select * from checkin_bodies loop
    update public.communication_messages set body=r.body where id=v;
    return next ok(not crm_private.reply_automation_no_reply_v1('c1639510-0000-4000-8000-000000000002','c1639580-0000-4000-8000-000000000002'),
      'request appended to an earlier check-in turn stays actionable: '||r.body);
  end loop;
  update public.communication_messages set body=old where id=v;
end $p$;
select pg_temp.check_checkin_turns();
update public.communication_messages set body='Fine thanks, but I have swelling and need help.' where id='c1639580-0000-4000-8000-000000000002';
select ok(not crm_private.reply_automation_no_reply_v1('c1639510-0000-4000-8000-000000000002','c1639580-0000-4000-8000-000000000002'),
 'medical concern without question mark is never treated as positive check-in closure');
update public.communication_messages set body='Fine thanks.' where id='c1639580-0000-4000-8000-000000000002';
update crm_private.lifecycle_whatsapp_payloads set purpose='post_session_aftercare' where automation_job_id='c1639560-0000-4000-8000-000000000002';
select ok(not crm_private.reply_automation_no_reply_v1('c1639510-0000-4000-8000-000000000002','c1639580-0000-4000-8000-000000000002'),
 'unrelated lifecycle payload cannot authorize check-in closure');
update crm_private.lifecycle_whatsapp_payloads set purpose='post_session_checkin' where automation_job_id='c1639560-0000-4000-8000-000000000002';
update public.artist_integrations set connected_at=now()-interval '1 hour' where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='vladimir-production';
select ok(not crm_private.reply_automation_no_reply_v1('c1639510-0000-4000-8000-000000000002','c1639580-0000-4000-8000-000000000002'),
 'reconnected integration invalidates old automation evidence');

select * from finish(true);
rollback;
