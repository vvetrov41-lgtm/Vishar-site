# Reels Lab packages: draft database contract

Not a migration. `candidate.sql` has no version, no release manifest names it,
and the Worker routes that need it ship off. It only adds: two private tables, a
private bucket and nine `service_role` functions. The Reel registry and the
24/72/168h readings are called, never changed.

## The cycle

1. Video Studio: `python3 -m reels_lab package <profile> <5 variant ids>` writes
   `manifest.json` and five videos.
2. CRM, `#/integrations/instagram/reels`: the package is imported for one artist.
   The Worker derives the package identity again and hashes every stored file.
3. One review: caption, cover frame, audio, time. Saved as a whole, approved once.
4. The existing five-minute maintenance call publishes at most three videos per
   tick, always as Trial Reels with manual graduation.
5. The confirmed media ID goes into `service_register_reel_post` together with the
   variant and render SHA-256, so the existing readings pick it up.
6. Moving a Reel to the main feed happens in the Instagram app by a separate
   decision. The CRM only records when.

## Rules the database holds

- A package belongs to one artist and one Instagram account; approval covers
  exactly the revision that was on the screen.
- Approval needs verified files, a time 10 minutes to 30 days ahead, at least
  three hours between Reels of the artist, and either a library track or silence.
- A video may start only within two hours after its time. Later it is `missed`.
- `begin` is stored once, before the single publish call. Without a clear answer
  the video becomes `unknown` and can only be read or linked, never sent again.
- There is no step that publishes an ordinary Reel.
- Files are removed after publication or cancellation. Untouched drafts are
  cancelled after 30 days.

## Without Meta publishing

The package stays a draft. The operator downloads the video, publishes it by
hand and links the numeric media ID. The Worker proves the owner and time with
the statistics consent that already exists, then the same readings apply. The operator attests that the media is this rendered file; Meta does not prove the file digest. The authenticated importer attests artist ownership (profile metadata is self-declared); the global digest registry prevents another artist claiming that digest, not cryptographic authorship.

Every upload uses one immutable attempt path, with upsert disabled at signed-URL creation. Verification binds the current attempt and Storage object version after measuring bytes; stale attempts cannot delete or verify another path. A maximum of three attempts is retained for terminal cleanup only after the last URL has expired. Approval and claim pin the exact database integration generation and separate publishing grant; re-consent/reconnect requires another review. Final begin rechecks the current grant and integration immediately after the provider status read. It is the irreversible authorization linearization point; an external request cannot be atomically revoked after that point.

## Not proven yet

Meta documents trial Reels and `audio_configuration` separately. That both work
in one request on `graph.facebook.com`, that trial Reels are listed under
`/media`, and that media IDs of Facebook Login equal those of Instagram Login
needs one real, separately approved Reel per artist.

## To switch on

1. Agree the next free migration number, mount `candidate.sql`, add its nine
   functions to `BACKEND_RPCS` and its exact-list test, and name it in the manifest.
2. `INSTAGRAM_REELS_LAB_ENABLED`: packages, review, manual linking, results.
3. A Facebook Login for Business app and a user-token configuration with
   `instagram_basic`, `instagram_content_publish`, `pages_show_list` and
   `pages_read_engagement`; redirect
   `https://instagram.vishartattoo.com/oauth/instagram/publishing/callback`.
   Put `FACEBOOK_LOGIN_APP_ID`, `FACEBOOK_LOGIN_APP_SECRET` and
   `FACEBOOK_LOGIN_CONFIG_ID` into the Instagram Worker.
4. `INSTAGRAM_REELS_PUBLISHING_ENABLED`, then the consent of each artist.

Sources: [Audio API](https://developers.facebook.com/documentation/instagram-platform/content-publishing/audio-api),
[Trial Reels](https://developers.facebook.com/documentation/instagram-platform/content-publishing#trial-reels-posts).

Check: `bash specs/reel-insights/run-candidate.sh reel-batches`
