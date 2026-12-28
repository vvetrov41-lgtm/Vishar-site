# MCP photo preview: owner canary (plan, HOLD)

Status: design only. No code, migration, flag, binding or grant changes. Written against `8f579c2f86fdaf38025d110c0c132d0759e601eb`.

## Why the global flag stays `"false"`

`MCP_PRIVATE_IMAGE_PREVIEW_ENABLED` is read per Worker, not per actor. `tools/list` is answered without authentication (`workers/lib/mcp-plugin-server.js`, `handlePluginMcpRequest`) and takes its image tool definition from that flag. Turning it on changes the schema and behaviour for everyone.

## Why no existing mechanism can hold the permit

| Candidate | Why not |
| --- | --- |
| `crm_private.gpt_action_receipts` (`gpt_receipt_begin`) | Replay ledger for GPT writes, revoked from `authenticated`. Any new `request_id` is a new receipt: no admission, no expiry, no limit. |
| `crm_private.meta_booking_diagnostic_runs` | One-use and expiring, but bound to a booking source and dataset, and claimable by the service backend only. |
| Reply-evidence and Clef admission tables | Singleton switches or caps for their own writers. |
| Booking card, client action and recovery tokens | Each authorises its own action. |
| `gpt_resolve_private_image` | `stable`, so it cannot consume anything. |
| `MCP_RATE_LIMIT`, the in-isolate image lease | Neither is durable or shared by all isolates. |

The MCP Worker also has no service role, KV or Durable Object. A durable consume therefore needs a new narrow RPC called with the actor's own JWT, which needs a protected migration. Implementation waits for that approval.

## Proposed permit

```sql
create table crm_private.mcp_image_preview_canary_permit (
  slot              smallint primary key check (slot in (1, 2)),  -- two permits, ever
  actor_profile_id  uuid not null references public.profiles (id),
  oauth_client_id   text not null,
  source            text not null check (source in ('enquiry', 'project', 'message')),
  parent_id         uuid not null,
  image_id          uuid not null,
  object_id         uuid not null,
  object_updated_at timestamptz not null,
  byte_size         bigint not null check (byte_size > 1048576 and byte_size <= 4194304),
  admitted_at       timestamptz not null default clock_timestamp(),
  expires_at        timestamptz not null,
  consumed_at       timestamptz,
  unique (object_id),
  check (expires_at > admitted_at and expires_at <= admitted_at + interval '30 minutes')
);
```

- No table grant to any API role. A trigger allows one change only: `consumed_at` from null to a time. Delete and truncate are refused.
- `public.gpt_consume_image_preview_permit(p_source, p_parent_id, p_image_id, p_object_id, p_object_updated_at, p_byte_size) returns boolean`: `volatile security definer`, fixed `search_path`, revoked from `public`, `anon`, `service_role`; granted to `authenticated`.
- The actor comes from `auth.uid()` and the client from the JWT `client_id` claim, never from an argument. The profile must still be an active owner.
- One `update ... set consumed_at = clock_timestamp() where` every column matches, `consumed_at is null` and `expires_at > clock_timestamp()`. `true` only when one row changed.
- Admission is a separate `service_role`-only function. The migration inserts no row.

This repository and its Actions logs are public, so real IDs must not appear in a migration, workflow input or log. The admission step has to read them from a protected environment secret or run from the private release lane. Choosing which is part of the approval.

## Worker path

A second switch, `MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED`, absent by default. It does not touch `tools/list`, `server/discover`, the input schema or the global flag.

Only for `crm_view_original_image`, only when the switch is exactly `"true"` and the resolved object exceeds the 1 MiB cap:

1. Verify the JWT (existing `validateActorToken`).
2. Resolve with the actor's JWT (existing RPC and RLS).
3. Take the single-flight lease. Busy: `image_busy`, permit untouched.
4. Call the consume RPC once. `false`: today's `image_too_large`. Timeout or any unclear answer: the same refusal, no retry, and the permit counts as spent.
5. Download, check the header dimensions, make the preview, re-resolve, then release the lease after serialising.

A permitted call returns a text item saying it is a reduced preview, then the JPEG. The original Storage object is never written. Nothing logs bytes, IDs or tokens.

Bound: the lease limits one large decode per isolate. It is not a global concurrency limit. The global bound is the two permits: at most two decodes in total, possibly at the same moment in two isolates.

## Tests to write with the source (none exist yet)

One offline file, synthetic IDs:

- [ ] wrong actor, wrong client, non-owner: no consume, no download
- [ ] wrong parent, image, object version or size: refused
- [ ] expired permit and second use: refused
- [ ] overlapping call: `image_busy` before consume
- [ ] unclear consume answer: refused, not retried
- [ ] switch absent: no consume call; `tools/list`, `server/discover` and refusals byte-identical
- [ ] pgTAP: grants, third slot refused, consumed row immutable

## Order of work

1. Approve the protected migration and the private admission route.
2. Migration and pgTAP in one PR; update the function and ACL inventory there.
3. Worker source and the test above in a second PR. It needs a new reviewed rollout delta, because `photo-preview-dormant` pins the current files.
4. Release with the switch off. Then a separate delta turns on the canary switch only.
5. Owner creates a synthetic record with two synthetic images over 1 MiB (one JPEG, one PNG, at most 1600x1200) through the normal CRM screens. This is a production write and needs its own approval.
6. Admit two permits, 30 minutes each. In ordinary ChatGPT, view each image once, then repeat one.
7. Turn the switch off.

## Pass and stop

| Check | Pass |
| --- | --- |
| Each admitted image, first call | preview shown and described as a preview |
| Repeat, or any other oversized image | `image_too_large` |
| Worker invocations | no `exceededCpu` or `exceededMemory`; CPU time recorded |
| `tools/list` | unchanged, 224 tools |

Any failed row stops the canary and turns the switch off. CPU headroom and memory on a shared 128 MB isolate are not yet measured on Workers, and two images will not prove them for general use.
