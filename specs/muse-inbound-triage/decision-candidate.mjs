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
