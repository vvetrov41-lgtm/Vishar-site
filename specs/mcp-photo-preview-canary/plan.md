# MCP photo preview: owner canary (plan, HOLD)

Status: design only. No code, migration, flag, binding or grant changes. Code facts were read at `8f579c2f86fdaf38025d110c0c132d0759e601eb`; canonical has since moved to `540302c3a0d254943ab4f07d53747006c01c93ae`.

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

## Proposed gate, permits and evidence

Three private tables, no table grant to any API role:

```sql
-- One row. It is the only place that says whether a permit may be spent.
create table crm_private.mcp_image_preview_canary_gate (
  singleton   boolean primary key default true check (singleton),
  state       text not null default 'CLOSED' check (state in ('CLOSED', 'READY', 'CLAIMED', 'STOPPED')),
  active_slot smallint check (active_slot in (1, 2)),
  check ((state = 'READY') = (active_slot is not null))
);
-- Admission facts. Never updated or deleted.
create table crm_private.mcp_image_preview_canary_permit (
  slot              smallint primary key check (slot in (1, 2)),  -- two permits, ever
  actor_profile_id  uuid not null references public.profiles (id),
  oauth_client_id   text not null,
  source            text not null check (source in ('enquiry', 'project', 'message')),
  parent_id         uuid not null,
  image_id          uuid not null,
  object_id         uuid not null unique,
  object_updated_at timestamptz not null,
  byte_size         bigint not null check (byte_size > 1048576 and byte_size <= 4194304),
  admitted_at       timestamptz not null default clock_timestamp(),
  expires_at        timestamptz not null,
  check (expires_at > admitted_at and expires_at <= admitted_at + interval '30 minutes')
);
-- Append-only evidence: admitted, claimed, stopped.
create table crm_private.mcp_image_preview_canary_event (
  id     bigint generated always as identity primary key,
  kind   text not null check (kind in ('admitted', 'claimed', 'stopped')),
  slot   smallint references crm_private.mcp_image_preview_canary_permit (slot),
  at     timestamptz not null default clock_timestamp(),
  unique (slot, kind)
);
```

Triggers refuse update, delete and truncate on permits and events.

| Gate | Meaning | Only way out |
| --- | --- | --- |
| `CLOSED` | nothing admitted yet | admit slot 1 → `READY` |
| `READY` | one slot is active | consume → `CLAIMED`, or stop → `STOPPED` |
| `CLAIMED` | spent; every consume and admission by itself is refused | separately approved admission of slot 2 → `READY`, or stop |
| `STOPPED` | trial over | none; resuming needs a new decision and a reviewed change |

Three functions, each `volatile security definer` with a fixed `search_path`, each locking the gate row first, so they run one at a time:

- **consume** `public.gpt_consume_image_preview_permit(p_source, p_parent_id, p_image_id, p_object_id, p_object_updated_at, p_byte_size) returns boolean`, granted to `authenticated` only. It takes the actor from `auth.uid()` and the client from the JWT `client_id` claim. After the gate it locks the active permit. It returns `true` only if the gate is `READY`, the actor is still an active owner, actor, client, locator, object version and size all match, and `expires_at > clock_timestamp()`. The same transaction moves the gate to `CLAIMED` and writes the `claimed` event.
- **admit** (`service_role` only): refused when the gate is `READY` or `STOPPED`, or the slot was used. Slot 2 only after slot 1 was claimed. It never replaces or reissues a permit. An expired, unclaimed permit leaves the gate `READY` but unusable; the way out is stop, and the slot is not given back.
- **stop** (`service_role` only, idempotent): any state → `STOPPED`, with a `stopped` event. This is also how a permit is revoked.

The migration inserts only the `CLOSED` gate row. This repository and its Actions logs are public, so real IDs must not appear in a migration, workflow input or log. The admit step has to read them from a protected environment secret or run from the private release lane. Choosing which is part of the approval. Stop needs no IDs, and its route must be ready and tried before the first admission.

## Worker path

A second switch, `MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED`, absent by default. It does not touch `tools/list`, `server/discover`, the input schema or the global flag.

Only for `crm_view_original_image`, only when the switch is exactly `"true"` and the resolved object exceeds the 1 MiB cap:

1. Verify the JWT (existing `validateActorToken`).
2. Resolve with the actor's JWT (existing RPC and RLS).
3. Take the single-flight lease. Busy: `image_busy`, permit untouched.
4. Call the consume RPC once. An explicit `true` continues. An explicit `false` is today's `image_too_large`. Anything else (timeout, lost connection, error, unexpected body) is `UNKNOWN`, see below.
5. Download, check the header dimensions, make the preview, re-resolve, then release the lease after serialising.

A permitted call returns a text item saying it is a reduced preview, then the JPEG. The original Storage object is never written. Nothing logs bytes, IDs or tokens.

The lease limits one large decode per isolate. The database cannot see it, and it is not a global concurrency limit. The global bound is the permits: one active slot at a time and at most two claims ever. A claimed decode may still be running when the next slot is admitted, so admission waits for the readback in step 6.

## `UNKNOWN` consume

An unclear answer proves nothing. The transaction may have committed (the gate is `CLAIMED` and already closed, only the reply was lost) or may not have (the gate may still be `READY` and the permit unspent).

Worker: no download, no decode, no retry, the fixed refusal. It then refuses further canary consume calls in that isolate until the isolate is gone. That is local only and protects nothing elsewhere.

Operator:

1. Classify the trial `UNKNOWN`. Make no further intentional calls or admissions.
2. Run stop through the protected route.
3. Read back the gate, permit and event rows. A `claimed` event means it was spent. No `claimed` event with a committed `STOPPED` means it was not and no longer can be, because a late consume waits for the gate lock and then sees `STOPPED`.
4. Until the readback shows `STOPPED`, report **STOP unconfirmed**. With no network there is no guarantee to claim. The database still refuses the permit after `expires_at`.

Stop cannot cancel a consume that already committed or a decode already running. No second slot, no resume, no fallback and no reissue without a separate decision.

## Tests to write with the source (none exist yet)

One offline file, synthetic IDs:

- [ ] wrong actor, wrong client, non-owner: no consume, no download
- [ ] wrong parent, image, object version or size: refused
- [ ] expired permit, second use, `CLAIMED` or `STOPPED` gate: refused
- [ ] overlapping call: `image_busy` before consume
- [ ] unclear consume answer: no download, no second consume call, later calls in the isolate refused
- [ ] pgTAP: grants; two consumers, one `true`; stop before and after consume; no admission while `READY` or after stop; slot 2 only after a claim; no third slot; permits and events immutable
- [ ] switch absent: no consume call; `tools/list`, `server/discover` and refusals byte-identical

## Order of work

1. Approve the protected migration, the private admission route and the stop route.
2. Migration and pgTAP in one PR, with the function and ACL inventory. No migration number is reserved or applied; it is chosen against the canonical head of that day (#1769 is already merged) and ordered with #1669.
3. Worker source and the test above in a second PR. It needs a new reviewed rollout delta, because `photo-preview-dormant` pins the current files.
4. Release with the switch off. Then a separate delta turns on the canary switch only.
5. Owner creates a synthetic record with two synthetic images over 1 MiB (one JPEG, one PNG, at most 1600x1200) through the normal CRM screens. This is a production write and needs its own approval.
6. Admit slot 1. In ordinary ChatGPT view its image once, then repeat once. Read back: the answer to both calls, one `claimed` event, gate `CLAIMED`, and the Workers invocation record with CPU time.
7. Only if every row below passed and no call is still running, approve and admit slot 2 as a separate step. Repeat step 6 for it.
8. Run stop, read back `STOPPED`, turn the switch off.

## Pass and stop

| Check | Pass |
| --- | --- |
| Admitted image, first call | preview shown and described as a preview |
| Repeat, or any other oversized image | `image_too_large` |
| Gate and events after the call | `CLAIMED`, exactly one `claimed` event for the slot |
| Worker invocations | finished, no `exceededCpu` or `exceededMemory`; CPU time recorded |
| `tools/list` | unchanged, 224 tools |

Any failed or unreadable row runs stop and turns the switch off. CPU headroom and memory on a shared 128 MB isolate are not yet measured on Workers, and two images will not prove them for general use.
