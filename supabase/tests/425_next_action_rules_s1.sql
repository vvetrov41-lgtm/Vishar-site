-- ADR 0008, slice S1: the next-action rule table as pure SQL over synthetic facts.
--
-- TEST ONLY. The draft block and every fixture live inside one rolled-back
-- transaction: no migration, nothing installed, no runtime caller. Every
-- identifier and date below is synthetic.
--
-- Contract: specs/next-action-authority/s1-contract.md

begin;
select no_plan();

-- BEGIN draft: next_action_queue
-- DRAFT, NOT A MIGRATION. No timestamp is reserved and nothing applies this file.
-- Creates the Next Action resolver, the S3 facts interface and one read RPC.
-- Proof: supabase/tests/425_next_action_rules_s1.sql carries this text verbatim
-- and runs it inside a rolled-back transaction.
-- Contract: specs/next-action-authority/s5-integration.md

-- ---------------------------------------------------------------------------
-- Typed facts. A fact that is not stored is NULL: unknown, never a default.
-- ---------------------------------------------------------------------------
create type crm_private.na_artist as (id text, timezone text, finance_access boolean);
create type crm_private.na_enquiry as (artist_id text, id text, client_id text, status text,
  intake_complete boolean, created_at timestamptz, received_at timestamptz, status_changed_at timestamptz);
create type crm_private.na_project as (artist_id text, id text, client_id text, enquiry_id text, status text,
  activated_at timestamptz, status_changed_at timestamptz, scope_version text, price_version text);
create type crm_private.na_conversation as (artist_id text, id text, client_id text, channel text,
  integration_key text, provider_account text, not_crm_at timestamptz, source_state text);
create type crm_private.na_message as (artist_id text, id text, conversation_id text, direction text,
  at timestamptz, received_at timestamptz, content text,
  has_question boolean, closing boolean, short_ack boolean, bare_agreement boolean, no_reply_needed boolean,
  origin text, delivery text, sent_at timestamptz, seen_ids text[],
  integration_key text, provider_account text, channel text);  -- as received, never re-derived
create type crm_private.na_reaction as (artist_id text, id text, message_id text, actor text,
  integration_key text, removed_at timestamptz, provider_account text, channel text, conversation_id text);
create type crm_private.na_ack as (artist_id text, id text, conversation_id text, observed_at timestamptz);
create type crm_private.na_settlement as (artist_id text, id text, message_id text, enquiry_id text,
  project_id text);
create type crm_private.na_session as (artist_id text, id text, project_id text, enquiry_id text, kind text,
  status text, starts_at timestamptz, version text, accepted_version text, reschedule_version text,
  sent_version text, outcome text, next_needed boolean, outcome_deferred boolean, changed_at timestamptz);
create type crm_private.na_deposit as (artist_id text, id text, project_id text, status text, amount numeric,
  version text, changed_at timestamptz);
create type crm_private.na_receipt as (artist_id text, id text, project_id text, status text, at timestamptz);
create type crm_private.na_bank as (artist_id text, id text, project_id text, status text, at timestamptz);
create type crm_private.na_followup as (artist_id text, id text, enquiry_id text, project_id text,
  client_id text, status text, due_at timestamptz);
create type crm_private.na_email as (artist_id text, id text, enquiry_id text, project_id text,
  client_id text, status text, at timestamptz);
create type crm_private.na_turn as (artist_id text, id text, conversation_id text, enquiry_id text,
  project_id text, turn text, at timestamptz, last_message_id text, override_seq int);
create type crm_private.na_override as (artist_id text, unit_kind text, unit_id text, seq int, kind text,
  created_at timestamptz, target_rule text, target_id text, until_date date, message_ids text[],
  attest_as text, author_role text, scope_version text, price_version text, deposit_version text,
  session_version text, conversation_id text, revokes_seq int);

create type crm_private.na_obligation as (
  artist_id text, unit_kind text, unit_id text, client_id text, candidates text[],
  rank int, rule_code text, state text, ready_for text, action text, due_at timestamptz,
  basis_kind text, basis_id text, basis_at timestamptz, basis_version text,
  integration_key text, provider_account text, evidence text,
  message_ids text[], message_count int, oldest_at timestamptz, silence_stage text, missing text[]);

-- Rank, state and action for every rule code (spec.md, "Decision table").
-- The SQL helpers below carry no SET clause, so they can be inlined; they run
-- under the search_path na_resolve pins, and only the owner may execute them.
create function crm_private.na_rules()
returns table (rule_code text, rank int, state text, action text, finance boolean)
language sql immutable as $fn$
  values
  ('reschedule_requested',10,'artist_turn','Offer a new time',false),
  ('reply_required',20,'artist_turn','Reply',false),
  ('message_unclear',22,'needs_review','Check message',false),
  ('personal_new_signal',23,'needs_review','Possible new request',false),
  ('email_failed',30,'artist_turn','Resend',false),
  ('email_draft',35,'artist_turn','Approve draft',false),
  ('visit_outcome',40,'artist_turn','Record outcome',false),
  ('payment_unconfirmed',45,'artist_turn','Check payment',true),
  ('booking_accepted',48,'ready','Confirm booking',false),
  ('date_unconfirmed',50,'artist_turn','Send date',false),
  ('deposit_due_soon',55,'artist_turn','Check deposit',true),
  ('deposit_reversed',56,'needs_review','Check project',true),
  ('deposit_paid_unbooked',57,'ready','Book session',true),
  ('deposit_not_requested',58,'ready','Request or waive deposit',true),
  ('deposit_waived_unbooked',59,'ready','Book session',true),
  ('first_reply',60,'artist_turn','Reply to enquiry',false),
  ('agreement_unproven',61,'needs_review','Confirm what is agreed',false),
  ('facts_conflict',62,'needs_review','Check record',false),
  ('source_stale',62,'needs_review','Check source',false),
  ('answer_unproven',65,'needs_review','Confirm it was answered',false),
  ('next_session_missing',68,'ready','Book next session',false),
  ('rebooking_unclear',69,'needs_review','Decide on rebooking',false),
  ('follow_up_due',70,'artist_turn','Do follow-up',false),
  ('studio_owes',72,'artist_turn','Do promised step',false),
  ('wait_elapsed',75,'artist_turn','Follow up, wait or close',false),
  ('follow_up_planned',78,'artist_turn','Follow-up on its date',false),
  ('deposit_requested',80,'client_turn','Await deposit',true),
  ('awaiting_intake',81,'client_turn','Await form',false),
  ('awaiting_client',82,'client_turn','Await client',false),
  ('next_step_unknown',83,'needs_review','Who is next?',false),
  ('visit_booked',85,'client_turn','Await visit',false),
  ('on_hold',88,'snoozed','None until resumed',false),
  ('snoozed',90,'snoozed','Until date',false),
  ('waiting',90,'client_turn','Until date',false),
  ('closed',98,'closed','None',false),
  ('no_rule',99,'needs_review','Check record',false)
$fn$;

-- Unknown collections, unknown fields, duplicate identities and references that
-- do not resolve inside the same artist are refused, never silently dropped.
create function crm_private.na_check(f jsonb) returns void language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  types constant jsonb := '{"artists":"na_artist","enquiries":"na_enquiry","projects":"na_project",
    "conversations":"na_conversation","messages":"na_message","reactions":"na_reaction",
    "acknowledgements":"na_ack","settlements":"na_settlement","sessions":"na_session",
    "deposits":"na_deposit","receipts":"na_receipt","bank_matches":"na_bank",
    "follow_ups":"na_followup","emails":"na_email","turns":"na_turn","overrides":"na_override"}';
  k text; bad text;
begin
  for k in select jsonb_object_keys(f) loop
    continue when k = 'model_verdicts';  -- accepted and never read (ADR decision 10)
    if not types ? k then raise exception 'unknown fact collection %', k; end if;
    select key into bad from jsonb_array_elements(f->k) e, jsonb_object_keys(e) key
     where key not in (select a.attname from pg_attribute a join pg_type t on t.typrelid = a.attrelid
                        where t.typname = types->>k and t.typnamespace = 'crm_private'::regnamespace);
    if bad is not null then raise exception 'unknown field %.%', k, bad; end if;
    if exists (select 1 from jsonb_array_elements(f->k) e
      group by e->>'artist_id', case when k = 'overrides'
        then concat_ws('/', e->>'unit_kind', e->>'unit_id', e->>'seq') else e->>'id' end
      having count(*) > 1) then raise exception 'duplicate identity in %', k; end if;
  end loop;
  if exists (
    select 1 from (
      select x->>'artist_id' a, 'conversations' t, x->>'conversation_id' r
        from jsonb_array_elements(coalesce(f->'messages','[]') || coalesce(f->'turns','[]')) x
      union all
      select x->>'artist_id', 'projects', x->>'project_id' from jsonb_array_elements(
        coalesce(f->'sessions','[]') || coalesce(f->'deposits','[]') || coalesce(f->'receipts','[]')
        || coalesce(f->'bank_matches','[]') || coalesce(f->'follow_ups','[]')
        || coalesce(f->'emails','[]') || coalesce(f->'turns','[]')) x
      union all
      select x->>'artist_id', 'enquiries', x->>'enquiry_id' from jsonb_array_elements(
        coalesce(f->'projects','[]') || coalesce(f->'sessions','[]') || coalesce(f->'follow_ups','[]')
        || coalesce(f->'emails','[]') || coalesce(f->'turns','[]')) x
    ) refs
    where r is not null and not exists (select 1 from jsonb_array_elements(coalesce(f->t,'[]')) y
      where y->>'artist_id' = a and y->>'id' = r)
  ) or exists (select 1 from jsonb_array_elements(coalesce(f->'messages','[]')) x where x->>'conversation_id' is null)
    or exists (select 1 from jsonb_array_elements(coalesce(f->'sessions','[]')) x
      where x->>'project_id' is null and x->>'enquiry_id' is null)
    or exists (select 1 from jsonb_array_elements(coalesce(f->'deposits','[]') || coalesce(f->'receipts','[]')
      || coalesce(f->'bank_matches','[]')) x where x->>'project_id' is null)
    or exists (select 1 from jsonb_array_elements(coalesce(f->'follow_ups','[]') || coalesce(f->'emails','[]')) x
      where x->>'project_id' is null and x->>'enquiry_id' is null and x->>'client_id' is null)
    or exists (select 1 from jsonb_array_elements(coalesce(f->'turns','[]')) x
      where x->>'conversation_id' is null and x->>'project_id' is null and x->>'enquiry_id' is null)
  then raise exception 'unresolved target identity'; end if;
  -- seen, attested and settled references: exactly one same-artist target, same client
  with u as (select * from crm_private.na_units(f)),
  conv as (select * from jsonb_populate_recordset(null::crm_private.na_conversation, coalesce(f->'conversations','[]'))),
  msg as (select * from jsonb_populate_recordset(null::crm_private.na_message, coalesce(f->'messages','[]'))),
  target as (  -- everything a reference may name
    select m.artist_id, m.id, c.client_id, m.conversation_id
      from msg m join conv c on c.artist_id = m.artist_id and c.id = m.conversation_id
    union all
    select u.artist_id, u.enquiry_id, u.client_id, null from u where u.enquiry_id is not null),
  ref as (  -- which record refers, on whose behalf, to what
    select 'm' || m.id src, m.artist_id, x.id, c.client_id, m.conversation_id
      from msg m join conv c on c.artist_id = m.artist_id and c.id = m.conversation_id, unnest(m.seen_ids) x(id)
    union all
    select concat_ws('/', 'o', o.unit_kind, o.unit_id, o.seq), o.artist_id, x.id,
      case o.unit_kind when 'conversation' then c.client_id when 'gmail' then o.unit_id else u.client_id end,
      case o.unit_kind when 'conversation' then c.id end
    from jsonb_populate_recordset(null::crm_private.na_override, coalesce(f->'overrides','[]')) o
    left join conv c on o.unit_kind = 'conversation' and c.artist_id = o.artist_id and c.id = o.unit_id
    left join u on u.artist_id = o.artist_id and u.unit_kind = o.unit_kind and u.unit_id = o.unit_id,
    unnest(o.message_ids) x(id)
    union all
    select 's' || s.id, s.artist_id, s.message_id, u.client_id, null
    from jsonb_populate_recordset(null::crm_private.na_settlement, coalesce(f->'settlements','[]')) s
    left join u on u.artist_id = s.artist_id and (u.project_id = s.project_id or u.enquiry_id = s.enquiry_id)),
  checked as (
    select count(t.id) hits,
      bool_and(r.client_id = t.client_id or r.conversation_id = t.conversation_id) same_scope
    from ref r left join target t on t.artist_id = r.artist_id and t.id = r.id
    group by r.src, r.artist_id, r.id, r.client_id, r.conversation_id)
  select case when hits = 0 then 'unresolved target identity'
              when hits > 1 then 'ambiguous target identity'
              else 'cross-client reference' end
    into bad from checked where hits <> 1 or same_scope is not true order by 1 desc limit 1;
  if bad is not null then raise exception '%', bad; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(f->'settlements','[]')) x
    where x->>'message_id' is null or not exists (
      select 1 from crm_private.na_units(f) u where u.artist_id = x->>'artist_id'
        and (u.project_id = x->>'project_id' or u.enquiry_id = x->>'enquiry_id')))
  then raise exception 'unresolved target identity'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(f->'projects','[]')) x where x->>'enquiry_id' is not null
    group by x->>'artist_id', x->>'enquiry_id' having count(*) > 1)
  then raise exception 'two projects for one enquiry'; end if;
end $$;

-- Enquiry (with its converted project) or project without an enquiry.
create function crm_private.na_units(f jsonb)
returns table (artist_id text, unit_kind text, unit_id text, client_id text, enquiry_id text,
  project_id text, estatus text, pstatus text, terminal boolean, activated_at timestamptz,
  estatus_at timestamptz, pstatus_at timestamptz)
language sql stable as $$
  with e as (select * from jsonb_populate_recordset(null::crm_private.na_enquiry, coalesce(f->'enquiries','[]'))),
       p as (select * from jsonb_populate_recordset(null::crm_private.na_project, coalesce(f->'projects','[]')))
  select e.artist_id, 'enquiry', e.id, e.client_id, e.id, p.id, e.status, p.status,
    coalesce(case when p.id is not null then p.status in ('completed','cancelled')
                  else e.status in ('declined','closed') end, false),
    coalesce(p.activated_at, e.created_at), e.status_changed_at, p.status_changed_at
  from e left join p on p.artist_id = e.artist_id and p.enquiry_id = e.id
  union all
  select p.artist_id, 'project', p.id, p.client_id, null, p.id, null, p.status,
    coalesce(p.status in ('completed','cancelled'), false), p.activated_at, null, p.status_changed_at
  from p where p.enquiry_id is null
$$;

-- Which unit a conversation belongs to: one active unit, a still-valid binding,
-- otherwise its own unit with the candidates listed. Stored auto-links are not read.
create function crm_private.na_convs(f jsonb)
returns table (artist_id text, conv_id text, unit_kind text, unit_id text, client_id text,
  candidates text[], channel text, integration_key text, provider_account text,
  personal_at timestamptz, fresh boolean)
language sql stable as $$
  with c as (select * from jsonb_populate_recordset(null::crm_private.na_conversation, coalesce(f->'conversations','[]'))),
       u as (select * from crm_private.na_units(f)),
       o as (select * from jsonb_populate_recordset(null::crm_private.na_override, coalesce(f->'overrides','[]')))
  select c.artist_id, c.id,
    case when c.channel = 'gmail' and c.client_id is not null then 'gmail'
         when b.unit_id is not null then b.unit_kind
         when a.n = 1 then a.kind else 'conversation' end,
    case when c.channel = 'gmail' and c.client_id is not null then c.client_id
         when b.unit_id is not null then b.unit_id
         when a.n = 1 then a.id else c.id end,
    c.client_id,
    case when b.unit_id is null and a.n > 1 and c.channel is distinct from 'gmail' then a.list end,
    c.channel, c.integration_key, c.provider_account,
    -- a personal mark works only while the conversation is unlinked
    case when c.client_id is null then c.not_crm_at end,
    coalesce(c.source_state = 'ok', false)
  from c
  left join lateral (
    select count(*) n, min(u.unit_kind) kind, min(u.unit_id) id,
      array_agg(u.unit_kind || ':' || u.unit_id order by u.unit_kind, u.unit_id) list
    from u where u.artist_id = c.artist_id and u.client_id = c.client_id and not u.terminal) a on true
  left join lateral (
    select o.unit_kind, o.unit_id from o
    join u on u.artist_id = o.artist_id and u.unit_kind = o.unit_kind and u.unit_id = o.unit_id
    where o.artist_id = c.artist_id and o.kind = 'bind_unit' and o.conversation_id = c.id
      and u.client_id = c.client_id and not u.terminal
      and not exists (select 1 from o r where r.kind = 'revoke' and r.artist_id = o.artist_id
        and r.unit_kind = o.unit_kind and r.unit_id = o.unit_id and r.revokes_seq = o.seq)
      -- another unit becoming active (or with an unknown start) ends the binding
      and not exists (select 1 from u x where x.artist_id = c.artist_id and x.client_id = c.client_id
        and not x.terminal and (x.unit_kind, x.unit_id) <> (o.unit_kind, o.unit_id)
        and coalesce(x.activated_at > o.created_at, true))
    order by o.created_at desc, o.seq desc, o.unit_id limit 1) b on true
$$;

-- Every message, with how it reads and whether exact evidence closed it.
create function crm_private.na_inbox(f jsonb)
returns table (artist_id text, id text, conversation_id text, unit_kind text, unit_id text,
  client_id text, candidates text[], integration_key text, provider_account text, channel text,
  direction text, at timestamptz, received_at timestamptz, content text, human boolean,
  question boolean, routine boolean, actionable boolean, closed boolean, bad_time text,
  personal_at timestamptz, fresh boolean, first_contact boolean, unproven boolean, bound boolean)
language sql stable as $$
  with c as (select * from crm_private.na_convs(f)),
  m0 as (select * from jsonb_populate_recordset(null::crm_private.na_message, coalesce(f->'messages','[]'))),
  r as (select * from jsonb_populate_recordset(null::crm_private.na_reaction, coalesce(f->'reactions','[]'))),
  k as (select * from jsonb_populate_recordset(null::crm_private.na_ack, coalesce(f->'acknowledgements','[]'))),
  s as (select * from jsonb_populate_recordset(null::crm_private.na_settlement, coalesce(f->'settlements','[]'))),
  o as (select * from jsonb_populate_recordset(null::crm_private.na_override, coalesce(f->'overrides','[]'))),
  m as (
    select m0.artist_id, m0.id, m0.conversation_id, m0.direction, m0.at, m0.received_at, m0.content,
      m0.has_question, m0.closing, m0.short_ack, m0.bare_agreement, m0.no_reply_needed, m0.origin,
      m0.delivery, m0.sent_at, m0.seen_ids, m0.integration_key, m0.provider_account,
      m0.channel as own_channel, c.channel, c.unit_kind, c.unit_id, c.client_id, c.candidates,
      c.personal_at, c.fresh,
      -- missing, rebound or stale identity is not bound
      coalesce(c.fresh and m0.integration_key = c.integration_key
        and m0.provider_account = c.provider_account and m0.channel = c.channel, false) as bound,
      coalesce(m0.direction = 'outbound' and m0.origin in ('crm','provider_app')
        and m0.delivery = 'accepted', false) as human,
      coalesce(m0.has_question and m0.content = 'text', false) as question
    from m0 join c on c.artist_id = m0.artist_id and c.conv_id = m0.conversation_id),
  j as (
    select m.*,
      -- a recognised closing, or a short agreement after a studio non-question; only on a bound message
      coalesce(m.bound and m.content = 'text' and m.has_question is false and (
        m.closing
        or (m.bare_agreement and m.short_ack
            -- the latest studio message before it must have the same original identity
            and (select p.has_question is false and p.integration_key = m.integration_key
                    and p.provider_account = m.provider_account and p.own_channel = m.own_channel
                  from m p where p.artist_id = m.artist_id
                  and p.conversation_id = m.conversation_id and p.human and p.at < m.at
                  order by p.at desc, p.id desc limit 1)
            and not exists (select 1
              from jsonb_populate_recordset(null::crm_private.na_session, coalesce(f->'sessions','[]')) x
              join crm_private.na_units(f) u on u.artist_id = x.artist_id
                and (u.project_id = x.project_id or u.enquiry_id = x.enquiry_id)
              where u.artist_id = m.artist_id and u.unit_kind = m.unit_kind and u.unit_id = m.unit_id
                and x.status is distinct from 'cancelled' and x.status in ('draft','proposed')))
      ), false) as routine,
      case when m.received_at is null then 'received_at'
           when m.at is null or m.at > m.received_at + interval '5 minutes' then 'provider_time' end as bad_time
    from m)
  select j.artist_id, j.id, j.conversation_id, j.unit_kind, j.unit_id, j.client_id, j.candidates,
    j.integration_key, j.provider_account, j.channel, j.direction, j.at, j.received_at, j.content,
    j.human, j.question, j.routine,
    j.direction = 'inbound' and j.content is distinct from 'reaction' and not j.routine,
    j.routine
    -- studio reaction on the exact message, account, channel and conversation; never closes a question
    or (j.bound and j.content is not null and j.has_question is false and (j.closing or j.no_reply_needed) is true and exists (
          select 1 from r where r.artist_id = j.artist_id and r.message_id = j.id and r.actor = 'studio'
            and r.conversation_id = j.conversation_id and r.integration_key = j.integration_key
            and r.provider_account = j.provider_account and r.channel = j.own_channel
            and r.removed_at is null))
    or (j.bound and exists (select 1 from m y where y.artist_id = j.artist_id
          and y.conversation_id = j.conversation_id and y.bound
          and y.human and y.origin = 'crm' and j.id = any (y.seen_ids)))
    or exists (select 1 from o where o.artist_id = j.artist_id and o.kind = 'attest_answered'
          and j.id = any (o.message_ids)
          -- made on this conversation or on the unit the message is on now
          and (o.unit_kind = 'conversation' and o.unit_id = j.conversation_id
            or o.unit_kind = j.unit_kind and o.unit_id = j.unit_id)
          and not exists (select 1 from o v where v.kind = 'revoke' and v.artist_id = o.artist_id
            and v.unit_kind = o.unit_kind and v.unit_id = o.unit_id and v.revokes_seq = o.seq))
    or exists (select 1 from k where k.artist_id = j.artist_id and k.conversation_id = j.conversation_id
          and j.at <= k.observed_at and j.received_at <= k.observed_at)
    or exists (select 1 from s join crm_private.na_units(f) u on u.artist_id = s.artist_id
          and (u.project_id = s.project_id or u.enquiry_id = s.enquiry_id)
          where s.artist_id = j.artist_id and s.message_id = j.id
            and u.unit_kind = j.unit_kind and u.unit_id = j.unit_id),
    j.bad_time, j.personal_at, j.fresh,
    j.client_id is null and not exists (select 1 from m p where p.artist_id = j.artist_id
      and p.conversation_id = j.conversation_id and p.human and p.at < j.at),
    -- a later human reply with no record of what its author had on screen
    j.bad_time is null and exists (select 1 from m y where y.artist_id = j.artist_id and y.human
      and y.seen_ids is null and y.sent_at >= j.received_at and y.at > j.at
      and (y.conversation_id = j.conversation_id or y.client_id = j.client_id)),
    j.bound
  from j
$$;

-- Step 1 of the decision table: every matching rule adds an obligation.
create function crm_private.na_raw(f jsonb, p_now timestamptz)
returns setof crm_private.na_obligation language sql stable as $$
  with u as (select * from crm_private.na_units(f)),
  i as (select * from crm_private.na_inbox(f)),
  e as (select * from jsonb_populate_recordset(null::crm_private.na_enquiry, coalesce(f->'enquiries','[]'))),
  p as (select * from jsonb_populate_recordset(null::crm_private.na_project, coalesce(f->'projects','[]'))),
  o as (select * from jsonb_populate_recordset(null::crm_private.na_override, coalesce(f->'overrides','[]'))),
  live_o as (select * from o where not exists (select 1 from o r where r.kind = 'revoke'
    and r.artist_id = o.artist_id and r.unit_kind = o.unit_kind and r.unit_id = o.unit_id
    and r.revokes_seq = o.seq)),
  -- sessions, deposits and receipts placed on their unit
  s as (select u.unit_kind, u.unit_id, u.client_id, x.*,
      -- unknown status or date counts as possibly booked: it can only withhold readiness
      x.status in ('completed','confirmed','draft','proposed') and x.starts_at <= p_now as past,
      coalesce(x.status in ('draft','proposed','confirmed') and x.starts_at > p_now,
               x.status is distinct from 'cancelled') as maybe_live
    from jsonb_populate_recordset(null::crm_private.na_session, coalesce(f->'sessions','[]')) x
    join u on u.artist_id = x.artist_id and (u.project_id = x.project_id or u.enquiry_id = x.enquiry_id)),
  d as (select u.unit_kind, u.unit_id, u.client_id, x.*
    from jsonb_populate_recordset(null::crm_private.na_deposit, coalesce(f->'deposits','[]')) x
    join u on u.artist_id = x.artist_id and u.project_id = x.project_id),
  rc as (select u.unit_kind, u.unit_id, u.client_id, x.*
    from jsonb_populate_recordset(null::crm_private.na_receipt, coalesce(f->'receipts','[]')) x
    join u on u.artist_id = x.artist_id and u.project_id = x.project_id),
  fu as (select x.*, coalesce(u.unit_kind, 'client') unit_kind, coalesce(u.unit_id, x.client_id) unit_id,
      coalesce(u.client_id, x.client_id) uclient
    from jsonb_populate_recordset(null::crm_private.na_followup, coalesce(f->'follow_ups','[]')) x
    left join u on u.artist_id = x.artist_id and (u.project_id = x.project_id or u.enquiry_id = x.enquiry_id)
    where x.status is distinct from 'done' and x.status is distinct from 'cancelled'),
  -- per project unit: what is true now
  pu as (select u.*, pr.scope_version, pr.price_version,
      not u.terminal as active,
      exists (select 1 from s where s.artist_id = u.artist_id and s.unit_kind = u.unit_kind
        and s.unit_id = u.unit_id and s.maybe_live and s.kind is distinct from 'consultation') as booked,
      exists (select 1 from rc where rc.artist_id = u.artist_id and rc.project_id = u.project_id
        and rc.status = 'succeeded') as paid_receipt,
      (exists (select 1 from d where d.artist_id = u.artist_id and d.project_id = u.project_id
          and (d.status is null or d.status not in ('not_required','requested','paid')
            or d.status = 'not_required' and d.amount = 0 and exists (select 1 from rc
              where rc.artist_id = d.artist_id and rc.project_id = d.project_id and rc.status = 'succeeded')))
        or (select count(*) from d where d.artist_id = u.artist_id and d.project_id = u.project_id) > 1) as blocked
    from u join p pr on pr.artist_id = u.artist_id and pr.id = u.project_id),
  agreed as (
    select pu.artist_id, pu.unit_kind, pu.unit_id from pu
    where exists (select 1 from live_o o where o.artist_id = pu.artist_id and o.kind = 'confirm_agreement'
        and o.author_role = 'owner' and o.unit_kind = pu.unit_kind and o.unit_id = pu.unit_id
        and o.scope_version = pu.scope_version and o.price_version = pu.price_version
        and (o.session_version is null or exists (select 1 from s where s.artist_id = pu.artist_id
          and s.unit_kind = pu.unit_kind and s.unit_id = pu.unit_id and s.maybe_live
          and s.version = o.session_version))
        and not exists (select 1 from d where d.artist_id = pu.artist_id and d.project_id = pu.project_id
          and (d.version is null or d.version is distinct from o.deposit_version))
        and not exists (select 1 from s where s.artist_id = pu.artist_id and s.unit_kind = pu.unit_kind
          and s.unit_id = pu.unit_id and s.maybe_live
          and (s.version is null or s.version is distinct from o.session_version)))
      or (exists (select 1 from s where s.artist_id = pu.artist_id and s.unit_kind = pu.unit_kind
          and s.unit_id = pu.unit_id and s.status = 'proposed' and s.starts_at > p_now
          and s.kind in ('tattoo','touch_up')
          and s.accepted_version = s.version and s.reschedule_version is distinct from s.version)
        and exists (select 1 from d where d.artist_id = pu.artist_id and d.project_id = pu.project_id
          and (d.status = 'not_required' or d.status = 'paid' and pu.paid_receipt)))),
  m0 as (select * from jsonb_populate_recordset(null::crm_private.na_message, coalesce(f->'messages','[]'))),
  c as (select * from crm_private.na_convs(f)),
  mr as (  -- open inbound messages, each judged on its own
    select i.*, case
        when i.personal_at is not null then 'personal_new_signal'
        when i.bad_time is not null or i.candidates is not null then 'message_unclear'
        when i.unproven then 'answer_unproven'
        when i.question or (i.first_contact and i.content = 'text') then 'reply_required'
        else 'message_unclear' end as rule
    from i where i.direction = 'inbound' and not i.closed and i.content is distinct from 'reaction'
      and (i.personal_at is null or i.received_at is null or i.received_at > i.personal_at)),
  er as (  -- an enquiry form is answered on the same terms as a message
    select u.artist_id, u.unit_kind, u.unit_id, u.client_id, e.id, e.status, e.created_at,
      exists (select 1 from m0 y join c on c.artist_id = y.artist_id and c.conv_id = y.conversation_id
        where y.artist_id = e.artist_id and c.client_id = e.client_id and y.direction = 'outbound'
          and y.origin in ('crm','provider_app') and y.delivery = 'accepted'
          and y.seen_ids is null and y.sent_at >= e.received_at) as unproven
    from u join e on e.artist_id = u.artist_id and e.id = u.enquiry_id
    where not u.terminal and e.intake_complete is not false and e.status in ('new','reviewing')
      and not exists (select 1 from live_o o where o.artist_id = e.artist_id
        and o.kind = 'attest_answered' and o.unit_kind = u.unit_kind and o.unit_id = u.unit_id
        and e.id = any (o.message_ids))
      and not exists (select 1 from i y join m0 z on z.artist_id = y.artist_id and z.id = y.id
        where y.artist_id = e.artist_id and y.client_id = e.client_id and y.bound and y.direction = 'outbound'
          and z.origin = 'crm' and z.delivery = 'accepted' and e.id = any (z.seen_ids))),
  -- everything that can end an earlier wait or turn record; an unknown time ends it
  ev as (
    select i.artist_id, i.unit_kind, i.unit_id, 'inbound' what, coalesce(i.received_at, 'infinity') ts
      from i where i.actionable
    union all select s.artist_id, s.unit_kind, s.unit_id, 'record', coalesce(s.changed_at, 'infinity') from s
    union all select d.artist_id, d.unit_kind, d.unit_id, 'record', coalesce(d.changed_at, 'infinity') from d
    union all select rc.artist_id, rc.unit_kind, rc.unit_id, 'record', coalesce(rc.at, 'infinity') from rc
    union all select u.artist_id, u.unit_kind, u.unit_id, 'record',
      coalesce(b.at, 'infinity') from jsonb_populate_recordset(null::crm_private.na_bank, coalesce(f->'bank_matches','[]')) b
      join u on u.artist_id = b.artist_id and u.project_id = b.project_id
    union all select u.artist_id, u.unit_kind, u.unit_id, 'record', coalesce(u.estatus_at, 'infinity')
      from u where u.estatus is not null
    union all select u.artist_id, u.unit_kind, u.unit_id, 'record', coalesce(u.pstatus_at, 'infinity')
      from u where u.pstatus is not null),
  t as (
    select coalesce(c.unit_kind, u.unit_kind) unit_kind, coalesce(c.unit_id, u.unit_id) unit_id,
      coalesce(c.client_id, u.client_id) client_id, x.*
    from jsonb_populate_recordset(null::crm_private.na_turn, coalesce(f->'turns','[]')) x
    left join c on c.artist_id = x.artist_id and c.conv_id = x.conversation_id
    left join u on x.conversation_id is null and u.artist_id = x.artist_id
      and (u.project_id = x.project_id or u.enquiry_id = x.enquiry_id)),
  turns as (  -- the latest decision of a unit; an older one never comes back
    select distinct on (t.artist_id, t.unit_kind, t.unit_id) t.artist_id, t.unit_kind, t.unit_id,
      t.client_id, t.turn, t.at, t.id, t.last_message_id, 'override'::text basis_kind, 'operator'::text evidence
    from t
    where t.turn in ('studio','client','nobody')
      and not exists (select 1 from o r where r.kind = 'revoke' and r.artist_id = t.artist_id
        and r.unit_kind = t.unit_kind and r.unit_id = t.unit_id and r.revokes_seq = t.override_seq)
    order by t.artist_id, t.unit_kind, t.unit_id, t.at desc nulls first, t.id desc),
  turn_all as (
    select artist_id, unit_kind, unit_id, client_id, turn, at, id, basis_kind, evidence from turns t
    -- a promise by the studio survives newer messages and records; a wait for the client does not,
    -- and it needs the exact last message it was made against
    where t.turn = 'studio' or (t.at is not null
      and exists (select 1 from i where i.artist_id = t.artist_id and i.unit_kind = t.unit_kind
        and i.unit_id = t.unit_id and i.id = t.last_message_id)
      and not exists (select 1 from ev where ev.artist_id = t.artist_id and ev.unit_kind = t.unit_kind
        and ev.unit_id = t.unit_id and ev.ts > t.at))
    union all
    select u.artist_id, u.unit_kind, u.unit_id, u.client_id, 'client', u.estatus_at, u.enquiry_id,
      'status', 'crm_record'
    from u where u.estatus = 'waiting_for_client' and not u.terminal and u.estatus_at is not null
      and not exists (select 1 from turns z where z.artist_id = u.artist_id and z.unit_kind = u.unit_kind
        and z.unit_id = u.unit_id)
      and not exists (select 1 from i where i.artist_id = u.artist_id and i.unit_kind = u.unit_kind
        and i.unit_id = u.unit_id and coalesce(greatest(i.at, i.received_at) > u.estatus_at, true))),
  sent as (select s.artist_id, s.id from s where s.sent_version = s.version),
  raw0 as (
    -- messages
    select mr.artist_id, mr.unit_kind, mr.unit_id, mr.client_id, mr.candidates, mr.rule,
      null::text ready_for, null::timestamptz due_at, 'message' basis_kind, mr.id basis_id,
      mr.at basis_at, null::text basis_version, mr.integration_key, mr.provider_account,
      'provider' evidence, array[mr.id] message_ids, 1 message_count, mr.at oldest_at,
      null::text silence_stage,
      nullif(array_remove(array[mr.bad_time, case when not mr.bound then 'account_binding' end], null),
        '{}') missing
    from mr where mr.rule in ('reply_required','message_unclear')
    union all  -- one per conversation: possible new request, or unproven answers
    select mr.artist_id, mr.unit_kind, mr.unit_id, min(mr.client_id), null, mr.rule, null, null,
      'message', (array_agg(mr.id order by mr.at, mr.id))[1], min(mr.at), null,
      min(mr.integration_key), min(mr.provider_account), 'provider',
      array_agg(mr.id order by mr.at, mr.id),
      case when min(mr.channel) = 'gmail' then null else count(*)::int end, min(mr.at), null,
      case when mr.rule = 'answer_unproven' then array['seen_messages','attestation']
           else array['operator_decision'] end
    from mr where mr.rule in ('answer_unproven','personal_new_signal')
    group by mr.artist_id, mr.unit_kind, mr.unit_id, mr.conversation_id, mr.rule
    union all  -- a mail snapshot whose latest message is ours proves nothing about earlier ones
    select i.artist_id, i.unit_kind, i.unit_id, i.client_id, null, 'answer_unproven', null, null,
      'message', i.id, i.at, null, i.integration_key, i.provider_account, 'provider',
      array[i.id], null, i.at, null, array['message_history','attestation']
    from i where i.channel = 'gmail' and i.direction = 'outbound'
      and not exists (select 1 from live_o o where o.artist_id = i.artist_id
        and o.kind = 'attest_answered' and i.id = any (o.message_ids))
    union all
    select er.artist_id, er.unit_kind, er.unit_id, er.client_id, null,
      case when er.unproven then 'answer_unproven' else 'first_reply' end, null, null,
      'status', er.id, er.created_at, null, null, null, 'crm_record', array[er.id], 1, er.created_at,
      null, case when er.unproven then array['seen_messages','attestation'] end
    from er
    union all
    select c.artist_id, c.unit_kind, c.unit_id, c.client_id, c.candidates, 'source_stale', null, null,
      'status', c.conv_id, null, null, c.integration_key, c.provider_account, 'none', null, null,
      null, null, array['fresh_source']
    from c where not c.fresh and exists (select 1 from i where i.artist_id = c.artist_id
      and i.conversation_id = c.conv_id)
    union all  -- sessions
    select s.artist_id, s.unit_kind, s.unit_id, s.client_id, null, x.rule, x.ready_for, x.due_at,
      'session', s.id, s.changed_at, s.version, null, null, 'crm_record', null, null, null, null, x.missing
    from s
    cross join lateral (
      select s.status in ('draft','proposed','confirmed') and s.starts_at > p_now as future,
        s.reschedule_version is not null
          and (s.version is null or s.reschedule_version = s.version) as moving,
        s.status = 'proposed' and s.accepted_version = s.version as accepted,
        s.status = 'proposed' and s.accepted_version = s.version
          and s.kind in ('tattoo','touch_up')
          and exists (select 1 from d where d.artist_id = s.artist_id and d.project_id = s.project_id
                and (d.status = 'not_required' or d.status = 'paid' and exists (select 1 from rc
                  where rc.artist_id = d.artist_id and rc.project_id = d.project_id and rc.status = 'succeeded')))
          and not exists (select 1 from s o where o.artist_id = s.artist_id and o.client_id = s.client_id
                and o.status in ('proposed','confirmed') and o.starts_at < p_now - interval '1 day')
          as bookable) z
    cross join lateral (
      select 'reschedule_requested', null::text, s.starts_at, null::text[] where z.future and z.moving
      union all select 'booking_accepted', 'booking', s.starts_at, null
        where z.future and not z.moving and z.bookable is true
      union all select 'date_unconfirmed', null, s.starts_at,
          case when z.accepted is true then array['deposit_evidence'] end
        where z.future and not z.moving and s.status in ('draft','proposed') and z.bookable is not true
      union all select 'visit_booked', null, s.starts_at, null
        where z.future and not z.moving and s.status = 'confirmed'
      union all select 'visit_outcome', null, null, array['outcome']
        where s.status in ('confirmed','completed') and s.starts_at <= p_now and s.outcome is null
          and s.outcome_deferred is not true) x(rule, ready_for, due_at, missing)
    union all  -- money
    select pu.artist_id, pu.unit_kind, pu.unit_id, pu.client_id, null, x.rule, x.ready_for, x.due_at,
      x.basis_kind, x.basis_id, x.basis_at, x.basis_version, null, null, 'crm_record', null, null,
      null, null, x.missing
    from pu
    cross join lateral (
      select 'payment_unconfirmed', null::text, null::timestamptz, 'payment', b.id, b.at, null::text, null::text[]
        from jsonb_populate_recordset(null::crm_private.na_bank, coalesce(f->'bank_matches','[]')) b
        where b.artist_id = pu.artist_id and b.project_id = pu.project_id and b.status = 'pending'
      union all
      select case when v.soon is not null then 'deposit_due_soon' else 'deposit_requested' end, null,
          v.soon, 'payment', d.id, d.changed_at, d.version, null
        from d cross join lateral (select min(s.starts_at) soon from s where s.artist_id = pu.artist_id
          and s.unit_kind = pu.unit_kind and s.unit_id = pu.unit_id and s.status in ('draft','proposed','confirmed')
          and s.starts_at > p_now and s.starts_at <= p_now + interval '8 days') v
        where d.artist_id = pu.artist_id and d.project_id = pu.project_id and d.status = 'requested'
          and pu.active and not pu.paid_receipt
      union all
      select 'deposit_reversed', null, null, 'payment', d.id, d.changed_at, d.version, null
        from d where d.artist_id = pu.artist_id and d.project_id = pu.project_id
          and d.status in ('refunded','forfeited') and pu.active
      union all
      select 'deposit_paid_unbooked', 'booking', null, 'payment', min(rc.id), min(rc.at), null, null
        from rc where rc.artist_id = pu.artist_id and rc.project_id = pu.project_id
          and rc.status = 'succeeded' and pu.active and not pu.blocked and not pu.booked
        having count(*) > 0
      union all
      select case when d.amount is null then 'deposit_not_requested' else 'deposit_waived_unbooked' end,
          case when d.amount is null then 'deposit' else 'booking' end, null, 'project', pu.project_id,
          d.changed_at, pu.price_version, null
        from d join agreed a on a.artist_id = d.artist_id and a.unit_kind = d.unit_kind and a.unit_id = d.unit_id
        where d.artist_id = pu.artist_id and d.project_id = pu.project_id and d.status = 'not_required'
          and pu.active and not pu.blocked and (d.amount is null or (d.amount = 0 and not pu.booked))
      union all
      select 'next_session_missing', 'booking', null, 'session', last.id, last.changed_at, last.version, null
        from (select s.* from s where s.artist_id = pu.artist_id and s.unit_kind = pu.unit_kind
          and s.unit_id = pu.unit_id and s.status = 'completed' and s.outcome = 'attended'
          order by s.starts_at desc, s.id limit 1) last
        where last.next_needed and pu.active and pu.pstatus is distinct from 'on_hold' and not pu.booked
          and not exists (select 1 from fu where fu.artist_id = pu.artist_id and fu.unit_kind = pu.unit_kind
            and fu.unit_id = pu.unit_id)
      union all
      select 'rebooking_unclear', null, null, 'session', last.id, last.changed_at, last.version, array['outcome']
        from (select s.* from s where s.artist_id = pu.artist_id and s.unit_kind = pu.unit_kind
          and s.unit_id = pu.unit_id and s.kind is distinct from 'consultation'
          order by s.starts_at desc nulls first, s.id limit 1) last
        where pu.active and pu.pstatus is distinct from 'on_hold' and not pu.booked
          and (last.status in ('no_show','cancelled') or last.outcome = 'missed'
            or (last.past and last.outcome is null and last.outcome_deferred))
    ) x(rule, ready_for, due_at, basis_kind, basis_id, basis_at, basis_version, missing)
    union all  -- agreement: work units without one, or "paid" without a receipt
    select u.artist_id, u.unit_kind, u.unit_id, u.client_id, null, 'agreement_unproven', null, null,
      case when u.project_id is null then 'status' else 'project' end, coalesce(u.project_id, u.enquiry_id),
      null, null, null, null, 'none', null, null, null, null,
      case when exists (select 1 from d where d.artist_id = u.artist_id and d.project_id = u.project_id
             and d.status = 'paid') then array['receipt'] else array['agreement'] end
    from u
    where not u.terminal
      and not exists (select 1 from rc where rc.artist_id = u.artist_id and rc.project_id = u.project_id
        and rc.status = 'succeeded')
      and (exists (select 1 from d where d.artist_id = u.artist_id and d.project_id = u.project_id
             and d.status = 'paid')
        or ((u.project_id is not null or u.estatus = 'accepted')
          and not exists (select 1 from s where s.artist_id = u.artist_id and s.unit_kind = u.unit_kind
            and s.unit_id = u.unit_id and s.maybe_live)
          and not exists (select 1 from agreed a where a.artist_id = u.artist_id
            and a.unit_kind = u.unit_kind and a.unit_id = u.unit_id)))
    union all
    select u.artist_id, u.unit_kind, u.unit_id, u.client_id, null, 'facts_conflict', null, null,
      case when u.project_id is null then 'status' else 'project' end, coalesce(u.project_id, u.enquiry_id),
      null, null, null, null, 'crm_record', null, null, null, null, array['consistent_records']
    from u
    left join p on p.artist_id = u.artist_id and p.id = u.project_id
    where (select count(*) from d where d.artist_id = u.artist_id and d.project_id = u.project_id) > 1
      or exists (select 1 from d where d.artist_id = u.artist_id and d.project_id = u.project_id
        and (d.status is null or d.status not in ('not_required','requested','paid','refunded','forfeited')
          or ((d.status in ('refunded','forfeited') or (d.status = 'not_required' and d.amount = 0))
              and exists (select 1 from rc where rc.artist_id = d.artist_id and rc.project_id = d.project_id
                and rc.status = 'succeeded'))))
      or exists (select 1 from s where s.artist_id = u.artist_id and s.unit_kind = u.unit_kind
        and s.unit_id = u.unit_id and (s.status is null
          or s.status not in ('draft','proposed','confirmed','completed','cancelled','no_show')
          or (s.status in ('draft','proposed','confirmed') and s.starts_at is null)))
      or (u.estatus in ('declined','closed') and not u.terminal)
      or (p.client_id is distinct from u.client_id and u.project_id is not null)
    union all
    select u.artist_id, u.unit_kind, u.unit_id, u.client_id, null, 'on_hold', null, null, 'project',
      u.project_id, u.pstatus_at, null, null, null, 'crm_record', null, null, null, null, null
    from u where u.pstatus = 'on_hold'
    union all
    select u.artist_id, u.unit_kind, u.unit_id, u.client_id, null, 'awaiting_intake', null, null, 'status',
      u.enquiry_id, u.estatus_at, null, null, null, 'crm_record', null, null, null, null, null
    from u join e on e.artist_id = u.artist_id and e.id = u.enquiry_id
    where not u.terminal and e.intake_complete is false
    union all  -- follow-ups; one without a unit of its own stays on the client
    select fu.artist_id, fu.unit_kind, fu.unit_id, fu.uclient, null,
      case when fu.due_at > p_now then 'follow_up_planned' else 'follow_up_due' end, null, fu.due_at,
      'follow_up', fu.id, fu.due_at, null, null, null, 'crm_record', null, null, null, null, null
    from fu
    union all
    select coalesce(u.artist_id, y.artist_id), coalesce(u.unit_kind, 'client'),
      coalesce(u.unit_id, y.client_id), coalesce(u.client_id, y.client_id), null,
      case y.status when 'failed' then 'email_failed' else 'email_draft' end, null, null, 'message', y.id,
      y.at, null, null, null, 'crm_record', null, null, null, null, null
    from jsonb_populate_recordset(null::crm_private.na_email, coalesce(f->'emails','[]')) y
    left join u on u.artist_id = y.artist_id and (u.project_id = y.project_id or u.enquiry_id = y.enquiry_id)
    where y.status in ('failed','draft')
    union all  -- recorded turns
    select t.artist_id, t.unit_kind, t.unit_id, t.client_id, null,
      case t.turn when 'studio' then 'studio_owes' when 'client' then 'awaiting_client' else 'turn_nobody' end,
      null, null, t.basis_kind, t.id, t.at, null, null, null, t.evidence, null, null, null,
      case when t.turn = 'client' then
        case when p_now - t.at >= interval '21 days' then 'cold'
             when p_now - t.at >= interval '7 days' then 'due' end end,
      null
    from turn_all t
    where not (t.turn = 'client' and exists (select 1 from c where c.artist_id = t.artist_id
      and c.unit_kind = t.unit_kind and c.unit_id = t.unit_id and not c.fresh))
  )
  , raw as (select r.*, r.rule = 'date_unconfirmed' and exists (select 1 from sent
    where sent.artist_id = r.artist_id and sent.id = r.basis_id) as sent from raw0 r)
  select row(raw.artist_id, raw.unit_kind, raw.unit_id, raw.client_id, raw.candidates,
    k.rank, raw.rule,
    case when raw.sent then 'client_turn' else k.state end, raw.ready_for,
    case when raw.sent then 'Await answer' else k.action end, raw.due_at, raw.basis_kind, raw.basis_id,
    raw.basis_at, raw.basis_version, raw.integration_key, raw.provider_account, raw.evidence,
    raw.message_ids, raw.message_count, raw.oldest_at, raw.silence_stage, raw.missing
  )::crm_private.na_obligation
  from raw left join crm_private.na_rules() k on k.rule_code = raw.rule
$$;

-- Steps 2 and 3: overrides replace only what they were made against; lowest rank is primary.
create function crm_private.na_resolve(f jsonb, p_now timestamptz)
returns jsonb language plpgsql stable set timezone = 'UTC' set search_path = pg_catalog, pg_temp as $$
declare result jsonb;
begin
  perform crm_private.na_check(f);
  with a as (select * from jsonb_populate_recordset(null::crm_private.na_artist, coalesce(f->'artists','[]'))),
  u as (select * from crm_private.na_units(f)),
  i as (select * from crm_private.na_inbox(f)),
  c as (select * from crm_private.na_convs(f)),
  o as (select * from jsonb_populate_recordset(null::crm_private.na_override, coalesce(f->'overrides','[]'))),
  raw as (select * from crm_private.na_raw(f, p_now)),
  holds as (  -- live waits and snoozes with the instant they run to, in the artist's timezone
    select o.*, (o.until_date::timestamp at time zone z.timezone) until_at
    from o left join a z on z.id = o.artist_id
    where o.kind in ('wait_until','no_contact','snooze') and o.created_at is not null
      and not exists (select 1 from o r where r.kind = 'revoke' and r.artist_id = o.artist_id
        and r.unit_kind = o.unit_kind and r.unit_id = o.unit_id and r.revokes_seq = o.seq)
      and (o.kind = 'no_contact'
        or (o.until_date is not null and z.timezone is not null and o.until_date <= o.created_at::date + 366))),
  applied as (
    select r.*, h.kind hkind, h.until_at, h.created_at hat, h.seq hseq
    from raw r
    left join lateral (
      select h.* from holds h
      where h.artist_id = r.artist_id and h.unit_kind = r.unit_kind and h.unit_id = r.unit_id
        and h.target_rule = r.rule_code and h.target_id = r.basis_id
        and not ((h.kind <> 'snooze' or r.basis_kind = 'message') and exists (
          select 1 from i where i.artist_id = r.artist_id and i.unit_kind = r.unit_kind
            and i.unit_id = r.unit_id and i.actionable and coalesce(i.received_at > h.created_at, true)))
        and not exists (
          select 1 from (
            select x->>'artist_id' aid, x->>'project_id' pid, x->>'enquiry_id' eid,
              coalesce(x->>'changed_at', x->>'at') ts
            from jsonb_array_elements(coalesce(f->'sessions','[]') || coalesce(f->'deposits','[]')
              || coalesce(f->'receipts','[]') || coalesce(f->'bank_matches','[]')) x
            union all select u.artist_id, u.project_id, u.enquiry_id, u.estatus_at::text from u where u.estatus is not null
            union all select u.artist_id, u.project_id, u.enquiry_id, u.pstatus_at::text from u where u.pstatus is not null
          ) g
          join u on u.artist_id = g.aid and (u.project_id = g.pid or u.enquiry_id = g.eid)
          where u.artist_id = r.artist_id and u.unit_kind = r.unit_kind and u.unit_id = r.unit_id
            and coalesce(g.ts::timestamptz > h.created_at, true))
      order by h.seq desc limit 1) h on true),
  effective as (
    select q.artist_id, q.unit_kind, q.unit_id, q.client_id, q.candidates,
      case when k.rule_code is null then q.rank else k.rank end rank,
      coalesce(k.rule_code, q.rule_code) rule_code, coalesce(k.state, q.state) state,
      case when k.rule_code is null then q.ready_for end ready_for, coalesce(k.action, q.action) action,
      case when k.rule_code is null then q.due_at else q.until_at end due_at,
      case when k.rule_code is null then q.basis_kind else 'override' end basis_kind, q.basis_id,
      case when k.rule_code is null then q.basis_at else q.hat end basis_at,
      case when k.rule_code is null then q.basis_version else q.hseq::text end basis_version,
      q.integration_key, q.provider_account,
      case when k.rule_code is null then q.evidence else 'operator' end evidence,
      q.message_ids, q.message_count, q.oldest_at,
      case when k.rule_code is null then q.silence_stage end silence_stage, q.missing
    from applied q
    left join crm_private.na_rules() k on k.rule_code = case
      when q.hkind = 'no_contact' then 'waiting'
      when q.hkind = 'wait_until' and p_now < q.until_at then 'waiting'
      when q.hkind = 'wait_until' then 'wait_elapsed'
      when q.hkind = 'snooze' and p_now < q.until_at then 'snoozed' end
    -- finance obligations are omitted, not counted, without finance access
    where exists (select 1 from a where a.id = q.artist_id and a.finance_access)
      or not exists (select 1 from crm_private.na_rules() f0 where f0.finance and f0.rule_code = q.rule_code)),
  money as (select * from effective where rule_code <> 'turn_nobody'),
  kept as (
    select m.* from money m
    where m.rule_code <> 'visit_booked' or not exists (select 1 from money x
      where x.artist_id = m.artist_id and x.unit_kind = m.unit_kind and x.unit_id = m.unit_id
        and x.state in ('artist_turn','needs_review','ready'))),
  universe as (
    select u.artist_id, u.unit_kind, u.unit_id, u.client_id, u.terminal from u
    union all
    select z.artist_id, z.unit_kind, z.unit_id, min(z.client_id), false from (
      select artist_id, unit_kind, unit_id, client_id from kept
      union all select artist_id, unit_kind, unit_id, client_id from i where personal_at is null) z
    where z.unit_kind in ('conversation','gmail','client')
    group by z.artist_id, z.unit_kind, z.unit_id),
  filled as (
    select * from kept
    union all
    select n.artist_id, n.unit_kind, n.unit_id, n.client_id, null, k.rank, k.rule_code, k.state, null,
      k.action, null, case when l.id is null then null else 'message' end, l.id, l.at, null,
      l.integration_key, l.provider_account, 'none', null, null, null, null,
      case k.rule_code when 'next_step_unknown' then array['turn_record'] when 'no_rule' then array['rule'] end
    from universe n
    left join lateral (select i.* from i where i.artist_id = n.artist_id and i.unit_kind = n.unit_kind
      and i.unit_id = n.unit_id and (i.human or i.direction = 'inbound' and i.content is distinct from 'reaction')
      order by i.at desc nulls first, i.id desc limit 1) l on true
    join crm_private.na_rules() k on k.rule_code = case
      when n.terminal then 'closed'
      when exists (select 1 from raw r where r.artist_id = n.artist_id and r.unit_kind = n.unit_kind
        and r.unit_id = n.unit_id and r.rule_code = 'turn_nobody')
        then case when n.unit_kind = 'conversation' then 'closed' else 'no_rule' end
      when l.direction = 'outbound' then 'next_step_unknown'
      when n.unit_kind in ('conversation','gmail','client') then 'closed'
      else 'no_rule' end
    where not exists (select 1 from kept x where x.artist_id = n.artist_id and x.unit_kind = n.unit_kind
      and x.unit_id = n.unit_id)),
  -- paused work whose only other item is an unproven agreement: the pause leads
  ranked as (
    select q.artist_id, q.unit_kind, q.unit_id, q.client_id, q.candidates,
      case when q.rule_code = 'agreement_unproven' and bool_or(q.rule_code = 'on_hold') over w
        and bool_and(q.rule_code in ('on_hold','agreement_unproven')) over w
        then 89 else q.rank end rank,
      q.rule_code, q.state, q.ready_for, q.action, q.due_at, q.basis_kind, q.basis_id, q.basis_at,
      q.basis_version, q.integration_key, q.provider_account, q.evidence, q.message_ids, q.message_count,
      q.oldest_at, q.silence_stage, q.missing
    from filled q window w as (partition by q.artist_id, q.unit_kind, q.unit_id)),
  per_unit as (
    select q.artist_id, q.unit_kind, q.unit_id, min(q.client_id) client_id,
      jsonb_agg(to_jsonb(q) - 'candidates' order by q.rank, q.due_at nulls last, q.basis_at nulls last,
        q.rule_code collate "C", q.basis_id collate "C") obligations,
      (select to_jsonb(y.candidates) from filled y where y.artist_id = q.artist_id and y.unit_kind = q.unit_kind
        and y.unit_id = q.unit_id and y.candidates is not null limit 1) candidates
    from ranked q group by q.artist_id, q.unit_kind, q.unit_id),
  units as (
    select pu.artist_id, pu.client_id, pu.unit_kind || ':' || pu.unit_id unit_key, pu.obligations,
      jsonb_build_object('artist_id', pu.artist_id, 'unit_key', pu.unit_kind || ':' || pu.unit_id,
        'client_id', pu.client_id, 'candidates', pu.candidates, 'primary', pu.obligations->0,
        'obligations', pu.obligations,
        'restricted', not exists (select 1 from a where a.id = pu.artist_id and a.finance_access),
        'rule_set_version', 'next-action-s1.2',
        'decision_version', md5('next-action-s1.2' || pu.obligations::text || coalesce(pu.candidates::text, '')),
        'valid_until', (select min(t) from (
            select (x->>'due_at')::timestamptz t from jsonb_array_elements(pu.obligations) x
            union all select (x->>'basis_at')::timestamptz + d from jsonb_array_elements(pu.obligations) x,
              unnest(array[interval '7 days', interval '21 days']) d where x->>'rule_code' = 'awaiting_client'
            union all select s.starts_at - d
              from jsonb_populate_recordset(null::crm_private.na_session, coalesce(f->'sessions','[]')) s
              join u on u.artist_id = s.artist_id and (u.project_id = s.project_id or u.enquiry_id = s.enquiry_id),
              unnest(array[interval '0', interval '8 days']) d
              where u.artist_id = pu.artist_id and u.unit_kind = pu.unit_kind and u.unit_id = pu.unit_id
          ) w where t > p_now)) doc
    from per_unit pu),
  open as (
    select units.artist_id, units.client_id, units.unit_key, x.*
    from units, jsonb_to_recordset(units.obligations) x(rank int, rule_code text, state text,
      due_at timestamptz, basis_at timestamptz, basis_id text)
    where x.rule_code <> 'closed'),
  rows as (
    select q.artist_id, q.client_id, min(q.unit_key) filter (where q.client_id is null) anon_key,
      (array_agg(q.unit_key order by q.rank, q.due_at nulls last, q.basis_at nulls last, q.unit_key collate "C",
        q.rule_code collate "C", q.basis_id collate "C"))[1] primary_unit,
      (array_agg(q.rule_code order by q.rank, q.due_at nulls last, q.basis_at nulls last, q.unit_key collate "C",
        q.rule_code collate "C", q.basis_id collate "C"))[1] primary_rule,
      min(q.rank) rank, count(*) - 1 more,
      count(*) filter (where q.rule_code in ('answer_unproven','next_step_unknown')) to_confirm,
      bool_and(q.state in ('client_turn','snoozed') or q.rank = 89) waiting
    from open q
    group by q.artist_id, q.client_id, case when q.client_id is null then q.unit_key end)
  select jsonb_build_object(
    'computed_at', p_now,
    'units', coalesce((select jsonb_agg(doc order by artist_id collate "C", unit_key collate "C") from units), '[]'),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('artist_id', artist_id, 'client_id', client_id,
        'primary_unit', primary_unit, 'primary_rule', primary_rule, 'more', more, 'to_confirm', to_confirm,
        'block', case when primary_rule in ('answer_unproven','next_step_unknown') then 'to_confirm'
                      when waiting then 'waiting' else 'act' end)
      order by artist_id collate "C", rank, primary_unit collate "C") from rows), '[]'))
  into result;
  return result;
end $$;

-- Every unit of an artist. Enumeration and facts share it, so nothing listed is
-- refused and nothing readable is left out.
create function crm_private.next_action_unit_set(p_artist_id uuid)
returns table (kind text, id uuid) language sql stable set search_path = pg_catalog, pg_temp as $fn$
  select 'client'::text, x.client_id from (
    select client_id from public.enquiries where artist_id = p_artist_id
    union select client_id from public.projects where artist_id = p_artist_id
    union select client_id from public.sessions where artist_id = p_artist_id
    union select client_id from public.communication_conversations where artist_id = p_artist_id
    union select client_id from public.follow_ups where artist_id = p_artist_id
    union select client_id from public.email_messages where artist_id = p_artist_id
    union select client_id from crm_private.gmail_client_email_activity where artist_id = p_artist_id
    union select client_id from crm_private.communication_message_accounts where artist_id = p_artist_id) x
  where x.client_id is not null
  union all
  select 'conversation', c.id from public.communication_conversations c
  where c.artist_id = p_artist_id and c.client_id is null
$fn$;

-- The caller, before any CRM record is read. service_role is not a caller.
create function crm_private.next_action_caller(p_artist_id uuid)
returns void language plpgsql stable set search_path = pg_catalog, pg_temp as $fn$
begin
  if auth.uid() is null or auth.role() is distinct from 'authenticated' or not exists (
      select 1 from public.artist_memberships am
      join public.profiles pr on pr.id = am.profile_id and pr.is_active
      join public.artists a on a.id = am.artist_id and a.is_active
      where am.profile_id = auth.uid() and am.artist_id = p_artist_id and am.is_active)
    or not coalesce(public.can_access_artist(p_artist_id), false)
  then
    raise exception 'next-action facts are not available' using errcode = '42501';
  end if;
end
$fn$;

create function crm_private.next_action_units(p_artist_id uuid, p_after_kind text default null,
  p_after_id uuid default null, p_limit integer default 100)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $fn$
declare v_units jsonb; v_more boolean;
begin
  perform crm_private.next_action_caller(p_artist_id);
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'page size must be 1 to 200' using errcode = '22023';
  end if;
  -- half a cursor, or a foreign kind, would skip units and still say complete
  if (p_after_kind is null) is distinct from (p_after_id is null)
    or p_after_kind not in ('client','conversation')
  then raise exception 'cursor needs both a unit kind and an id' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'id', id) order by n) filter (where n <= p_limit), '[]'),
    count(*) > p_limit
    into v_units, v_more
    from (select u.kind, u.id, row_number() over (order by u.kind collate "C", u.id) n
          from crm_private.next_action_unit_set(p_artist_id) u
          where p_after_kind is null or (u.kind collate "C", u.id) > (p_after_kind collate "C", p_after_id)
          order by n limit p_limit + 1) q;
  return jsonb_build_object('artist_id', p_artist_id, 'units', v_units, 'complete', not v_more,
    'next_after', case when v_more then v_units->-1 end);
end
$fn$;

create function crm_private.next_action_facts(p_artist_id uuid, p_unit_kind text, p_unit_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $fn$
declare
  v_finance boolean; v_facts jsonb; v_unresolved jsonb;
  v_client uuid; v_conversation uuid;
begin
  perform crm_private.next_action_caller(p_artist_id);

  -- One unit of that artist from the shared set. Unknown, foreign and wrong-kind
  -- ids answer alike. Links are kept inside the artist's workspace by
  -- guard_client_workspace_link.
  if not exists (select 1 from crm_private.next_action_unit_set(p_artist_id) u
      where u.kind = p_unit_kind and u.id = p_unit_id)
  then
    raise exception 'next-action facts are not available' using errcode = '42501';
  end if;
  if p_unit_kind = 'client' then v_client := p_unit_id; else v_conversation := p_unit_id; end if;
  v_finance := coalesce(public.can_view_artist_finance(p_artist_id), false);

  -- 3. A bounded answer or none: a truncated history could close what is open.
  if (select count(*) from public.communication_messages m
        join public.communication_conversations c on c.id = m.conversation_id and c.artist_id = m.artist_id
        where m.artist_id = p_artist_id and (c.client_id = v_client or c.id = v_conversation)) > 2000
  then raise exception 'next-action fact bound exceeded' using errcode = '54000'; end if;

  with
  art as (select id, timezone from public.artists where id = p_artist_id),
  e as (select * from public.enquiries where artist_id = p_artist_id and client_id = v_client),
  -- includes another client's project that names this client's enquiry, to report it
  ap as (select p.*, case when e.client_id = p.client_id
          and count(*) over (partition by p.enquiry_id) = 1 then e.id end link,
        case when p.enquiry_id is null then null
             when e.id is null or e.client_id <> p.client_id then 'enquiry_mismatch'
             when count(*) over (partition by p.enquiry_id) > 1 then 'enquiry_has_several_projects' end problem
      from public.projects p left join e on e.id = p.enquiry_id
      where p.artist_id = p_artist_id and (p.client_id = v_client or p.enquiry_id in (select id from e))),
  p as (select * from ap where client_id = v_client),
  rec as (select x.* from (
        select 'session' kind, id, project_id, enquiry_id, client_id,
            -- a confirmed visit needs no action: urgent is a move request or an unconfirmed near date
            status in ('draft','proposed','confirmed') and coalesce(client_response = 'reschedule_requested'
                and client_response_calendar_version = calendar_version, false)
              or status in ('draft','proposed') and start_at between now() and now() + interval '7 days' urgent
          from public.sessions where artist_id = p_artist_id
        union all select 'follow_up', id, project_id, enquiry_id, client_id, due_at <= now() from public.follow_ups
          where artist_id = p_artist_id and status = 'open'
        union all select 'email', id, project_id, enquiry_id, client_id, status = 'failed' from public.email_messages
          where artist_id = p_artist_id and status in ('failed','draft')) x
      where x.client_id = v_client or x.enquiry_id in (select id from e) or x.project_id in (select id from p)),
  ref as (select x.kind, x.id,
        -- urgency only from a record that itself names this client
        coalesce(x.urgent and x.client_id = v_client, false) urgent, case
        when x.client_id is not null and x.client_id is distinct from v_client then 'target_mismatch'
        when x.project_id is null and x.enquiry_id is null then
          case when x.kind = 'session' then 'no_unit'
               when not exists (select 1 from (
                   select client_id from e union all select client_id from p
                   union all select client_id from public.sessions where artist_id = p_artist_id and client_id = v_client
                   union all select client_id from public.communication_conversations
                     where artist_id = p_artist_id and client_id = v_client) known) then 'client_unproven' end
        when x.project_id is not null and p.id is null then 'target_mismatch'
        when x.enquiry_id is not null and e.id is null then 'target_mismatch'
        when x.project_id is not null and x.enquiry_id is not null and p.link is distinct from e.id
          then 'conflicting_targets' end problem
      from rec x left join p on p.id = x.project_id left join e on e.id = x.enquiry_id),
  s as (select s.* from public.sessions s join ref r on r.kind = 'session' and r.id = s.id and r.problem is null),
  fu as (select f.* from public.follow_ups f join ref r on r.kind = 'follow_up' and r.id = f.id and r.problem is null),
  em as (select m.* from public.email_messages m join ref r on r.kind = 'email' and r.id = m.id and r.problem is null),
  c as (select * from public.communication_conversations
      where artist_id = p_artist_id and (client_id = v_client or id = v_conversation)),
  -- identity as recorded at receipt; NULL unless every recorded value still agrees
  m as (select m.id, m.conversation_id, m.direction::text direction, m.origin::text origin,
        m.status::text status, m.message_type, m.body, m.sent_at, m.created_at, c.client_id,
        case when m.direction = 'inbound' then m.provider_timestamp
             else coalesce(m.sent_at, m.provider_timestamp) end at,
        coalesce(m.provider_timestamp, m.created_at) marked_at,
        case when a.artist_id = m.artist_id and a.conversation_id = m.conversation_id
          and a.channel = m.channel::text and a.client_id is not distinct from c.client_id
          then a.integration_key end own_key
      from public.communication_messages m
      join c on c.id = m.conversation_id
      left join crm_private.communication_message_accounts a on a.message_id = m.id
      where m.artist_id = p_artist_id),
  moved as (select a.message_id id from crm_private.communication_message_accounts a
      join public.communication_messages m on m.id = a.message_id and m.artist_id = p_artist_id
      where a.artist_id = p_artist_id and a.client_id = v_client
        and m.conversation_id not in (select id from c)),
  mk as (select m.id, (select k.reply_state from crm_private.client_reply_marks k
          where k.artist_id = p_artist_id and k.client_id = m.client_id and k.message_at = m.marked_at
            and k.source = 'operator' order by k.created_at desc, k.id desc limit 1) mark
      from m where m.direction = 'inbound' and 1 = (select count(*) from m x
        where x.direction = 'inbound' and x.client_id = m.client_id and x.marked_at = m.marked_at)),
  g as (select * from crm_private.gmail_client_email_activity
      where artist_id = p_artist_id and client_id = v_client and last_inbound_at is not null),
  -- a Today acknowledgement proves neither account nor message: listed, never applied
  k as (select distinct k.entity_id id from public.attention_acknowledgements k
      join c on c.id = k.entity_id
      where k.artist_id = p_artist_id and k.item_kind = 'conversation_reply'),
  dep as (select p.id, p.deposit_status::text status, p.deposit_amount, p.updated_at from p where v_finance),
  rc as (select t.id, q.project_id, t.occurred_at,
        case when exists (select 1 from public.payment_transactions r where r.payment_request_id = q.id
          and r.artist_id = q.artist_id and r.artist_id = p_artist_id and r.status = 'succeeded' and r.transaction_type in ('refund','partial_refund','adjustment'))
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
        'changed_at', updated_at)) from s), '[]'),
    'deposits', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', id, 'status', status, 'changed_at', updated_at,
        'amount', case when deposit_amount is null then null when deposit_amount = 0 then 0 else 1 end))
        from dep), '[]'),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', project_id, 'status', status, 'at', occurred_at)) from rc), '[]'),
    'follow_ups', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', project_id, 'enquiry_id', case when project_id is null then enquiry_id end,
        'client_id', client_id, 'status', status, 'due_at', due_at)) from fu), '[]'),
    'emails', coalesce((select jsonb_agg(jsonb_build_object('artist_id', p_artist_id, 'id', id,
        'project_id', project_id, 'enquiry_id', case when project_id is null then enquiry_id end,
        'client_id', client_id, 'status', status, 'at', coalesce(failed_at, created_at))) from em), '[]'),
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
  -- unplaced records may be another client's: report kind, reason and count, never an id
  coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'reason', problem, 'count', n, 'urgent', hot)
      order by kind, problem) from (
      select kind, problem, count(*) n, count(*) filter (where urgent) hot from (
        select 'project' kind, problem, false urgent from ap where problem is not null
        union all select 'acknowledgement', 'target_unproven', false from k
        union all select 'message', 'relinked', false from moved
        union all select kind, problem, urgent from ref where problem is not null) x
      group by kind, problem) q), '[]')
  into v_facts, v_unresolved;

  return jsonb_build_object('version', 'next-action-facts.1', 'artist_id', p_artist_id,
    'unit', jsonb_build_object('kind', p_unit_kind, 'id', p_unit_id),
    'facts', v_facts, 'unresolved', v_unresolved,
    'unknown', to_jsonb(array['provider_account','source_state','seen_ids','turns','agreements','overrides',
      'bare_agreement'] || case when v_finance then '{}'::text[] else array['finance'] end));
end
$fn$;

-- next-action-queue.v1, the only entry point. STABLE: it cannot write. It reads
-- the facts of the units on one page and returns codes and ids of those units.
create function public.read_next_action_queue(p_artist_id uuid, p_after_kind text default null,
  p_after_id uuid default null, p_limit integer default 25)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $fn$
declare
  v_page jsonb; v_unit jsonb; v_ans jsonb; v_doc jsonb; v_first jsonb; v_rows jsonb := '[]';
  v_rule text; v_rank int; v_review boolean; v_block text; v_urgent int; v_open int;
  v_also jsonb; v_target text; v_conversation text;
begin
  -- the caller first: nobody else learns even whether an argument is valid
  perform crm_private.next_action_caller(p_artist_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'page size must be 1 to 50' using errcode = '22023';
  end if;
  v_page := crm_private.next_action_units(p_artist_id, p_after_kind, p_after_id, p_limit);
  for v_unit in select * from jsonb_array_elements(v_page->'units') loop
    v_rule := null; v_rank := null; v_first := null; v_also := '[]'; v_target := null; v_conversation := null;
    v_open := 0;
    begin
      v_ans := crm_private.next_action_facts(p_artist_id, v_unit->>'kind', (v_unit->>'id')::uuid);
      v_doc := crm_private.na_resolve(v_ans->'facts', now());
      v_target := v_doc->'rows'->0->>'primary_unit';
      select r.rule_code, r.rank into v_rule, v_rank from crm_private.na_rules() r
        where r.rule_code = v_doc->'rows'->0->>'primary_rule';
      select u->'primary' into v_first from jsonb_array_elements(v_doc->'units') u where u->>'unit_key' = v_target;
      -- every other open duty stays listed: a pause or a stale source never hides it
      select coalesce(jsonb_agg(distinct o->>'rule_code'), '[]') into v_also
        from jsonb_array_elements(v_doc->'units') u, jsonb_array_elements(u->'obligations') o
        where o->>'rule_code' not in ('closed', coalesce(v_rule, ''));
      v_review := coalesce((select r.state = 'needs_review' from crm_private.na_rules() r where r.rule_code = v_rule), false);
      v_block := case when v_review and v_doc->'rows'->0->>'block' <> 'to_confirm' then 'review'
        else v_doc->'rows'->0->>'block' end;
      select coalesce(sum((x->>'count')::int), 0),
          coalesce(min(case when (x->>'urgent')::int > 0 then case x->>'kind' when 'session' then 10 when 'email' then 30 else 70 end end), 99)
        into v_open, v_urgent
        from jsonb_array_elements(v_ans->'unresolved') x where x->>'kind' <> 'acknowledgement';
      if v_urgent < coalesce(v_rank, 99) then
        -- the placed duty it outranks stays listed
        if v_rule is not null and v_rule <> 'closed' then v_also := v_also || to_jsonb(v_rule); end if;
        v_rule := 'unplaced_urgent'; v_rank := v_urgent; v_review := true;
        v_block := 'review'; v_first := null; v_target := null;
      elsif v_rule is null and v_open > 0 then v_rule := 'record_unplaced'; v_rank := 65; v_review := true;
        v_block := 'review';
      elsif v_rule is null then v_rule := 'nothing_open'; v_rank := 98; v_block := 'clear';
      end if;
      v_review := v_review or v_open > 0;
      if v_first->>'basis_kind' = 'message' then
        select m->>'conversation_id' into v_conversation
          from jsonb_array_elements(v_ans->'facts'->'messages') m where m->>'id' = v_first->>'basis_id';
      end if;
    exception when program_limit_exceeded then
      v_rule := 'fact_bound'; v_rank := 22; v_review := true; v_block := 'review';
    end;
    -- gmail:<client> is a pseudo-conversation inside the facts, not a record to
    -- point at: the row keeps its client and duty without it
    if v_target like 'gmail:%' then v_target := null; end if;
    if v_conversation like 'gmail:%' then v_conversation := null; end if;
    v_rows := v_rows || jsonb_build_object('unit', v_unit, 'rule', v_rule, 'rank', v_rank, 'block', v_block,
      'review', v_review, 'also', v_also, 'unplaced', v_open, 'target', v_target,
      'conversation_id', v_conversation, 'evidence', v_first->'evidence', 'missing', v_first->'missing');
  end loop;
  return jsonb_build_object('version', 'next-action-queue.v1', 'artist_id', p_artist_id, 'rows', v_rows,
    'complete', v_page->'complete', 'next_after', v_page->'next_after');
end
$fn$;

-- Least privilege: helpers are callable by the owner only.
revoke all on function
  crm_private.na_rules(),
  crm_private.na_check(jsonb),
  crm_private.na_units(jsonb),
  crm_private.na_convs(jsonb),
  crm_private.na_inbox(jsonb),
  crm_private.na_raw(jsonb, timestamptz),
  crm_private.na_resolve(jsonb, timestamptz),
  crm_private.next_action_unit_set(uuid),
  crm_private.next_action_caller(uuid),
  crm_private.next_action_units(uuid, text, uuid, integer),
  crm_private.next_action_facts(uuid, text, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.read_next_action_queue(uuid, text, uuid, integer)
  from public, anon, service_role;
grant execute on function public.read_next_action_queue(uuid, text, uuid, integer) to authenticated;
-- END draft: next_action_queue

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
