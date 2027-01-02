# Instagram connector production runbook

Status: implementation complete and validated at the pull request head. Nothing
in this document has been executed against Meta or Cloudflare production.

This runbook covers the artist-scoped Instagram Professional messaging
integration described in ADR 0007. It assumes the reader has the owner role in
the CRM, admin rights on the Meta app, and access to the `crm-production`
GitHub environment.

Read `docs/crm/adr/0007-communications-domain-and-provider-adapters.md` first.
It explains why Instagram runs in its own Worker and why the artist is resolved
from the database rather than from the webhook body.

---

## 1. What exists after this change

| Surface | State in the repository |
| --- | --- |
| `workers/instagram-production.js` | Complete: webhook, OAuth, status, disconnect; drain and enrichment ride `/internal/instagram/maintain` |
| `wrangler.instagram.production.toml` | Inert: no cron, no KV binding, every capability `"false"` |
| Migrations `0068`–`0072` | Communications core, WhatsApp migration, Instagram binding, inbox |
| CRM `Communications` and `Instagram` screens | Complete |
| Cloudflare Worker `vishar-instagram-production` | **Does not exist yet — created by the release's own first deploy, never pre-provisioned** |
| Custom Domain `instagram.vishartattoo.com` | **Does not exist yet — created by the release's own first deploy, never pre-provisioned** |
| KV namespaces | **Pre-provisioned in section 3, never by the release** |
| Meta app Instagram product | **Not configured yet** |

Nothing is live. The connector cannot reach Meta and Meta cannot reach the
connector until the steps below are performed.

---

## 2. Manual Meta actions

These require a human. Claude cannot perform them: they need a Meta login, and
Meta exposes no API for app product configuration or App Review.

### 2.1 Add the Instagram product to the Meta app

1. Open **https://developers.facebook.com/apps/**
2. Select the app already used for WhatsApp Business Platform.
3. In the left sidebar choose **Add product**.
4. On the **Instagram** card choose **Set up**.
5. Choose **Instagram API setup with Instagram login**.

What happens next: the app gains an **Instagram app ID** and **Instagram app
secret**, shown on the same page. These are *not* the Facebook app id and
secret; the Instagram Login flow requires the Instagram ones.

### 2.2 Record the Instagram app credentials

From **Instagram → API setup with Instagram login → 3. Set up Instagram business login → Business login settings**,
copy these two values. Keep the secret out of chat, tickets and commit
messages.

The Instagram app ID is a numeric identifier. A 32-character hexadecimal
value is the app secret, not the app ID, and must never be stored in the GitHub
environment variable below. If a secret is ever placed there, rotate it in
Meta immediately because ordinary Worker variables and deployment logs are not
secret storage.

Instagram app ID → protected GitHub environment secret name:

```
CRM_PRODUCTION_INSTAGRAM_APP_ID
```

Instagram app secret → protected GitHub environment secret name:

```
CRM_PRODUCTION_INSTAGRAM_APP_SECRET
```

The protected rollout reconciles it into this Cloudflare Worker secret without
printing the value:

```
INSTAGRAM_APP_SECRET
```

### 2.3 Set the OAuth redirect URI

In **Business login settings**, in the **OAuth redirect URIs** field, add
exactly:

```
https://instagram.vishartattoo.com/oauth/instagram/callback
```

Then choose **Save**.

What happens next: Meta will only redirect to this exact URI. Any mismatch,
including a trailing slash, fails the connection.

### 2.4 Configure the webhook

In **Instagram → API setup with Instagram login → 2. Configure webhooks**,
choose **Edit** and enter:

Callback URL:

```
https://instagram.vishartattoo.com/webhook
```

Verify token — generate a random value and use the same string in both places.
Generate it with:

```
openssl rand -base64 32
```

Store that value as the Cloudflare Worker secret named:

```
INSTAGRAM_WEBHOOK_VERIFY_TOKEN
```

Then choose **Verify and save**.

What happens next: Meta issues a `GET` to the callback URL with
`hub.mode=subscribe`. The Worker compares the supplied token in constant time
and echoes `hub.challenge` only on an exact match.

**This step must be performed after rollout step 3** (the Worker must already
be deployed, with the verify token secret stored on it beforehand by section 3),
otherwise the verification request has nothing to answer it.

### 2.5 Subscribe to the messaging fields

In the same **Webhooks** panel, subscribe to exactly these three fields:

```
messages
```

```
message_reactions
```

```
messaging_seen
```

Do not subscribe to fields the connector does not interpret. Unknown events are
ignored safely, but every extra subscription is extra untrusted traffic on a
public endpoint.

### 2.5a Per-account webhook enablement (automatic)

Subscribing the app to fields in 2.5 is necessary but not sufficient. Meta
sends webhooks for an Instagram Login account only after that account's token
has called `POST /me/subscribed_apps?subscribed_fields=messages,message_reactions,messaging_seen`.
Production ran without this until 2026-09-23: both artist accounts were
connected, and no Instagram message ever reached the CRM.

The connector now does it itself:

- the OAuth callback enables delivery for the account it just bound and reads
  back what Meta recorded;
- the shared `*/5` scheduler calls `POST instagram.internal/internal/instagram/maintain`
  over the `INSTAGRAM_SERVICE` binding. For each enabled route the Worker
  re-enables delivery when it was never confirmed, 30 minutes after a failure,
  or every 12 hours, renewing the long-lived token first when it has less than
  7 days left. Idle connections therefore no longer lapse after 60 days.

The result is stored in `artist_integrations.configuration`
(`webhook_subscribed_fields`, `webhook_subscription_checked_at`,
`webhook_subscription_error`). Error codes:
`instagram_subscription_permission_denied` (App Review, Advanced Access or app
mode), `instagram_credentials_rejected` (token revoked or expired; reconnect),
`instagram_subscription_incomplete` (Meta accepted but reports fewer fields).

Delivery evidence: every webhook POST adds hourly outcome counts to
`crm_private.instagram_webhook_delivery_counters` (`accepted`, `inbound`,
`echo`, `read`, `ignored`, `skipped`, `unrouted`, `failed`, and a rate-limited
`signature_invalid`). No payload, account id or content is stored. The owner
reads it with `select * from get_instagram_webhook_health(72)`. Zero `accepted`
rows with a confirmed subscription means Meta is not sending (app mode or
access level); `signature_invalid` means the Worker's `INSTAGRAM_APP_SECRET`
does not match what Meta signs with.

### Recipient alias

Meta's reference shows the inbound `recipient.id` (and an echo's `sender.id`)
equal to the entry's professional account id. For Instagram Login accounts
linked to a Facebook Page it can instead be a different, persistent id for the
same business account. The first production DMs (2026-09-23) arrived signed and
routed but were all dropped for that reason. The signed `entry.id` remains
authoritative: an alias that resolves to no CRM account is accepted and counted
as `recipient_alias`; an id that is another artist's account is refused as
`skipped_cross_account`. Other skips are counted by reason (`skipped_ids`,
`skipped_timestamp`, `skipped_read`, `skipped_message`).

### History

The connector is webhook-only. Only messages sent after delivery is enabled
for an account reach the CRM; earlier Instagram conversations are not
backfilled. Importing history would need Meta's Conversations API and is a
separate feature.

### 2.6 App Review and Business Verification

`instagram_business_manage_messages` needs **Advanced Access** for any
Instagram professional account that does not have a role on the Meta app, and
Advanced Access requires **Business Verification**.

Until Advanced Access is granted, only accounts that hold a role on the Meta
app can connect. That is enough to test the whole flow end to end with the
artists' own accounts if each account is added under
**App roles → Roles → Add people → Instagram Tester**, and the invitation is
accepted at
**https://www.instagram.com/accounts/manage_access/** → **Tester invites**.

Submit for review from **App Review → Permissions and features**, requesting:

```
instagram_business_basic
```

```
instagram_business_manage_messages
```

### Reel insights (prepared, off)

`GET /v1/insights/reel?artist_id=<uuid>&media_id=<id>` returns lifetime views,
reach, shares, saves and skip rate of one Reel owned by the connected account.
It uses the operator authorization of `/v1/connections/status` (a CRM session
whose profile may manage that artist's integrations) and never returns or
refreshes a token. `INSTAGRAM_INSIGHTS_ENABLED` turns on the route; while
it is `"false"` the route answers 404.

Messaging does not depend on the insights permission. An ordinary connection
always requests the same two scopes. The insights scope is requested only when
the flag is on and `POST /v1/connections/start` carries `"insights": true`.
The CRM shows **Allow Reels insights** only on the artist's existing current
connection when the authorized status reports this option. Explicit opt-in
while OFF or the existing account is unavailable returns 409, never silently
requests messaging only.

The callback requires exactly the three documented scopes, the same current
artist/account and unchanged messaging connection generation, with the original
operator's current integration rights checked again. It stores the insights
credential separately in the existing encrypted vault; it does not replace
messaging, update the integration or subscribe webhooks. A cancellation or
refusal leaves the CRM messaging credential untouched. Provider-side token
behaviour is not presumed; verify normal messaging after real consent.
Only the separate matching, unexpired insights token can read Reels. An ordinary
reconnect establishes a new generation, so old insights consent no longer
authorizes a read; ordinary token refresh preserves the generation. Disconnect
or token revocation disables access first. Insights credentials expire without a
new background refresh; the operator can renew the separate permission. The
status reports stored grant evidence, not a live Meta permission probe.

| Status | `error` | Meaning |
| --- | --- | --- |
| 401 / 403 | `session_required` / `not_permitted` | CRM session missing, expired or without this right |
| 404 | `not_found` / `instagram_reel_not_found` | flag off / not a video of this account |
| 422 | `instagram_reel_unverified` | an own video without the Reels-only metric; not proven to be a Reel |
| 409 | `instagram_insights_permission_missing` | the artist has not granted insights |
| 409 | `instagram_reconnect_required` | no usable token for the bound account |
| 429 | `rate_limited` / `instagram_rate_limited` | this Worker's limit / Meta's limit |

To activate, in this order and each with separate owner approval:

1. Make `instagram_business_manage_insights` available to the Meta app.
2. Pass `ENABLE_INSTAGRAM_INSIGHTS` in the deploy workflow and release.
3. Release the opt-in UI and Worker together; keep scheduling OFF. CRM →
   Instagram → the intended artist → Allow Reels insights. The owner signs into
   the same professional account on Meta and consents; do not disconnect first.
   Check grant status and one authorized known Reel, then normal messaging.
   Repeat for a second artist only with their separate consent. Existing
   messaging tokens do not gain the scope.

#### Scheduled readings (source only, off)

The shared scheduler already calls `/internal/instagram/maintain` over
`INSTAGRAM_SERVICE`. After all messaging work, that call also runs
`runInsightsSchedule`, which claims and reads at most 5 slots per tick. A slot is
one Reel at 24, 72 or 168 hours, open from the exact age for 2 hours. No new
cron, binding, key or route is involved.

It needs `INSTAGRAM_INSIGHTS_ENABLED` and `INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED`,
and the mounted Reel insights migration/connector RPCs. Keep the schedule flag
OFF until the actual protected schema, exact connector release and intended
artist consent are independently confirmed.

#### Receipts and stored readings (source only, off)

`/v1/insights/reels` lets Reels Lab hand over what a person already published
and fetch the readings back. Same operator authorization as above, both flags
required, no request to Meta and no use of the token vault. Its RPCs are mounted in the source; with flags OFF the route answers 404.
Do not turn flags on until the exact protected schema and connector are released.

| Request | Result |
| --- | --- |
| `POST` JSON `artist_id`, `media_id`, `published_at`, `placement`, `variant_id`, `render_sha256`, optional `graduated_at` | `{"added": true}`, or `false` for the same receipt again |
| `GET ?artist_id=` | `{"readings": [...]}`: three slots per Reel of the current account, newest 300 Reels |
| `DELETE ?artist_id=&media_id=` | `{"deleted": true}`; removes the receipt and its readings here, not the post |

An unknown field is refused, so a caption, client detail or token is not
accepted. To send `graduated_at` later, repeat the original receipt with it.
Errors: 400 `invalid_reel_receipt`, 409 `reel_receipt_conflict` (delete, then
send the corrected one), 409 `instagram_reconnect_required` (disconnected; only
`DELETE` still works), 503
`reel_insights_unavailable`.

#### Manually published owned Reel observations (dormant)

An outside-CRM publication is not a Reels Lab variant. The manual observation
route `/v1/insights/reels/manual` requires the same signed operator, exact
artist, current separate insights grant, and both existing flags. It accepts a
single known media ID, never a claimed publication time, placement, variant or
render hash. The protected CRM Instagram card offers explicit registration
only after a successful one-Reel check and when the schedule flag/consent are
available. A separate explicit read button displays only the current artist’s
manual observations from the signed GET projection, with actual capture status
and metrics only on captured rows. Unknown placement remains explicit; this
is not the experiment list. No auto-enumeration, auto-registration or provider publishing.

For registration the Worker uses the current bound insights token to prove
the exact owned Reel (same-token alias check if applicable), then rechecks the
operator/profile, account and current consent before the service-only write.
The server-derived publication timestamp, not the browser, is stored. Initial
read metrics are not stored as a same-age measurement. Manual registration is
prospective before the first 24-hour window, exact identical receipts
idempotent and conflicting variant receipts refused. An unknown write result
is not automatically retried. Existing queue/leases, later 24/72/168-hour
capture windows, account checks and 90-day retention apply unchanged.

Manual rows have explicit `source_kind=manual_owned`, `placement=unknown`,
null variant/render hashes and no trial graduation. Existing experiment
registration/listing/deletion and local experiment collector remain separate.
GET/DELETE on the same manual path return the current artist's manual
observations/delete a manual receipt only, with no Meta read or publication
change. Manual deletion works after disconnect under the existing operator
rights. No new cron, key, permission or bulk backlog. The SQL/ACL changes are
mounted as dormant migration `20270102030000_reel_manual_observations.sql`
with the original source and fixture retained in `specs/reel-manual-observation/`.
Apply only after the exact protected 506 → 507 release gate; collector and
registration remain disabled until a separate authorized scheduler activation.
Do not enable the existing collector for this scope without the owner's
separate exact protected approval and actual before/after registry readback.

### 2.7 Each artist connects their own account

Once rollout step 5 has enabled onboarding, each artist signs in themselves. Nobody
connects on behalf of another artist, and there is no shared connection.

1. Open **https://crm.vishartattoo.com/#/integrations/instagram**
2. Choose **Connect Instagram** on the artist's own row.
3. Sign in with **that artist's** Instagram professional account.
4. Allow the requested permissions.

What happens next: the connector verifies the returned account server-side,
stores the long-lived token encrypted in KV, and writes only the non-secret
account identity to the database. The CRM row shows **Connected**.

Claude does not do this and cannot: it requires the artist's Instagram
password and, where enabled, their second factor.

---

## 3. Cloudflare provisioning

The two KV namespaces and four Worker secret names are provisioned once
**before** the first deploy. A release can never create namespaces or add an
unreviewed secret name.

`deploy-private-production-instagram.yml` contains no `kv namespace create` and
generates the active Wrangler configuration from the KV namespace ids and
protected app ID supplied by `crm-production`. It verifies the secret-name set
is exactly the four names below, then reconciles only the rotated app secret
and canonical Supabase backend key. If either KV namespace or any secret name
is missing, the release fails rather than provisioning it.

The Worker `vishar-instagram-production` and its Custom Domain
`instagram.vishartattoo.com` are the opposite: **do not** create them ahead of
time. The connector's own first deploy (rollout step 3) creates both, and must
be the thing that creates the Custom Domain — see the warning below.

Provisioning order:

1. create the two KV namespaces;
2. store the four Worker secrets on the Worker name `vishar-instagram-production`
   (the release's secret-name check runs before the deploy step, so the
   secrets may be stored before the Worker exists; Cloudflare accepts a secret
   write for a script name that has not been uploaded yet).

Create the two KV namespaces:

```
wrangler kv namespace create INSTAGRAM_OAUTH_STATE
```

```
wrangler kv namespace create INSTAGRAM_OAUTH_TOKENS
```

Record the two returned ids as GitHub environment variables in
`crm-production`:

```
CRM_PRODUCTION_INSTAGRAM_OAUTH_STATE_ID
```

```
CRM_PRODUCTION_INSTAGRAM_OAUTH_TOKENS_ID
```

The Instagram app id belongs in the same environment as a protected secret.
It is public when correct, but keeping it masked prevents a mistakenly pasted
app secret from leaking into deployment logs:

```
CRM_PRODUCTION_INSTAGRAM_APP_ID
```

They must be different namespaces. The release generator refuses to proceed if
they are the same, because short-lived CSRF state and long-lived encrypted
tokens must not share a keyspace.

Generate the token encryption key (32 random bytes, base64url) and store it as
the Worker secret `INSTAGRAM_TOKEN_ENCRYPTION_KEY`:

```
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
```

**Do not pre-create the Custom Domain**, by dashboard or by API, and do not
pre-create the Worker script either. `wrangler deploy --strict` compares the
Worker's *remote* route state against what `wrangler.instagram.production.toml`
declares. When the Worker and its Custom Domain do not exist yet, that
comparison is a pure addition and `--strict` deploys cleanly — this is how
`whatsapp.vishartattoo.com` and `gmail.vishartattoo.com` actually got their
Custom Domains: their earliest Cloudflare-recorded Worker version for each is
`source: wrangler`, not a dashboard or API upload that predates it.

A Custom Domain created outside of `wrangler deploy` — by the dashboard, or by
a direct Cloudflare API call — is not adoptable by a later `--strict` deploy.
Cloudflare's Custom Domains API returns management fields
(`zone_name`, `enabled`, `previews_enabled`) that the local `routes` entry
never declares, so `wrangler deploy --strict` reports them as a conflict and
aborts *before uploading*, leaving the Worker and the Custom Domain exactly as
they were. This was discovered during the first live rollout of this runbook.
If it happens: delete the Custom Domain (`workers/domains` API, not the
Worker) and re-run the same `deploy=true` release input unchanged; the
recreated `--strict` deploy has nothing pre-existing to conflict with and
succeeds, uploading the Worker and creating the Custom Domain together in one
step.

Required Worker secrets, exactly four, no more:

```
INSTAGRAM_APP_SECRET
INSTAGRAM_TOKEN_ENCRYPTION_KEY
INSTAGRAM_WEBHOOK_VERIFY_TOKEN
SUPABASE_SECRET_KEY
```

The release workflow verifies this set exactly and fails on any extra or
missing name. It reconciles only `INSTAGRAM_APP_SECRET` and
`SUPABASE_SECRET_KEY` from protected GitHub environment secrets without
printing either value. It cannot mutate the token-encryption key or webhook
verify token.

---

## 4. Rollout order

The order matters. Each step is safe to stop at.

1. **Database.** Deploy migrations `0068`–`0072` through
   `deploy-private-production-database.yml`. Production WhatsApp keeps working
   throughout: the RPCs the deployed Workers call keep their exact signatures,
   and the WhatsApp relations remain readable under their existing names.

2. **CRM.** Deploy the private CRM Pages project. The Communications inbox
   immediately shows existing WhatsApp conversations. The Instagram screen
   reports "not configured", because the `crm-production` variable
   `CRM_PRODUCTION_INSTAGRAM_CONNECTOR_ORIGIN` is still empty. Leave it empty
   here: the connector is not serving yet, and an empty value is what stops the
   CRM sending an operator's Supabase session to a host that cannot answer. It
   is set at step 5, and the build accepts no value other than
   `https://instagram.vishartattoo.com`.

3. **Connector, inert.** Section 3 must already be complete for the two KV
   namespaces and all four secrets — but **not** for the Worker or its Custom
   Domain, which do not exist yet. Run `deploy-private-production-instagram.yml`
   with `enable_oauth=false`, `enable_drain=false`, `enable_enrichment=false`.
   This first deploy creates the Worker and attaches the Custom Domain to it in
   the same `wrangler deploy --strict` call, binding both to the pre-provisioned
   KV namespaces, with every capability off. If a Custom Domain already exists
   here — because someone attached it by hand ahead of time — delete it first;
   see the warning in section 3. The webhook verification challenge answers
   from here on, so Meta step 2.4 can now be completed.

4. **Meta webhook.** Perform steps 2.4 and 2.5.

5. **Onboarding.** Re-run the workflow with `enable_oauth=true`. Set
   `CRM_PRODUCTION_INSTAGRAM_CONNECTOR_ORIGIN` to
   `https://instagram.vishartattoo.com` and redeploy the CRM so the Instagram
   screen can reach the connector. Perform step 2.7 for each artist. Inbound
   Instagram messages now appear in the CRM inbox; replies queue but are not
   delivered yet.

6. **Outbound.** Re-run the workflow with `enable_oauth=true` and
   `enable_drain=true`. This sets `INSTAGRAM_DRAIN_ENABLED=true`; no cron is
   added. The Worker has no schedule of its own (the account's five cron
   triggers are in use; rc938 failed with Cloudflare error 10072 while the
   generator still appended one). The drain runs inside the shared `*/5`
   scheduler's `POST /internal/instagram/maintain` call. Queued replies are
   delivered from that artist's own account.

7. **Enrichment.** Every exact-head `instagram-code-only` release sets
   `INSTAGRAM_ENRICHMENT_ENABLED=true`; a manual run uses
   `enable_enrichment=true`. Participant handles are then resolved and the
   inbox shows names rather than "Unknown sender".

Verify each step with the Cloudflare MCP live-state read described in
`.agents/skills/vishar-code-navigation/SKILL.md` section 4A: confirm the
intended Worker, version, route, bindings and cron changed, and that no
unrelated Cloudflare resource did.

---

## 5. Rollback

| Symptom | Action |
| --- | --- |
| Outbound sending misbehaving | Re-run the workflow with `enable_drain=false`. Queued messages stay queued; nothing is lost. |
| Onboarding misbehaving | Re-run with `enable_oauth=false`. Existing connections keep receiving. |
| One artist's account compromised or wrong | **Disconnect** on that artist's row in the CRM. This disables the route in the database first, then destroys the token in KV. The other artist is untouched. |
| Connector must stop entirely | Re-run with all three flags `false`. The webhook still answers 200 to Meta so notifications are not retried indefinitely, but nothing is ingested because no route resolves. |
| Database rollback needed | The communications migrations are forward-only. There is no down migration. Recovery is a restore of the production database, which is why step 1 is deployed on its own and verified before step 3. |

Disconnecting an artist does not delete their conversation history. That is
deliberate: the CRM record of what was said to a client outlives the provider
connection.

---

## 6. What the connector will not do

* It will not send outside Meta's 24 hour messaging window. The window error is
  reported to the operator as `instagram_outside_messaging_window`; the human
  agent tag is not used.
* It will not create an enquiry from an inbound message.
* It will not link a client on name or handle similarity.
* It will not store a provider media URL, because those expire.
* It will not accept an artist id, provider account or recipient from a browser.
* It will not resolve an unknown Instagram account to a default artist.

---

## 7. Operating limits

Meta documents the Instagram Conversations API at two calls per second per
Instagram professional account. The connector's scheduled drain claims at most
ten jobs per tick with a five-minute cron, so steady-state outbound stays well
inside that. A backlog drains over successive ticks rather than bursting.

The webhook processes at most one hundred events per delivery and resolves each
account's route once per request.

---

## 8. Verification checklist

Before declaring the rollout complete:

- [ ] `GET https://instagram.vishartattoo.com/webhook?hub.mode=subscribe&...` with a wrong token returns `403`
- [ ] An unsigned `POST` to `/webhook` returns `401`
- [ ] Each artist's row shows **Connected** with a token expiry roughly 60 days out
- [ ] A test DM to Vladimir's account appears only in Vladimir's inbox
- [ ] A test DM to Kristina's account appears only in Kristina's inbox
- [ ] A reply from the CRM arrives in Instagram from the correct account
- [ ] `activity_log` shows `instagram.queued` with no participant id and no message body
- [ ] Cloudflare MCP shows exactly one new Worker, one cron and two KV bindings
- [ ] The WhatsApp Worker version and cron are unchanged
