# Plan

Base: `agent/platform-telegram-self-service` at `d85f4d9f` (includes #1647,
#1687 and #1692).

## Overlap with open pull requests

| Pull request | Files it owns | Here |
| --- | --- | --- |
| #1689, #1691 | `ProjectDepositPanel.tsx`, `payment-api.ts`, `payment-evidence*.ts` | not touched |
| #1690 | `InvoiceDetailPage.tsx` | not touched |
| #1672 | `App.tsx`, `RequireControlPlane.tsx`, `control-plane-access.tsx` | not touched; the inbox split wraps the pages instead of the routes |
| #1619 | WhatsApp signup | not touched |
| #1429 | `specs/unified-crm-interface/` | not touched |

`PaymentsPage.tsx` changes markup in three places only (amount and state,
date format, button class). Handlers and the `payments-writes` fieldset from
#1692 are as they were.

## Rollback

Revert the pull request. There is no data, configuration or schema step.

## Next, after #1689 and #1690 land

1. Project deposit panel: the same amount, state, one action order.
2. Invoice page: the payments list in the same rows.
3. Payments copy: shorter section titles (`payment-copy.ts`).
