-- 20261228060000_finance_goal_rings.sql
--
-- Private storage behind the net goal rings on Statistics, and the manual rent
-- reserve plan beside them. Contract: specs/finance-goal-rings.
--
-- * Off by default. No row is created here, so nothing changes for anyone until
--   the owner enters a private configuration by hand.
-- * One group names exactly two artists and pins the workspace of each. If an
--   artist later moves, the group stops answering.
-- * A caller needs a row in finance_goal_access and view_finance on BOTH artists.
--   Seeing the goals, seeing the plan and recording in it are separate levels,
--   and recording also requires an owner.
-- * The plan is a note. Reserve and unpaid rent are what the owner declared.
--   Nothing here reads or writes a payment, a receipt, a session or a ledger.
-- * Net and rent come from crm_private.statistics_studio_share, the same figures
--   get_statistics returns. There is no second rent rule here.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.finance_goal_groups (
  workspace_id        uuid primary key references public.workspaces (id) on delete restrict,
  first_artist_id     uuid not null references public.artists (id) on delete restrict,
  first_workspace_id  uuid not null references public.workspaces (id) on delete restrict,
  second_artist_id    uuid not null references public.artists (id) on delete restrict,
  second_workspace_id uuid not null references public.workspaces (id) on delete restrict,
  surplus_from        uuid,
  enabled             boolean not null default false,
  planning_enabled    boolean not null default false,
  created_at          timestamptz not null default now(),
  constraint finance_goal_groups_two_artists check (first_artist_id <> second_artist_id),
  constraint finance_goal_groups_home check (workspace_id in (first_workspace_id, second_workspace_id)),
  constraint finance_goal_groups_giver check (surplus_from in (first_artist_id, second_artist_id))
);

-- A changed goal is a new row, so earlier months keep the goal they had.
create table crm_private.finance_goal_targets (
  workspace_id      uuid not null references crm_private.finance_goal_groups (workspace_id) on delete restrict,
  from_month        date not null check (extract(day from from_month) = 1),
  first_goal_pence  bigint not null check (first_goal_pence between 1 and 100000000000),
  second_goal_pence bigint not null check (second_goal_pence between 1 and 100000000000),
  primary key (workspace_id, from_month)
);

create table crm_private.finance_goal_access (
  workspace_id uuid not null references crm_private.finance_goal_groups (workspace_id) on delete cascade,
  profile_id   uuid not null references public.profiles (id) on delete cascade,
  level        text not null check (level in ('goals', 'plan_view', 'plan_record')),
  primary key (workspace_id, profile_id)
);

-- recorded_by has no foreign key on purpose: the record outlives the account.
create table crm_private.rent_reserve_events (
  id              bigint generated always as identity primary key,
  key             uuid not null unique,
  workspace_id    uuid not null references crm_private.finance_goal_groups (workspace_id) on delete restrict,
  artist_id       uuid not null references public.artists (id) on delete restrict,
  month           date not null check (extract(day from month) = 1),
  kind            text not null check (kind in ('declare', 'allocate', 'reverse', 'repay', 'adjust')),
  amount_pence    bigint check (abs(amount_pence) between 1 and 100000000000),
  reserve_pence   bigint check (reserve_pence between 0 and 100000000000),
  unpaid_pence    bigint check (unpaid_pence between 0 and 100000000000),
  shortfall_pence bigint,
  reverses        uuid unique references crm_private.rent_reserve_events (key),
  note            text check (btrim(note) <> '' and char_length(note) <= 200),
  recorded_by     uuid not null,
  recorded_at     timestamptz not null default clock_timestamp(),
  -- shortfall_pence: what the server read when it accepted an allocation.
  constraint rent_reserve_events_shape check (
    (kind = 'declare') = (amount_pence is null)
    and num_nonnulls(reserve_pence, unpaid_pence) = case when kind in ('declare', 'allocate') then 2 else 0 end
    and (kind = 'allocate') = (shortfall_pence is not null)
    and (kind = 'reverse') = (reverses is not null)
    and (kind not in ('reverse', 'adjust') or note is not null)
    and (kind = 'adjust' or coalesce(amount_pence, 1) > 0)
  )
);
create index rent_reserve_events_artist_idx on crm_private.rent_reserve_events (workspace_id, artist_id, month, id);

alter table crm_private.finance_goal_groups enable row level security;
alter table crm_private.finance_goal_targets enable row level security;
alter table crm_private.finance_goal_access enable row level security;
alter table crm_private.rent_reserve_events enable row level security;
revoke all on table crm_private.finance_goal_groups, crm_private.finance_goal_targets,
  crm_private.finance_goal_access, crm_private.rent_reserve_events
  from public, anon, authenticated, service_role;
revoke all on sequence crm_private.rent_reserve_events_id_seq
  from public, anon, authenticated, service_role;

create function crm_private.rent_reserve_events_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'rent reserve events are append-only' using errcode = '55000';
end;
$$;

create trigger rent_reserve_events_append_only
  before update or delete or truncate on crm_private.rent_reserve_events
  for each statement execute function crm_private.rent_reserve_events_append_only();

-- The caller's level in one group, or null. Delegated client tokens get none.
create function crm_private.finance_goal_level(p_workspace_id uuid)
returns text
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select a.level
  from crm_private.finance_goal_groups g
  join crm_private.finance_goal_access a on a.workspace_id = g.workspace_id and a.profile_id = auth.uid()
  join public.artists f on f.id = g.first_artist_id and f.workspace_id = g.first_workspace_id
  join public.artists s on s.id = g.second_artist_id and s.workspace_id = g.second_workspace_id
  where g.workspace_id = p_workspace_id
    and g.enabled
    and nullif(btrim(auth.jwt() ->> 'client_id'), '') is null
    and crm_private.has_artist_capability(g.first_artist_id, 'view_finance')
    and crm_private.has_artist_capability(g.second_artist_id, 'view_finance');
$$;

-- Recording: the level, plus an owner of the installation or of both workspaces.
create function crm_private.may_record_rent_reserve(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select crm_private.finance_goal_level(p_workspace_id) = 'plan_record' and exists (
    select 1 from crm_private.finance_goal_groups g
    where g.workspace_id = p_workspace_id
      and g.planning_enabled
      and (public.is_owner() or not exists (
        select 1 from unnest(array[g.first_workspace_id, g.second_workspace_id]) needed(id)
        where not crm_private.has_workspace_capability(needed.id, 'view')
           or not exists (
             select 1 from crm_private.workspace_access w
             where w.workspace_id = needed.id and w.profile_id = auth.uid()
               and w.is_active and w.workspace_role = 'owner')
      ))
  );
$$;

-- What one artist still lacks after the other's surplus, in pence. Null when
-- either artist's month is incomplete or no goal was in force.
create function crm_private.finance_goal_shortfall(p_workspace_id uuid, p_artist_id uuid, p_month date)
returns bigint
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  with target as (
    select g.first_artist_id, g.second_artist_id, g.surplus_from, t.first_goal_pence, t.second_goal_pence
    from crm_private.finance_goal_groups g
    join crm_private.finance_goal_targets t on t.workspace_id = g.workspace_id and t.from_month <= p_month
    where g.workspace_id = p_workspace_id
    order by t.from_month desc
    limit 1
  ),
  figures as (
    select m.artist_id, m.goal, t.surplus_from, crm_private.statistics_studio_share(
      m.artist_id,
      p_month::timestamp at time zone 'Europe/London',
      (p_month + interval '1 month')::timestamp at time zone 'Europe/London') as share
    from target t
    cross join lateral (values (t.first_artist_id, t.first_goal_pence), (t.second_artist_id, t.second_goal_pence)) m(artist_id, goal)
  ),
  checked as (
    select artist_id, goal, surplus_from, (share ->> 'artist_net')::numeric * 100 as net
    from figures
    where share ->> 'currency' = 'GBP'
      and (share ->> 'incomplete_sessions')::integer = 0
      and (share ->> 'artist_net')::numeric >= 0
      and (share ->> 'artist_net')::numeric * 100 = trunc((share ->> 'artist_net')::numeric * 100)
  )
  select greatest(own.goal - own.net - case
      when own.surplus_from = other.artist_id then greatest(other.net - other.goal, 0) else 0 end, 0)::bigint
  from checked own
  join checked other on other.artist_id <> own.artist_id
  where own.artist_id = p_artist_id;
$$;

create function public.get_finance_goals()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_ids uuid[];
  g crm_private.finance_goal_groups;
  v_versions jsonb;
  v_plan jsonb;
begin
  select array_agg(x.workspace_id) into v_ids
  from crm_private.finance_goal_groups x
  where crm_private.finance_goal_level(x.workspace_id) is not null;
  -- None, or more than one to choose from: no answer and no reason.
  if cardinality(v_ids) is distinct from 1 then
    return null;
  end if;
  select * into g from crm_private.finance_goal_groups x where x.workspace_id = v_ids[1];

  select jsonb_agg(jsonb_build_object(
    'from', to_char(t.from_month, 'YYYY-MM-DD'),
    'currency', 'GBP',
    'participants', jsonb_build_array(
      jsonb_build_object('artistId', g.first_artist_id, 'netGoal', round(t.first_goal_pence / 100.0, 2)),
      jsonb_build_object('artistId', g.second_artist_id, 'netGoal', round(t.second_goal_pence / 100.0, 2))),
    'surplusFrom', g.surplus_from) order by t.from_month)
  into v_versions
  from crm_private.finance_goal_targets t
  where t.workspace_id = g.workspace_id;
  if v_versions is null then
    return null;
  end if;

  if g.planning_enabled and crm_private.finance_goal_level(g.workspace_id) in ('plan_view', 'plan_record') then
    select jsonb_build_object(
      'enabled', true,
      'currency', 'GBP',
      -- The latest statement counts; earlier ones stay in the log.
      'declarations', coalesce((
        select jsonb_agg(jsonb_build_object(
          'artistId', d.artist_id, 'month', to_char(d.month, 'YYYY-MM-DD'),
          'availableReserve', round(d.reserve_pence / 100.0, 2), 'unpaidRent', round(d.unpaid_pence / 100.0, 2)))
        from (select distinct on (e.artist_id, e.month) e.*
              from crm_private.rent_reserve_events e
              where e.workspace_id = g.workspace_id and e.kind = 'declare'
              order by e.artist_id, e.month, e.id desc) d), '[]'::jsonb),
      'events', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'key', e.key, 'artistId', e.artist_id, 'month', to_char(e.month, 'YYYY-MM-DD'), 'kind', e.kind,
          'amount', round(e.amount_pence / 100.0, 2), 'reverses', e.reverses, 'note', e.note)) order by e.id)
        from crm_private.rent_reserve_events e
        where e.workspace_id = g.workspace_id and e.kind <> 'declare'), '[]'::jsonb))
    into v_plan;
  end if;

  return jsonb_build_object(
    'workspaceId', g.workspace_id,
    'versions', v_versions,
    'plan', v_plan,
    'mayRecord', crm_private.may_record_rent_reserve(g.workspace_id));
end;
$$;

-- One planning event. Every rule the browser shows is checked again here, on
-- figures read after the group is locked.
create function public.record_rent_reserve_event(
  p_workspace_id uuid,
  p_key uuid,
  p_artist_id uuid,
  p_month date,
  p_kind text,
  p_amount_pence bigint default null,
  p_reserve_pence bigint default null,
  p_unpaid_pence bigint default null,
  p_reverses uuid default null,
  p_note text default null,
  p_seen_shortfall_pence bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  g crm_private.finance_goal_groups;
  v_earlier crm_private.rent_reserve_events;
  v_declared crm_private.rent_reserve_events;
  v_target crm_private.rent_reserve_events;
  v_note text := nullif(btrim(p_note), '');
  v_current date := date_trunc('month', now() at time zone 'Europe/London')::date;
  v_shortfall bigint;
  v_allocated bigint;
begin
  if not coalesce(crm_private.may_record_rent_reserve(p_workspace_id), false) then
    raise exception 'recording a rent reserve plan is not permitted' using errcode = '42501';
  end if;
  -- One writer at a time per group. The statements below read what the last one
  -- committed, and permission is checked again in case it changed meanwhile.
  select * into g from crm_private.finance_goal_groups x where x.workspace_id = p_workspace_id for update;
  if not coalesce(crm_private.may_record_rent_reserve(p_workspace_id), false)
     or p_artist_id is null or p_artist_id not in (g.first_artist_id, g.second_artist_id) then
    raise exception 'recording a rent reserve plan is not permitted' using errcode = '42501';
  end if;
  if p_key is null or p_month is null or extract(day from p_month) <> 1
     or p_kind is null or p_kind not in ('declare', 'allocate', 'reverse', 'repay', 'adjust') then
    raise exception 'invalid rent reserve event' using errcode = '22023';
  end if;
  -- A figure that does not belong to this kind is refused, never ignored.
  if (p_kind not in ('declare', 'allocate') and num_nonnulls(p_reserve_pence, p_unpaid_pence) > 0)
     or (p_kind <> 'allocate' and p_seen_shortfall_pence is not null)
     or (p_kind <> 'reverse' and p_reverses is not null)
     or (p_kind = 'declare' and p_amount_pence is not null) then
    raise exception 'this event carries figures of another kind' using errcode = '22023';
  end if;

  select * into v_earlier from crm_private.rent_reserve_events e where e.key = p_key;
  if found then
    if (v_earlier.workspace_id, v_earlier.artist_id, v_earlier.month, v_earlier.kind, v_earlier.amount_pence,
        v_earlier.reserve_pence, v_earlier.unpaid_pence, v_earlier.shortfall_pence, v_earlier.reverses, v_earlier.note)
       is not distinct from
       (p_workspace_id, p_artist_id, p_month, p_kind, p_amount_pence,
        p_reserve_pence, p_unpaid_pence, p_seen_shortfall_pence, p_reverses, v_note) then
      return jsonb_build_object('status', 'replayed');
    end if;
    raise exception 'this key was used for another event' using errcode = '23505';
  end if;

  -- No calendar cutoff: the owner may settle a month before it ends. A future
  -- month, or one before the first goal, has nothing to settle.
  if p_month > v_current or not exists (
    select 1 from crm_private.finance_goal_targets t where t.workspace_id = p_workspace_id and t.from_month <= p_month) then
    raise exception 'this month cannot be settled' using errcode = '22023';
  end if;

  if p_kind = 'allocate' then
    select * into v_declared from crm_private.rent_reserve_events e
    where e.workspace_id = p_workspace_id and e.artist_id = p_artist_id and e.month = p_month and e.kind = 'declare'
    order by e.id desc limit 1;
    if not found then
      raise exception 'the owner has not opened this month' using errcode = '55000';
    end if;
    v_shortfall := crm_private.finance_goal_shortfall(p_workspace_id, p_artist_id, p_month);
    if v_shortfall is null
       or p_seen_shortfall_pence is distinct from v_shortfall
       or p_reserve_pence is distinct from v_declared.reserve_pence
       or p_unpaid_pence is distinct from v_declared.unpaid_pence then
      raise exception 'the figures are incomplete or have changed' using errcode = '55000';
    end if;
    select coalesce(sum(e.amount_pence), 0) into v_allocated from crm_private.rent_reserve_events e
    where e.workspace_id = p_workspace_id and e.artist_id = p_artist_id and e.month = p_month and e.kind = 'allocate'
      and not exists (select 1 from crm_private.rent_reserve_events r where r.reverses = e.key);
    if v_allocated + coalesce(p_amount_pence, 0) > least(v_shortfall, v_declared.reserve_pence, v_declared.unpaid_pence) then
      raise exception 'more than the shortfall, the reserve or the unpaid rent allows' using errcode = '55000';
    end if;
  elsif p_kind = 'reverse' then
    select * into v_target from crm_private.rent_reserve_events e
    where e.key = p_reverses and e.workspace_id = p_workspace_id and e.artist_id = p_artist_id
      and e.month = p_month and e.kind = 'allocate' and e.amount_pence = p_amount_pence
      and not exists (select 1 from crm_private.rent_reserve_events r where r.reverses = e.key);
    if not found then
      raise exception 'there is no such allocation to cancel' using errcode = '55000';
    end if;
  elsif p_kind in ('repay', 'adjust') and p_month <> v_current then
    raise exception 'a repayment or adjustment belongs to the current month' using errcode = '22023';
  end if;

  insert into crm_private.rent_reserve_events (
    key, workspace_id, artist_id, month, kind, amount_pence, reserve_pence, unpaid_pence,
    shortfall_pence, reverses, note, recorded_by)
  values (p_key, p_workspace_id, p_artist_id, p_month, p_kind, p_amount_pence, p_reserve_pence, p_unpaid_pence,
    v_shortfall, p_reverses, v_note, auth.uid());

  -- Debt is carried month to month and may never fall below zero in any of them.
  if exists (
    select 1 from (
      select sum(case when e.kind in ('reverse', 'repay') then -e.amount_pence else e.amount_pence end)
        over (order by e.month, e.id) as debt
      from crm_private.rent_reserve_events e
      where e.workspace_id = p_workspace_id and e.artist_id = p_artist_id and e.kind <> 'declare') running
    where running.debt < 0) then
    raise exception 'more than the outstanding debt' using errcode = '55000';
  end if;

  return jsonb_build_object('status', 'recorded');
end;
$$;

revoke all on function crm_private.rent_reserve_events_append_only() from public, anon, authenticated, service_role;
revoke all on function crm_private.finance_goal_level(uuid) from public, anon, authenticated, service_role;
revoke all on function crm_private.may_record_rent_reserve(uuid) from public, anon, authenticated, service_role;
revoke all on function crm_private.finance_goal_shortfall(uuid, uuid, date) from public, anon, authenticated, service_role;
revoke all on function public.get_finance_goals() from public, anon, authenticated, service_role;
revoke all on function public.record_rent_reserve_event(uuid, uuid, uuid, date, text, bigint, bigint, bigint, uuid, text, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.get_finance_goals() to authenticated;
grant execute on function public.record_rent_reserve_event(uuid, uuid, uuid, date, text, bigint, bigint, bigint, uuid, text, bigint)
  to authenticated;

comment on function public.get_finance_goals() is
  'Private net goals of one two-artist group for a listed viewer with view_finance on both artists. Null in every other case.';
comment on function public.record_rent_reserve_event(uuid, uuid, uuid, date, text, bigint, bigint, bigint, uuid, text, bigint) is
  'Owner-only planning note about a declared rent reserve. Moves no money and marks no rent as paid.';
