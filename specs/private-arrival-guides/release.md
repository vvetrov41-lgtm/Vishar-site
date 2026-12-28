# Release gate

Merging is not a release. Nothing here has been run against production. Each step needs the
owner's approval, in this order.

## 1. Database and Worker, still off

- [ ] The protected #1771 batch, `20261228120000` to `20261228180000`, and the Day30 migration
      `20261228210000` are applied first. `20261228220000` is not part of either and needs its own gate.
- [ ] Green CI and an independent review on the exact head.
- [ ] Protected migration path, fresh backup, dry run listing only the approved files.
- [ ] Worker and booking host deployed with `PRIVATE_ARRIVAL_GUIDE_ENABLED = "false"`.

After this step no message changes and the new address answers "This link is unavailable".

## 2. Private content (HOLD)

- [ ] The owner approves a private bucket with no public access, and the
      `PRIVATE_ARRIVAL_CONTENT` binding on the service runtime.
- [ ] One row per artist in `crm_private.private_arrival_settings` with `link_base_url`,
      `image_count` and `enabled = true`, but no cutover. Read back `guide_ref`.
- [ ] Upload `arrival/<guide_ref>/v<config_version>/page.html` (up to 256 KB, inline styles, no
      scripts, images as `asset:image-1`) and `image-1` to `image-N` (JPEG, PNG or WebP, up to
      5 MB each). Remove location metadata from photos first.
- [ ] Set `content_version = config_version` and turn the Worker flag on.

Real values stay out of the repository, pull requests, logs and chats.

## 3. Cutover

- [ ] `select * from crm_private.private_arrival_preflight('<artist>')`. It returns two counts
      and a time, no identifiers.
- [ ] **Owner decision when `bookings_without_snapshot` is above zero.** These bookings exist but
      nothing was issued for them. After the cutover their messages are held: no shared link, no
      personal one. Recommended: choose a moment when the count is zero.
- [ ] `legacy_cutoff_at` = `legacy_cutoff_not_before`, the end of the last eligible earlier visit
      plus the grace. A later date only keeps the shared page open longer.
- [ ] Clients who book over WhatsApp: accept that their new booking cards stop until new
      templates are approved, or wait for step 4.
- [ ] Set `cutover_at` at least five minutes ahead. It can be set once.
- [ ] First new booking per artist: one message, the personal link opens, and it stops opening
      after a test cancellation. The link cannot be opened before the cutover.

After `legacy_cutoff_at` the website page is removed or made neutral, in a separate change.

## 4. WhatsApp (HOLD)

See `whatsapp-proposal.md`. It needs approval by Meta, code and its own activation.

## Rollback

Set `enabled = false`: personal links close for good and new-cohort messages are held. Setting it
back to `true` allows new links only; clients who already had one need a new message, sent by a
person. The shared link does not come back for new bookings. Do this before turning the Worker flag off, or messages would go
out with links that do not open. Fixing forward is the only way back; the cutover is not removable.

A venue change raises `config_version`. Upload the new version and set `content_version`, or
messages stay held.
