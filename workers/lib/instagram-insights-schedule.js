// Plans and runs same-age Reel readings on the shared scheduler's existing
// maintenance call. It has no cron, key or credential of its own.
//
// Dependencies are passed in, so this module sees neither tokens nor Meta:
//   listPosts()  -> [{ artist_id, media_id, published_at, captured_hours }]
//   read(post)   -> the Reels Lab bundle, or throws with a stable `code`
//   save({ artist_id, media_id, age_hours, bundle })   idempotent per age

export const READING_AGES_HOURS = Object.freeze([24, 72, 168]);
// Same window as the Reels Lab ledger. Reading starts at the exact age, so
// variants are compared at nearly equal ages; the window is only for retries.
const WINDOW_HOURS = 2;
const MAX_READINGS_PER_TICK = 5;
const HOUR_MS = 60 * 60 * 1000;
const MEDIA_ID = /^[0-9]{5,40}$/;
// These concern the whole account, so its other posts are pointless this tick.
const ACCOUNT_FAILURES = new Set([
  'instagram_insights_permission_missing',
  'instagram_reconnect_required',
  'instagram_rate_limited',
]);

export function dueReelReadings(posts, now) {
  const due = [];
  for (const post of Array.isArray(posts) ? posts : []) {
    const published = Date.parse(post?.published_at);
    if (!MEDIA_ID.test(post?.media_id ?? '') || !Number.isFinite(published)) continue;
    const age = (now - published) / HOUR_MS;
    const hours = READING_AGES_HOURS.find((target) => age >= target && age <= target + WINDOW_HOURS);
    if (hours && !(post.captured_hours ?? []).includes(hours)) {
      due.push({ artist_id: post.artist_id, media_id: post.media_id, age_hours: hours });
    }
  }
  return due;
}

export async function runReelInsightsSchedule({ listPosts, read, save }, now = Date.now()) {
  const due = dueReelReadings(await listPosts(), now).slice(0, MAX_READINGS_PER_TICK);
  const summary = { due: due.length, saved: 0, empty: 0, failed: 0, codes: [] };
  const stopped = new Set();
  for (const reading of due) {
    if (stopped.has(reading.artist_id)) continue;
    try {
      const bundle = await read(reading);
      if (!bundle.insights.data.some((entry) => entry.values.length > 0)) {
        summary.empty += 1; // retried on a later tick inside the window
        continue;
      }
      await save({ ...reading, bundle });
      summary.saved += 1;
    } catch (error) {
      const code = /^[a-z][a-z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'instagram_insights_failed';
      summary.failed += 1;
      if (!summary.codes.includes(code)) summary.codes.push(code);
      if (ACCOUNT_FAILURES.has(code)) stopped.add(reading.artist_id);
    }
  }
  return summary;
}
