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
