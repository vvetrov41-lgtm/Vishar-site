// Runs same-age Reel readings on the shared scheduler's existing maintenance
// call. It has no cron, key or credential of its own.
//
// The database decides what is due and leases it (specs/reel-insights), so this
// module only walks one batch. Dependencies are passed in and it never sees a
// token:
//   claim()                -> leased slots: claim_token, artist, account, media, age
//   read(slot)             -> the Reels Lab bundle, or throws with a stable `code`
//   record(slot, bundle)   -> stores it; the database refuses anything late

// Two provider reads each; the batch stays well inside one tick and one lease.
export const READINGS_PER_TICK = 5;
// These concern the whole account, so its other posts are pointless this tick.
const ACCOUNT_FAILURES = new Set([
  'instagram_insights_permission_missing',
  'instagram_reconnect_required',
  'instagram_rate_limited',
]);

export async function runReelInsightsSchedule({ claim, read, record }) {
  const claimed = await claim();
  const slots = Array.isArray(claimed) ? claimed.slice(0, READINGS_PER_TICK) : [];
  const summary = { claimed: slots.length, recorded: 0, empty: 0, failed: 0, codes: [] };
  const stopped = new Set();
  for (const slot of slots) {
    if (stopped.has(slot.artist_id)) continue;
    try {
      const bundle = await read(slot);
      if (!bundle.insights.data.some((entry) => entry.values.length > 0)) {
        summary.empty += 1; // the lease expires and a later tick retries
        continue;
      }
      await record(slot, bundle);
      summary.recorded += 1;
    } catch (error) {
      const code = /^[a-z][a-z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'instagram_insights_failed';
      summary.failed += 1;
      if (!summary.codes.includes(code)) summary.codes.push(code);
      if (ACCOUNT_FAILURES.has(code)) stopped.add(slot.artist_id);
    }
  }
  return summary;
}
