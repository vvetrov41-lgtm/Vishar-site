# Net goal rings

Three rings for a calendar month: both artists together, then each on their own.
They answer one question: how close is this month's net to the goal?

Status: the rings and the plan are released (#1756). The shared view below is source only.
The card is mounted on Statistics and stays invisible until the owner enters a private
configuration ([release](release.md)). All figures, names and ids in this folder, the tests and the preview
are invented. Real goals and the two participants never enter this public repository.

## Figures

| Figure | Source |
| --- | --- |
| Session value, rent, net | `get_statistics` → `artists[].current.finance.studio_share`: `gross`, `studio_fee`, `artist_net` |
| Which sessions | Completed, paid `tattoo_session` and `touch_up`, by session start, analytics exclusions applied |
| Rent | `crm_private.studio_fee_for_price`, per session: 30% up to 180, or the recorded guest rate. Never recalculated here |
| Unpaid | `unpaid_sessions`: completed, any payment status but paid. A count beside the total, never inside it |
| Incomplete | `incomplete_sessions`: paid, but no usable GBP price. Another currency lands here too |
| Month | First to first of the month, midnight Europe/London, whatever the browser's zone |

Rent is calculated, not proof of a transfer. Deposits and receipts are not read.

## Rules

1. Net above the configured giver's own goal counts towards the other artist, up to
   what that artist still lacks. One direction only; `surplusFrom: null` turns it off.
2. Credit is progress. Neither net changes, and the two are shown on separate lines.
3. The combined ring adds the two nets. Credit is never added: it is already in the
   giver's net. The combined goal is the sum of the two private goals.
4. If either artist is incomplete, unauthorized or in another currency, there is no
   combined total and no credit. A complete artist still shows their own ring.
5. An answer for another month is refused, so a slow reply cannot appear under a new
   month's name.
6. Confirmed future work is an optional thin arc, off at first, never part of net.
   One bad, repeated or unknown entry, or another source, hides it whole.
7. No configuration, a malformed one, or a participant outside the viewer's artist
   scope: the card does not render and no figure is read. The same when the page is
   filtered to an artist outside the pair.

Server figures are taken as they are or not at all. Amounts must be real numbers in exact
pounds and pence, counts whole and not negative, value less rent equal to net, and the
answer for exactly the two artists, once each. A missing, blank, null or contradictory
field makes that artist unavailable. It is never read as zero, and nothing can be planned
from it. A sum too large to be exact counts as unknown. The figures are aggregates, so counting each session once is the server's part.

## What the server cannot answer yet

`finance.forecast` is not usable for rule 6. It covers every confirmed session from
now on with no month boundary, includes estimates, and is before rent. Rent is capped
per session, so it cannot be taken from the sum. `MonthForecast` is a separate input
and the switch stays hidden until the server supplies it (plan, step 3).

## Who sees and who records

A group is two artists and the exact workspace of each, private in the database. A viewer
needs a row naming them **and** `view_finance` on both artists. Three levels:

| Level | Goals and net | Reserve and debt | Record |
| --- | --- | --- | --- |
| `goals` | yes | no | no |
| `plan_view` | yes | yes | no |
| `plan_record` | yes | yes | only an owner of the installation or of both workspaces |

Every other case gets the same empty answer, with no reason. That includes a delegated
client token, an artist who moved to another workspace, and a viewer named in two groups.

An answer on screen belongs to the viewer, role, memberships and artist list it was read
for. If any of them changes, or is loading, the figures go in the same render. A failed
read removes them too and offers only a retry; a refused one leaves nothing. Focus is kept
only while the same viewer and scope is read again.

### Shared view

A participant with `view_finance` on their own artist only can be shown the shared goals
without being given finance access to the other. `get_finance_goals` stays closed to them;
`get_shared_finance_goals(month)` answers when all of this holds:

- the owner has set `shared_goals` on that profile's `goals` row, in exactly one enabled group;
- both artists are active and still in their pinned workspaces;
- the profile is active, has `view_finance` on exactly one of the two artists, and belongs to
  that artist's workspace;
- the token is not a delegated client token, and the month is a London month that has started.

The caller sends a month and nothing else. The answer holds, per artist, the name, goal, net
after rent, credit received, and the planned total with its outstanding debt. It has no session
value, rent, session, client, payment, declared reserve, planning event, note or key, and no id
of the other artist. If either month is incomplete, in another currency or not exact, neither net
is returned. The same `statistics_studio_share` and the same credit rule supply every figure.

The answer also carries `admission`, a hash that names this issued access to this exact pair. It
is the same for every month and changes with the group, a new row, the pair or a pinned workspace.
The hash includes a random value that never leaves the database, so it reveals no id. The card is
bound to viewer, own artist and admission. A past month must repeat both the artist and the
admission; if it is refused, fails or names another one, the whole card is hidden until a new read.

It is read-only. From the totals the viewer does learn the other artist's monthly net: that is
what sharing the rings means, and why it needs the owner's explicit row.

## Rent reserve plan

When a net salary goal is not reached, the owner may count part of a rent reserve
towards it by hand. That leaves rent debt, shown on its own line and carried forward
until a repayment or adjustment is noted.

It is a planning note. It is not a transfer, payment, receipt or ledger entry, and it
never marks rent as paid. Statistics calculates studio rent; it does not show that a
reserve exists or that rent is unpaid. Both amounts come only from the owner's
declaration, and neither is ever derived.

8. Off without an enabled private plan. The owner opens one artist's month to settle it,
   when they decide: no calendar cutoff, since the last working day can come before the
   month ends, and nothing opens or applies itself. It takes one
   statement for that month: reserve available and rent unpaid. Restating either adds
   an event; the latest one counts.
9. A month's planned total is at most the smallest of the goal shortfall **after credit**,
   the declared reserve and the declared unpaid rent. Every amount is typed and submitted by a person.
10. Net, credited progress and planned progress are three separate lines. A plan is in
    no percent, and the combined ring stays earned net only; the combined breakdown names the planned
    sum as not earned. A plan creates no surplus and no credit.
11. Events are append-only: `allocate`, `reverse` (cancels one allocation, progress and
    debt), `repay` and `adjust` (debt only). `reverse` and `adjust` need a reason.
12. The same key and content counts once. The same key with other content, including
    the shortfall it was decided on, is refused, and so is a figure that does not belong to
    that kind of event. A log that takes debt below zero, or holds one key twice with different content, stops the plan for review.
13. Unknown figures, no declaration or no access: nothing can be planned. Debt already
    recorded stays visible while its own log is sound.
14. If a late payment lowers the shortfall below what was planned, the month asks for
    review. The plan is not cut silently; the owner cancels or corrects it.
    The server checks 8 to 13 again, one writer at a time, on figures it reads itself.
    It refuses an allocation decided on a shortfall, reserve or rent that has since moved.
15. Debt at a month is the sum of events up to that month. Repayments and adjustments are
    noted in the current month, so past months do not change.

A declaration means: what is available now, before this month's allocations and after
everything planned in earlier months.

## Interaction

- Each ring is a button. Tap, click, Enter or Space opens one breakdown below; Escape
  closes it and keeps focus. Controls are at least 44 px; it fits 320 px.
- Breakdown: session value, rent, net, goal, short or above, credit, share of the
  combined net, paid and unpaid counts.
- Own progress is a solid arc, credit is cut into strokes, a planned amount is an
  outline, confirmed work is thin.
  None relies on colour, and the text says the same. Reduced motion stops the arcs.
- The plan sits under the artist's breakdown: declared amounts, debt, one form. It offers
  only what is possible now, and a retry after a lost answer reuses its key.
- An artist's percent is own net up to the goal plus the credit received, over the goal. The
  giver therefore stops at 100%; net, the amount above goal and the credit given are separate
  lines. The combined percent is both nets once. All round down, so 99.9% never reads as reached.

## Placement

A compact card on Statistics, above the money section; the current period picker and
sections stay as they are. **No entry on Today**: it is for the day's work and triage,
a monthly figure asks for no action there, and Today may be open beside a
client.

## OpenUI references

[21ar/open-ui](https://github.com/21ar/open-ui/tree/9cb21bdeb84792eefdb07a08a99145890113c048)
at `9cb21bde`. Ideas only; no code, image or asset was copied.

| Source | Taken | Left out |
| --- | --- | --- |
| [1830731252, Google Fit rings](https://github.com/21ar/open-ui/blob/9cb21bdeb84792eefdb07a08a99145890113c048/guides/references/1830731252/DESIGN.md) | The figure inside its ring; tapping the ring is the way in; one fixed anchor | Nested rings and the morph to an icon: three nested targets are too small to tap |
| [1549678505, GrowPal stats](https://github.com/21ar/open-ui/blob/9cb21bdeb84792eefdb07a08a99145890113c048/guides/references/1549678505/DESIGN.md) | Period switch above, breakdown below the figure it explains | Counting numbers: money should not pass through wrong values |

Colours, type, radii and buttons are the approved CRM tokens; no colour was added.
