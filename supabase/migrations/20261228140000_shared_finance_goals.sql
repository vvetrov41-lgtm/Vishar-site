-- 20261228140000_shared_finance_goals.sql
--
-- Lets the owner show the shared net goals of one existing two-artist group to
-- a participant who has finance access to their own artist only.
-- Contract: specs/finance-goal-rings.
--
-- * Off by default. Existing access rows keep shared_goals = false and nothing
--   is granted here. get_finance_goals and record_rent_reserve_event are as
--   they were, and view_finance is not widened for anyone.
-- * The caller names a month and nothing else. The group comes from the owner's
--   row for that profile, and the answer is totals: no price, rent, session,
--   client, payment, reserve, planning event, note or key.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table crm_private.finance_goal_access
  add column shared_goals boolean not null default false,
  -- Random per issued row. Only a hash that includes it ever leaves the database.
  add column admission uuid not null default gen_random_uuid(),
  add constraint finance_goal_access_shared_is_goals_only check (not shared_goals or level = 'goals');

create function public.get_shared_finance_goals(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_groups uuid[];
  v_own uuid[];
  v_admission text;
  g crm_private.finance_goal_groups;
  v_target crm_private.finance_goal_targets;
  v_first date;
  v_people jsonb;
  v_ready boolean;
begin
  if p_month is null or extract(day from p_month) <> 1
     or p_month > date_trunc('month', now() at time zone 'Europe/London')::date
     or nullif(btrim(auth.jwt() ->> 'client_id'), '') is not null
     or not coalesce(public.is_active_user(), false) then
    return null;
  end if;

  -- None, or more than one to choose from: no answer and no reason.
  select array_agg(a.workspace_id) into v_groups
  from crm_private.finance_goal_access a
  join crm_private.finance_goal_groups x on x.workspace_id = a.workspace_id
  where a.profile_id = auth.uid() and a.shared_goals and a.level = 'goals' and x.enabled;
  if cardinality(v_groups) is distinct from 1 then
    return null;
  end if;
  select * into g from crm_private.finance_goal_groups x where x.workspace_id = v_groups[1];

  -- Both artists still in their pinned workspaces.
  if (select count(*) from public.artists a
      where a.is_active
        and (a.id, a.workspace_id) in ((g.first_artist_id, g.first_workspace_id), (g.second_artist_id, g.second_workspace_id))) <> 2 then
    return null;
  end if;
  -- The caller has view_finance on exactly one of them and belongs to that
  -- artist's workspace. Finance access to both is what get_finance_goals serves.
  select array_agg(o.artist_id) into v_own
  from unnest(array[g.first_artist_id, g.second_artist_id]) o(artist_id)
  where crm_private.has_artist_capability(o.artist_id, 'view_finance');
  if cardinality(v_own) is distinct from 1
     or not coalesce(crm_private.has_workspace_capability(
       case when v_own[1] = g.first_artist_id then g.first_workspace_id else g.second_workspace_id end, 'view'), false) then
    return null;
  end if;

  select * into v_target from crm_private.finance_goal_targets t
  where t.workspace_id = g.workspace_id and t.from_month <= p_month
  order by t.from_month desc limit 1;
  if not found then
    return null;
  end if;
  select min(t.from_month) into v_first from crm_private.finance_goal_targets t where t.workspace_id = g.workspace_id;

  -- Names this issued access to this exact pair, so a reader can tell one group
  -- from another without learning either. Same row and pair, same value.
  select encode(sha256(convert_to(concat_ws('|', a.admission, a.profile_id, g.workspace_id,
      g.first_artist_id, g.first_workspace_id, g.second_artist_id, g.second_workspace_id), 'UTF8')), 'hex')
  into v_admission
  from crm_private.finance_goal_access a
  where a.workspace_id = g.workspace_id and a.profile_id = auth.uid();

  -- finance_goal_shortfall holds the one-way credit rule and is null unless both
  -- months are complete, in GBP and exact. The credit is what it took off.
  with people as (
    select m.place, m.artist_id, m.goal,
      crm_private.finance_goal_shortfall(g.workspace_id, m.artist_id, p_month) as remaining,
      (crm_private.statistics_studio_share(
        m.artist_id,
        p_month::timestamp at time zone 'Europe/London',
        (p_month + interval '1 month')::timestamp at time zone 'Europe/London') ->> 'artist_net')::numeric * 100 as net
    from (values (1, g.first_artist_id, v_target.first_goal_pence), (2, g.second_artist_id, v_target.second_goal_pence)) m(place, artist_id, goal)
  ),
  credited as (
    select p.*, greatest(p.goal - p.net, 0) - p.remaining as credit_in,
      bool_and(p.remaining is not null and p.net is not null) over () as ready
    from people p
  ),
  planned as (
    select c.*, coalesce(e.allocated, 0) as allocated, coalesce(e.debt, 0) as debt,
      coalesce(e.allocated, 0) = 0
        or (c.ready and coalesce(e.allocated <= least(c.remaining, d.reserve_pence, d.unpaid_pence) and d.id is not null, false)) as sound
    from credited c
    left join lateral (
      select sum(case when x.month <> p_month then 0 when x.kind = 'allocate' then x.amount_pence when x.kind = 'reverse' then -x.amount_pence else 0 end) as allocated,
        sum(case when x.kind in ('reverse', 'repay') then -x.amount_pence else x.amount_pence end) as debt
      from crm_private.rent_reserve_events x
      where x.workspace_id = g.workspace_id and x.artist_id = c.artist_id and x.month <= p_month and x.kind <> 'declare'
    ) e on true
    left join lateral (
      select x.id, x.reserve_pence, x.unpaid_pence from crm_private.rent_reserve_events x
      where x.workspace_id = g.workspace_id and x.artist_id = c.artist_id and x.month = p_month and x.kind = 'declare'
      order by x.id desc limit 1
    ) d on true
  )
  select bool_and(p.ready), jsonb_agg(jsonb_build_object(
      'self', p.artist_id = v_own[1],
      'name', a.display_name,
      'goal', round(p.goal / 100.0, 2),
      -- One unknown month hides both nets, so neither can be worked out.
      'net', case when p.ready then round(p.net / 100, 2) end,
      'creditedIn', case when p.ready then round(p.credit_in / 100, 2) end,
      'plan', case when g.planning_enabled then jsonb_build_object(
        'allocated', case when p.sound then round(p.allocated / 100, 2) end,
        'debt', round(p.debt / 100, 2)) end
    ) order by p.place)
  into v_ready, v_people
  from planned p join public.artists a on a.id = p.artist_id;

  return jsonb_build_object(
    'month', to_char(p_month, 'YYYY-MM-DD'),
    'firstMonth', to_char(v_first, 'YYYY-MM-DD'),
    'currency', 'GBP',
    'status', case when v_ready then 'ready' else 'incomplete' end,
    'artistId', v_own[1],
    'admission', v_admission,
    'participants', v_people);
end;
$$;

revoke all on function public.get_shared_finance_goals(date) from public, anon, authenticated, service_role;
grant execute on function public.get_shared_finance_goals(date) to authenticated;

comment on column crm_private.finance_goal_access.shared_goals is
  'Issued by the owner: this profile may read the group''s totals through get_shared_finance_goals with finance access to one of the two artists only.';
comment on function public.get_shared_finance_goals(date) is
  'Monthly totals of one two-artist group for a participant the owner has named. Read-only. Null in every other case.';
