# Plan

Base: `agent/platform-telegram-self-service` at `de25ffb4`. One pull request, #1756.
Release steps, acceptance and rollback: [release.md](release.md).

## In this pull request

- `supabase/migrations/20261228060000_finance_goal_rings.sql`: four private tables, two
  functions for signed-in callers, no rows. Off until configured.
- `supabase/tests/418_finance_goal_rings.sql`: configuration, access, caps, keys, debt.
- `admin/src/lib/finance-goals.ts`, `rent-reserve-plan.ts`: checks, London months, figures.
- `admin/src/lib/finance-goals-api.ts`: the private read and the one planning write.
- `admin/src/components/FinanceGoals.tsx`, `RentReservePlan.tsx`: the card.
- `admin/src/components/StatisticsFinanceGoals.tsx`: the mount on Statistics. Today is unchanged.
- `node ux-preview/goals-preview.mjs <dir>`: one self-contained page, checked at 320, 390
  and 1280 px.

## Decisions

- The two artists may belong to different workspaces: a solo artist has their own. Each
  participant's workspace is pinned, and the group's id is one of the two.
- Net and rent are read through `crm_private.statistics_studio_share`, the function behind
  `get_statistics`. No second rent rule.
- Planning events are their own append-only table. They never touch payments, receipts,
  sessions or the Monzo ledger.
- Configuration has no screen and no write function. The owner enters it by hand.

## Follow-up: the shared view

A separate pull request on `6fb5b9f7`.

- `supabase/migrations/20261228140000_shared_finance_goals.sql`: two columns, sharing off for every
  existing row, and one read-only function. The released functions are not replaced.
- `supabase/tests/420_shared_finance_goals.sql`: what the participant gets and who gets nothing.
- The same card draws both reads. The shared one never calls `get_statistics` for the other artist.
- The artist percent counts the credit received and stops at 100% for the giver, in both reads.

## Not in these pull requests

Month forecast, optional. Per artist, tagged `confirmed_month_net`: distinct confirmed
sessions from now to the end of the month, saved GBP price only, less `studio_fee_for_price`
with the guest rate, plus a count left out for no price. Until then the switch stays hidden.
