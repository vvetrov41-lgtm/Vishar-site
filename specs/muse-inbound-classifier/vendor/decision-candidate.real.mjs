// VENDOR COPY — DO NOT EDIT the code below this header.
// Source: vvetrov41-lgtm/Vishar-site, specs/muse-inbound-triage/decision-candidate.mjs
// Ref: chatgpt/1554-muse-inbound-triage-p0 @ 1dabf25f8be697183b672162a539af448079dbfc
// Blob SHA (GitHub, live fetch 2026-12-06 via github call-read-tool get_file_contents, read-only):
//   9a53e810b92fd8319e351fc3a13c46d0ef7c93b1
// NOTE: PR #1555 body cites blob e282fec634d30710d1c71dfcf231748bf9e071c0 for this file.
//   That is the blob at the FIRST commit f6ba7d83d59e5c1a9a88f8d38ac4ad6d7ccfe268, NOT at head.
//   Head commit 1dabf25f ("keep malformed Muse context visible for review") changed the
//   context validation; the head blob is 9a53e810b92fd8319e351fc3a13c46d0ef7c93b1.
// Code below this header is byte-identical to the fetched content; only this header was added.
// Offline-only decision contract. No I/O and no provider/CRM side effects.
export const categories = Object.freeze([
  'new_enquiry', 'potential_client', 'existing_client', 'business_operations',
  'personal', 'marketing_spam', 'uncertain',
]);
const reasons = new Set(['tattoo_request','price_interest','client_context','business_context','personal_context','promotion','ambiguous','insufficient_context']);
const keys = ['category','confidence','mixed_intent','reason_code','version'];
const pending = reason => ({state:'pending_review', reason, visible:true});
export function evaluateDecision(result, context) {
  if (!context || typeof context !== 'object' || Array.isArray(context) ||
      Object.getPrototypeOf(context) !== Object.prototype ||
      !Object.hasOwn(context, 'available') || context.available !== true)
    return pending('unavailable');
  if (!Object.hasOwn(context, 'current') || context.current !== true)
    return pending('stale_or_unverified');
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      Object.getPrototypeOf(result) !== Object.prototype ||
      Object.keys(result).length !== keys.length ||
      !keys.every(k => Object.hasOwn(result,k)) ||
      result.version !== 1 || !categories.includes(result.category) ||
      typeof result.confidence !== 'number' || !Number.isFinite(result.confidence) ||
      result.confidence < 0 || result.confidence > 1 ||
      typeof result.mixed_intent !== 'boolean' || !reasons.has(result.reason_code))
    return pending('invalid_result');
  if (result.category === 'uncertain' || result.mixed_intent || result.confidence < 0.90)
    return pending('uncertain');
  const category = result.category;
  const allowedReasons = {
    new_enquiry:['tattoo_request'], potential_client:['price_interest','tattoo_request'],
    existing_client:['client_context'], business_operations:['business_context'],
    personal:['personal_context'], marketing_spam:['promotion'],
  };
  if (!allowedReasons[category]?.includes(result.reason_code)) return pending('inconsistent_result');
  return {state:'shadow_suggestion', category, confidence:result.confidence,
    reason_code:result.reason_code, visible:true};
}
