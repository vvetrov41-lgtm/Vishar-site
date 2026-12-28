# Plan

Base: `agent/platform-telegram-self-service` at `de25ffb4`. No overlap with #1754,
#1755, the calendar or the migration manifest. No earlier goal work was found in open
or recent pull requests, branches, specs or source.

## 1. This pull request: view and contract

- `admin/src/lib/finance-goals.ts`: configuration check, London months, figures.
- `admin/src/components/FinanceGoals.tsx`, `.css`, `lib/finance-goals-copy.ts` (en, ru).
- `statistics-api.ts`: optional `artistIds`, passed as `p_artist_ids`. Other calls are unchanged.
- Tests, and `node ux-preview/goals-preview.mjs <dir>` for one self-contained page
  checked at 320, 390 and 1280 px.

The card is not imported by the app. Rollback: revert.

## 2. Private configuration: separate proposal, needs approval

A migration is needed. A build variable would put the goals in the public CRM bundle,
and browser storage is neither private nor shared between devices.

- One table in `crm_private`, no API grants, no seed rows, `enabled` false by default:
  the two artists, two net goals, combined goal, giver, first month in force.
- One read function, `get_finance_goals(p_month)`, for `authenticated`. It returns
  `FinanceGoalsConfig` only when enabled, the caller is on the owner's explicit viewer
  list, and `has_artist_capability(artist, 'view_finance')` holds for **both** artists.
  Otherwise null, with no reason given.
- Goals keep their first month, so changing one does not rewrite past months.
- The owner enters values privately. No write function until one is asked for.
- pgTAP: absent, disabled, unlisted caller, one artist only, past month.

## 3. Month forecast: optional, separate proposal

Per artist: confirmed sessions from now to the end of the month, saved GBP price only,
less `studio_fee_for_price` with the guest rate, plus a count left out for no price.
Skip it if the overlay is not worth a change to the statistics core.

## 4. Mount

After step 2: read the configuration on Statistics and place the card above the money
section. Then exact-head CI, independent review and the usual release approval.

## Owner decisions

1. Who is on the viewer list.
2. Whether the combined goal equals the two personal goals or is its own number.
3. Whether step 3 is wanted.
