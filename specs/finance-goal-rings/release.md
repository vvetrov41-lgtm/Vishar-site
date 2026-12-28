# Release gate

Merging is not a release. Each step needs the owner's approval, in this order.

## 1. Migration order

`20261228060000` sorts after everything open at the time of writing:

| Pull request | Version |
| --- | --- |
| #1754, #1755 | `20261227150000`, `20261227160000` |
| #1758 | `20261228031500` |

`check-migration-order.mjs` refuses a version older than the base already has. So this
one merges **last**, or those three take new versions. Merge the function manifest by
regenerating it, never by hand.

The calendar release gate expects a ledger of exactly 477 versions. Apply this migration
only after that release has finished, through a new protected gate for ledger 478. Do not
edit the calendar gate.

## 2. Before applying

- [ ] Independent review of the exact head and green CI on it.
- [ ] Production ledger is exactly the expected one, and a fresh backup exists.
- [ ] Dry run lists one file: `20261228060000_finance_goal_rings.sql`.

After applying: the function manifest matches, the four tables are empty, and Statistics
looks as before. An older or newer CRM build works either way.

## 3. Private configuration

Entered by the owner in the database console. Real names, ids and amounts never go into
this repository, a pull request, a log or a chat. Placeholders are in angle brackets.

```sql
begin;
insert into crm_private.finance_goal_groups
  (workspace_id, first_artist_id, first_workspace_id, second_artist_id, second_workspace_id, surplus_from)
select a.workspace_id, a.id, a.workspace_id, b.id, b.workspace_id, a.id
from public.artists a, public.artists b
where a.id = '<artist A>' and b.id = '<artist B>';

insert into crm_private.finance_goal_targets
  (workspace_id, from_month, first_goal_pence, second_goal_pence)
select workspace_id, '<YYYY-MM-01>', <goal A in pence>, <goal B in pence>
from crm_private.finance_goal_groups where first_artist_id = '<artist A>';

insert into crm_private.finance_goal_access (workspace_id, profile_id, level)
select workspace_id, '<profile>', '<goals | plan_view | plan_record>'
from crm_private.finance_goal_groups where first_artist_id = '<artist A>';

update crm_private.finance_goal_groups set enabled = true where first_artist_id = '<artist A>';
commit;
```

`planning_enabled` stays false until the rings are accepted. A changed goal is a new row in
`finance_goal_targets` with its first month; do not edit an old one.

## 4. Acceptance

- [ ] Each artist's net equals the Statistics studio share for the same London month.
- [ ] The combined ring is the sum of the two nets, and its goal the sum of the two goals.
- [ ] A listed viewer sees the card; an unlisted one, and one with finance access to a
      single artist, see Statistics as before.
- [ ] A month with a paid session that has no price shows no combined number.
- [ ] Then `planning_enabled = true`, and the owner opens a month they are really settling.
      Payments and the paid state of rent are the same before and after.

## 5. Rollback

1. `update crm_private.finance_goal_groups set enabled = false;` The card disappears on the
   next load; no deploy. `planning_enabled = false` alone hides only the plan.
2. Revert the CRM build if the page itself is at fault. The migration can stay.
3. Do not drop `rent_reserve_events` once it holds records: it is the only copy of the
   debt. Removing the schema is a new forward migration after an export.

## Limits

The plan is what the owner stated. The CRM has no proof that a reserve exists, that rent
is unpaid or that it was later paid, so none of these figures is accounting.

## Shared view: its own gate

Sections 1 to 5 describe the first release, `20261228060000`, which is applied. The shared view
is a second, separate release and each step needs the owner's approval.

**Order.** `20261228140000` sorts after `20261228100000` (#1758, in the base) and
`20261228120000` (#1763, open). `check-migration-order.mjs` refuses a version older than the base
has, so merge it after #1763, or give that one a later version first. On each new base regenerate the function manifest from a
database built from that base; never merge it by hand.

**Before applying**

- [ ] Independent review of the exact head and green CI on it.
- [ ] The ledger is exactly the one the protected gate expects, and a fresh backup exists.
- [ ] The dry run lists only the approved files.

After applying: no row has `shared_goals`, the manifest matches, and Statistics looks as before.
Apply the migration before the CRM build. An older build works either way; a newer one on an older
database shows no shared card.

**Issuing access.** By hand, in the database console, after acceptance of the build. First check
that the profile has `can_view_finance` on their own artist only and an active membership in that
artist's workspace. Do not add any finance right to make the card appear.

```sql
insert into crm_private.finance_goal_access (workspace_id, profile_id, level, shared_goals)
select workspace_id, '<participant profile>', 'goals', true
from crm_private.finance_goal_groups where first_artist_id = '<artist A>'
on conflict (workspace_id, profile_id) do update set level = 'goals', shared_goals = true
where finance_goal_access.level = 'goals';
```

It must report one row.

**Acceptance**

- [ ] The participant sees three rings; every net equals the owner's card for the same month.
- [ ] Their Statistics has no finance section for the other artist, before and after.
- [ ] The owner's card, plan and form are as before.

**Rollback.** `update crm_private.finance_goal_access set shared_goals = false where profile_id = '<participant profile>';`
The card disappears on the next check of the session; no deploy. The column and function can stay.
