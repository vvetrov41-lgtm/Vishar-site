// Gmail capture worker entry point. Deliberately not enabled or scheduled yet.
// The store port must be implemented by trusted CRM backend RPCs with atomic
// checkpoint, lease and account checks. Never pass OAuth tokens to the store.
import { captureOnePage } from './gmail-inbound-page.js';
import { readGmailHistoryPage } from './gmail-inbound-history.js';

const review = reason => ({state:'review_required',reason});
const uuid = x => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const decimal = x => typeof x === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(x);
const email = x => typeof x === 'string' && x.length <= 254 && /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(x) ? x.toLowerCase() : null;
const key = x => typeof x === 'string' && /^google_gmail_[a-z0-9_-]{2,60}$/.test(x);
const checkpoint = x => x && typeof x.start === 'string' && /^[1-9][0-9]{0,39}$/.test(x.start) &&
  (x.page === null || typeof x.page === 'string' && x.page.length > 0 && x.page.length <= 4096 && !/[\x00-\x20\x7f]/.test(x.page));

export async function runGmailInboundCapture({ enabled, mailbox, stored, profile, accessToken, store, fetchImpl = fetch, now = Date.now() } = {}) {
  if (enabled !== true) return {state:'disabled'};
  // Same trusted inputs as the existing metadata scheduler, after token refresh
  // and Gmail profile read. This is not an authentication API for a browser.
  const address = email(mailbox?.external_account_label);
  if (!uuid(mailbox?.artist_id) || !key(mailbox?.integration_key) || !address ||
      stored?.artist_id !== mailbox.artist_id || stored.integration_key !== mailbox.integration_key ||
      email(stored.mailbox_email) !== address || email(profile?.emailAddress) !== address ||
      typeof accessToken !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(accessToken))
    return review('mailbox_binding_unverified');
  if (typeof store?.claim !== 'function' || typeof store?.commit !== 'function' || typeof store?.reportGap !== 'function')
    return review('store_unavailable');

  let claim;
  const scope = {artist_id:mailbox.artist_id,integration_key:mailbox.integration_key,mailbox_email:address};
  try { claim = await store.claim(scope); }
  catch { return review('claim_unavailable'); }
  if (claim?.state === 'idle') return {state:'idle'};
  // No claim, bootstrap or gap is never silently converted to the latest
  // Gmail profile cursor. The store owns baseline/recovery.
  if (claim?.state === 'reconciliation_required') return review('reconciliation_required');
  if (claim?.state !== 'claimed' || claim.artist_id !== scope.artist_id ||
      claim.integration_key !== scope.integration_key || email(claim.mailbox_email) !== address ||
      !uuid(claim.binding_id) || !decimal(claim.revision) || !decimal(claim.lease_epoch) ||
      claim.lease_epoch === '0' || !Number.isFinite(now) ||
      typeof claim.lease_until !== 'string' || !Number.isFinite(Date.parse(claim.lease_until)) ||
      Date.parse(claim.lease_until) <= now || !checkpoint(claim.checkpoint))
    return review('invalid_claim');

  const identity = {binding_id:claim.binding_id,revision:claim.revision,lease_epoch:claim.lease_epoch};
  const result = await captureOnePage(claim.checkpoint,{
    readPage: cp => readGmailHistoryPage(accessToken,cp,fetchImpl),
    commitPage: plan => store.commit({...identity,expected:plan.expected,next:plan.next,candidates:plan.candidates}),
  });
  if (result.state === 'review_required' && ['history_expired','continuation_repeated'].includes(result.reason)) {
    // Only this lease's gap may be recorded; the store must fence this write
    // too. Lost acknowledgement must remain visible and never reset cursor.
    try {
      if (await store.reportGap({...identity,expected:claim.checkpoint,reason:result.reason}) !== 'recorded')
        return review('gap_unconfirmed');
    } catch { return review('gap_unconfirmed'); }
  }
  return result;
}
