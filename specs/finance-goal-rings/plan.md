# Plan

Base: `agent/platform-telegram-self-service` at `de25ffb4`. No overlap with #1754,
#1755, the calendar or the migration manifest. No earlier goal work was found in open
or recent pull requests, branches, specs or source.

## 1. This pull request: view and contract

- `admin/src/lib/finance-goals.ts`: configuration check, London months, figures.
- `admin/src/components/FinanceGoals.tsx`, `.css`, `lib/finance-goals-copy.ts` (en, ru).
- `statistics-api.ts`: optional `artistIds`, passed as `p_artist_ids`. Other calls are unchanged.
- `admin/src/lib/rent-reserve-plan.ts`, `components/RentReservePlan.tsx`: the manual plan.
  Recording goes to a callback; only the preview supplies one, in page memory.
- Tests, and `node ux-preview/goals-preview.mjs <dir>` for one self-contained page
  checked at 320, 390 and 1280 px.

The card is not imported by the app. Rollback: revert.

## 2. Private configuration: separate proposal, needs approval

A migration is needed. A build variable would put the goals in the public CRM bundle,
and browser storage is neither private nor shared between devices.

- One table in `crm_private`, no API grants, no seed rows, `enabled` false by default:
  exactly two artists, their net goals, giver, first month in force. The combined goal
  is their sum and is not stored.
- One read function, `get_finance_goals(p_month)`, for `authenticated`. It returns
  `FinanceGoalsConfig` only when enabled, the caller is on the owner's explicit viewer
  list, and `has_artist_capability(artist, 'view_finance')` holds for **both** artists.
  Otherwise null, with no reason given.
- Goals keep their first month, so changing one does not rewrite past months.
- The owner enters values privately. No write function until one is asked for.
- pgTAP: absent, disabled, unlisted caller, one artist only, past month.

## 2b. Private reserve plan: separate proposal, after step 2

Not written here. Default off; no seed rows; no link to payments, receipts, sessions or
the Monzo ledger. Tables in `crm_private`, RLS on, no grants to any API role:

| Table | Columns | Rule |
| --- | --- | --- |
| `rent_reserve_months` | artist, month, available reserve, unpaid rent, declared by, declared at | A row opens the month. Unique per artist and month |
| `rent_reserve_events` | id, key, artist, month, kind, amount in pence, reverses, reason, recorded by, recorded at | Append-only: update and delete refused by trigger. Unique `key`; unique `reverses` |

- `get_rent_reserve_plan(p_month)` returns `ReservePlan` under the same conditions as
  `get_finance_goals`, otherwise null.
- `record_rent_reserve_event(...)` is for the owner only. It takes a lock per artist,
  returns the stored event for a repeated key with the same content and refuses other
  content, then rechecks rules 8 to 14 against `get_statistics` figures read in the same
  transaction. The browser check is a convenience, not the gate.
- An allocation is accepted only from the owner, inside a month they have opened to
  settle, for the exact artist and month. It carries the shortfall and reserve the owner
  saw; if either differs from the server's reading, it is refused and shown again. No
  schedule, trigger or date creates one. The preview may be tried on any day.
- Author and time are set by the server. Changing a declaration writes an audit row.
- pgTAP: two concurrent allocations, repeated key, cap, reversal once, repayment above
  debt, one artist only, no change in any payment, receipt or session row.

## 3. Month forecast: optional, separate proposal

Per artist, tagged `confirmed_month_net`: distinct confirmed sessions from now to the end of the month, saved GBP price only,
less `studio_fee_for_price` with the guest rate, plus a count left out for no price.
Skip it if the overlay is not worth a change to the statistics core.

## 4. Mount

After step 2: read the configuration on Statistics and place the card above the money
section. Then exact-head CI, independent review and the usual release approval.

## Owner decisions

1. Who is on the viewer list.
2. Whether step 3 is wanted.
3. Whether viewers other than the owner may see the reserve and the debt.
