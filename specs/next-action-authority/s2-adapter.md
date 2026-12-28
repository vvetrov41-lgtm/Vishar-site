# S2: read-only evidence adapter (unmounted)

`pg_temp.na_evidence(artist_id, p_now)` and `pg_temp.na_queue(artist_id, p_now)`
in `supabase/tests/425_next_action_rules_s1.sql`. Nothing is installed: no
migration, grant, runtime caller or UI. Fixtures are synthetic and rolled back.

```bash
CRM_TEST_FILES="$PWD/supabase/tests/425_next_action_rules_s1.sql" bash scripts/run-crm-db-tests.sh
```

## Access

`auth.uid()` must exist and `can_access_artist` must hold. Every read filters on
that artist. Without `can_view_artist_finance` no deposit or receipt fact is
read; with it, amounts are reduced to none / zero / some.

The function runs as its caller and reads `crm_private` tables, which
`authenticated` cannot. Mounting it needs a reviewed `security definer` design.

## Sources

| Fact | Read from | Left NULL or omitted |
|---|---|---|
| message identity | `communication_message_accounts`, only if artist, client, conversation and channel still agree | provider account: **not stored anywhere** |
| conversation | `communication_conversations` | `source_state`: no positive freshness evidence |
| question, closing, short ack | body, `is_closing_message`, `is_short_reply_acknowledgement` | `has_question` unknown without `?` or a closing; `bare_agreement` |
| no-reply mark | `client_reply_marks`, operator source only | classifier marks, reply evidence verdicts |
| reaction | `communication_reaction_targets` | provider account |
| acknowledgement | `attention_acknowledgements`, `conversation_reply` only | when a covered inbound message is unstamped or on another key |
| Gmail | `gmail_client_email_activity` | identity, content |
| session, follow-up, failed or draft email | their tables | `sent_version`, `outcome`, `next_needed` |
| deposit, receipt | `projects`, `payment_transactions` for a deposit request | deposit version; any refund or adjustment on the request voids the receipt |
| seen ids, turns, agreements, overrides, settlements, bank matches | not read | all absent |

A session, follow-up, email or project that cannot be placed on one unit of the
same client is returned in `unresolved[]`. A consultation with only a client is
one such case, including a reschedule request on it.

## What follows from the gaps

- No reaction, short "thanks" or seen record closes anything from stored data:
  provider account is unknown and freshness is unproven. Such messages stay in
  review until ingestion records both.
- The legacy acknowledgement cannot detect an account swapped under the same
  `integration_key`.
- No agreement is ever proven, so nothing becomes ready from a deposit.

## Not exercised by the fixture

Reactions, operator marks, Gmail, receipts and emails have source code only.
