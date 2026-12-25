// Offline candidate for a reassigned account. The registry tuple is trusted;
// the normalized snapshot is not an authority for historical scope.
const account = /^act_[1-9][0-9]{1,24}$/;
const iso = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{3}|\d{6})Z$/;
function micros(value) {
  if (typeof value !== 'string') return null;
  const match = iso.exec(value);
  if (!match) return null;
  const millis = match[1] + '.' + match[2].slice(0,3) + 'Z';
  const parsed = Date.parse(millis);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || new Date(parsed).toISOString() !== millis) return null;
  return BigInt(parsed) * 1000n + BigInt(match[2].slice(3) || '0');
}
const deny = code => ({ ok: false, code });

export function checkReboundCreativeWindow(snapshot, registry) {
  if (registry?.history_mode !== 'since-rebind' || typeof registry.account_id !== 'string'
      || !account.test(registry.account_id) || snapshot?.account_id !== registry.account_id
      || typeof registry.timezone !== 'string' || !registry.timezone
      || snapshot.timezone !== registry.timezone) return deny('unverified-binding');
  const epoch = micros(registry.verified_at), observed = micros(snapshot.observed_at);
  if (epoch === null || observed === null || observed < epoch)
    return deny('unverified-binding');
  // Provider windows use integer UTC seconds. Always round the lower edge
  // upwards; rounding down would admit a fragment of the previous epoch.
  const earliestSince = Number((epoch + 999999n) / 1000000n);
  if (!Number.isSafeInteger(snapshot.since) || !Number.isSafeInteger(snapshot.until)
      || snapshot.since < earliestSince || snapshot.until <= snapshot.since
      || !Array.isArray(snapshot.facts) || snapshot.facts.length > 200)
    return deny('outside-binding-window');
  const windowStart = BigInt(snapshot.since) * 1000000n;
  const windowEnd = BigInt(snapshot.until) * 1000000n;
  for (const fact of snapshot.facts) {
    const at = micros(fact?.at);
    if (at === null || at < epoch || at < windowStart || at > windowEnd || at > observed) return deny('outside-binding-window');
    if (fact.source === 'approved_operation_readback') {
      const started = micros(fact.attempt_started_at);
      if (started === null || started < epoch || started > at)
        return deny('outside-binding-window');
    } else if (fact.source !== 'meta_activity' || fact.attempt_started_at !== null) {
      return deny('outside-binding-window');
    }
  }
  return { ok: true, earliestSince };
}
