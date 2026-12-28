# Net goal rings

Three rings for a calendar month: both artists together, then each on their own.
They answer one question: how close is this month's net to the goal?

Status: source only. Not mounted on any screen, no configuration exists, nothing
is deployed. All figures, names and ids in this folder, the tests and the preview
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
   giver's net. The combined goal is configured on its own, not summed.
4. If either artist is incomplete, unauthorized or in another currency, there is no
   combined total and no credit. A complete artist still shows their own ring.
5. An answer for another month is refused, so a slow reply cannot appear under a new
   month's name.
6. Confirmed future work is an optional thin arc, off at first, never part of net.
7. No configuration, a malformed one, or a participant outside the viewer's artist
   scope: the card does not render and nothing is read.

## What the server cannot answer yet

`finance.forecast` is not usable for rule 6. It covers every confirmed session from
now on with no month boundary, includes estimates, and is before rent. Rent is capped
per session, so it cannot be taken from the sum. `MonthForecast` is a separate input
and the switch stays hidden until the server supplies it (plan, step 3).

## Interaction

- Each ring is a button. Tap, click, Enter or Space opens one breakdown below; Escape
  closes it and keeps focus. Controls are at least 44 px; it fits 320 px.
- Breakdown: session value, rent, net, goal, short or above, credit, share of the
  combined net, paid and unpaid counts.
- Own progress is a solid arc, credit is cut into strokes, confirmed work is thin.
  None relies on colour, and the text says the same. Reduced motion stops the arcs.
- The percent is the artist's own net and rounds down, so 99.9% never reads as reached.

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
