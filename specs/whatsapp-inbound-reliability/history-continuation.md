# History behind a long message (#1609)

`gpt_list_communication_messages` (0126) ends a page at 50,000 serialised body
bytes and takes no cursor. After one long WhatsApp message, the ChatGPT plugin
cannot read anything older. The data is intact; only this reader cuts it off.

## Files

- `history-continuation-candidate.sql`: new `gpt_list_communication_messages_page`
  with `p_before_message_id` and `has_more`. Same artist pin, whole bodies.
- `history-continuation-test.sql`: 14 pgTAP assertions, synthetic messages.
- `history-continuation-worker.patch`: gateway route, three action schemas,
  parity records, gateway test.

## Verified locally

All 469 migrations on PG16, then the fixture: 14/14. With the patch applied:
gateway, OpenAPI split, domain operation, MCP contract, MCP plugin tool,
production config and action validation tests pass. `test-gpt-operator-parity`
fails on purpose: no migration defines the new function yet.

Not run: hosted CI, PostgREST, a live plugin, the admin UI.

## Blocker

Promotion adds a migration and a `supabase/function-manifest.tsv` line. #1668 and
#1691 hold that manifest. After they land:

1. Copy the candidate to `supabase/migrations/<version newer than the tip>_…sql`.
2. Add the manifest line and the ACL inventory entry.
3. `git apply specs/whatsapp-inbound-reliability/history-continuation-worker.patch`.
4. Move the fixture into `supabase/tests/` and delete its `\ir` line.

The database must be released before the Worker: the patched route calls the new
function. #1609 stays open for receipts, health and recovery.
