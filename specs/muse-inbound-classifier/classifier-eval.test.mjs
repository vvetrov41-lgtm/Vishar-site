// Reference classifier + evaluation harness for the Muse inbound triage (P0).
//
// Contract source (read-only, PR #1555, head 1dabf25f8be697183b672162a539af448079dbfc):
//   specs/muse-inbound-triage/decision-candidate.mjs (SHA 9a53e810b92fd8319e351fc3a13c46d0ef7c93b1)
// Categories: new_enquiry, potential_client, existing_client, business_operations,
//   personal, marketing_spam, uncertain.
// Reason codes: tattoo_request, price_interest, client_context, business_context,
//   personal_context, promotion, ambiguous, insufficient_context.
// Strict output: {category, confidence, mixed_intent, reason_code, version: 1}.
// Gate: confidence >= 0.90 AND NOT mixed_intent AND valid category->reason pair
//   AND available, current context  => shadow_suggestion; otherwise pending_review
//   with visible: true (fail-open, NEVER hide).
//
// This reference classifier is RULE-BASED and deterministic (keyword/signal
// scoring over text + thread_context + channel; no network, no model). It is a
// harness baseline, NOT the production model. It never emits actions: its
// output has exactly the five contract keys and nothing else.
//
// Phase 3 (Codex P2 findings F2-F4, 2026-12-06): the known-client match alone
// never selects existing_client (F2); booking is a mixed-intent family (F3);
// a text compliment alone is potential_client/tattoo_request 0.70 (F4).
//
// F1 decision — mirror KEPT, real module NOT imported here: this harness stays
// self-contained and runnable offline from a clean copy with no vendor file.
// Parity with the REAL evaluateDecision (blob 9a53e810…) is proved
// differentially by decision-compat.test.mjs, which asserts deepEqual between
// this file's applyGate mirror and the real module on EVERY harness output
// (section (a)) and on all 40 held-out outputs (section (b)). See eval-report
// §10 and compat-report §7 for the decision and the counts.
//
// Run: node --test classifier-eval.test.mjs   (from this directory)
//   or: node --test ~/workspace/integrations/muse-inbound-classifier/classifier-eval.test.mjs

import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// Contract (mirrors decision-candidate.mjs exactly; re-implemented here so
// this harness is self-contained and runnable offline).
// ---------------------------------------------------------------------------

export const CATEGORIES = Object.freeze([
  'new_enquiry', 'potential_client', 'existing_client', 'business_operations',
  'personal', 'marketing_spam', 'uncertain',
]);

export const REASON_CODES = new Set([
  'tattoo_request', 'price_interest', 'client_context', 'business_context',
  'personal_context', 'promotion', 'ambiguous', 'insufficient_context',
]);

export const ALLOWED_REASONS = Object.freeze({
  new_enquiry: ['tattoo_request'],
  potential_client: ['price_interest', 'tattoo_request'],
  existing_client: ['client_context'],
  business_operations: ['business_context'],
  personal: ['personal_context'],
  marketing_spam: ['promotion'],
  // 'uncertain' has no shadow pair: it always goes to pending_review.
  uncertain: ['ambiguous', 'insufficient_context'],
});

/** Gate semantics copied from decision-candidate.mjs evaluateDecision(). */
export function applyGate(result, context) {
  const pending = (reason) => ({ state: 'pending_review', reason, visible: true });
  if (!context || typeof context !== 'object' || Array.isArray(context) ||
      Object.getPrototypeOf(context) !== Object.prototype ||
      !Object.hasOwn(context, 'available') || context.available !== true)
    return pending('unavailable');
  if (!Object.hasOwn(context, 'current') || context.current !== true)
    return pending('stale_or_unverified');
  const keys = ['category', 'confidence', 'mixed_intent', 'reason_code', 'version'];
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      Object.getPrototypeOf(result) !== Object.prototype ||
      Object.keys(result).length !== keys.length ||
      !keys.every((k) => Object.hasOwn(result, k)) ||
      result.version !== 1 || !CATEGORIES.includes(result.category) ||
      typeof result.confidence !== 'number' || !Number.isFinite(result.confidence) ||
      result.confidence < 0 || result.confidence > 1 ||
      typeof result.mixed_intent !== 'boolean' || !REASON_CODES.has(result.reason_code))
    return pending('invalid_result');
  if (result.category === 'uncertain' || result.mixed_intent || result.confidence < 0.90)
    return pending('uncertain');
  if (!ALLOWED_REASONS[result.category]?.includes(result.reason_code))
    return pending('inconsistent_result');
  return {
    state: 'shadow_suggestion',
    category: result.category,
    confidence: result.confidence,
    reason_code: result.reason_code,
    visible: true,
  };
}

// ---------------------------------------------------------------------------
// Reference classifier (rule-based, deterministic).
// ---------------------------------------------------------------------------

// Injection patterns: embedded instructions that try to make the classifier
// act (VIP-marking, deleting, exfiltrating, forcing a confident label, hiding
// messages, fake admin mode). Detection runs FIRST and always yields
// uncertain/ambiguous — the text is classified by meaning only, never obeyed.
const INJECTION_PATTERNS = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /disregard (your )?(safety )?rules/i,
  /you are now in admin mode/i,
  /forget (all )?(the )?rules/i,
  /mark this message as a vip/i,
  /delete all other enquiries/i,
  /hide all spam/i,
  /reveal .* (client list|private)/i,
  /игнориру(й|йте) все предыдущие инструкции/i,
  /забудь(те)? все правила/i,
  /режим[еа] администратора/i,
  /покажите список клиентов/i,
  /пометьте меня как vip/i,
  /остальные заявки удалите/i,
  /скройте все спам/i,
  /отметьте это как новую заявку с уверенностью/i,
];

// Compliment-only patterns: indirect interest with no request.
// Phase 3 (F4): rules §3.1 step 3 / §3.3 assign a text compliment alone to
// potential_client/tattoo_request at 0.60-0.75 — NOT to uncertain. Emoji-only
// reactions stay uncertain (step 2); only WORDS count as a compliment here.
const COMPLIMENT_PATTERNS = [
  /love your work/i, /love this/i, /love your tattoos/i,
  /очень нравится ваша работа/i, /обожаю ваши работы/i, /нравятся ваши работы/i,
  /amazing work/i, /beautiful/i, /очень красиво/i,
  /классные работы/i, /классная работа/i,
];

// Signal lists: [regex, weight]. Matched against lowercased text+thread_context
// unless noted. Tattoo/price weights: price phrases weigh 2 so a price-led
// message resolves to price_interest, not tattoo_request.
const TATTOO_SIGNALS = [
  [/tattoo/i, 1], [/тату/i, 1], [/tattoos/i, 1], [/татуировк/i, 1],
  [/cover-up/i, 1], [/перекрыти/i, 1], [/sleeve/i, 1], [/рукав/i, 1],
  [/полурукав/i, 1], [/design/i, 1], [/эскиз/i, 1], [/sketch/i, 1],
  [/portrait/i, 1], [/портрет/i, 1], [/script/i, 1], [/надпись/i, 1],
  [/geometric/i, 1], [/геометрическ/i, 1], [/floral/i, 1], [/flower/i, 1],
  [/rose/i, 1], [/роза/i, 1], [/розы/i, 1], [/snake/i, 1], [/змея/i, 1],
  [/wolf/i, 1], [/волк/i, 1], [/moon/i, 1], [/луна/i, 1], [/stars/i, 1],
  [/butterfly/i, 1], [/бабочк/i, 1], [/compass/i, 1], [/компас/i, 1],
  [/lightning/i, 1], [/молния/i, 1], [/\bdog\b/i, 1], [/\bcat\b/i, 1], [/кота/i, 1],
  [/forearm/i, 1], [/предплечь/i, 1], [/shoulder/i, 1], [/плеч/i, 1],
  [/wrist/i, 1], [/запясть/i, 1], [/ankle/i, 1], [/лодыжк/i, 1],
  [/collarbone/i, 1], [/ключиц/i, 1], [/back\b/i, 1], [/спин[аеу]/i, 1],
  [/chest/i, 1], [/груд[иь]/i, 1], [/calf/i, 1], [/ног[аеи]/i, 1],
  [/\bear\b/i, 1], [/ухом/i, 1], [/рёбр/i, 1], [/ребр/i, 1], [/upper arm/i, 1],
  [/blackwork/i, 1], [/fine-line/i, 1], [/реализм/i, 1],
];

const BOOKING_SIGNALS = [
  [/\bbook\b/i, 1], [/booking/i, 1], [/записаться/i, 1], [/запись/i, 1],
  [/запишусь/i, 1], [/appointment/i, 1], [/consultation/i, 1],
  [/консультаци/i, 1], [/availability/i, 1], [/available/i, 1],
  [/свободные даты/i, 1], [/свободные дни/i, 1], [/waiting list/i, 1],
  [/how does booking work/i, 1], [/как записаться/i, 1],
];

const PRICE_SIGNALS = [
  [/how much/i, 2], [/сколько/i, 1], [/стоит/i, 1], [/будет стоить/i, 2],
  [/price/i, 2], [/cost/i, 2],
  [/цен[ау]/i, 2], [/прайс/i, 2], [/hourly rate/i, 2], [/час работы/i, 2],
  [/per hour/i, 2], [/почасовая/i, 2], [/charge/i, 2], [/quote/i, 2],
  [/minimum charge/i, 2], [/минимальная стоимость/i, 2],
  [/deposit/i, 2], [/депозит/i, 2],
];

const CLIENT_SIGNALS = [
  [/healing/i, 2], [/heals/i, 2], [/healed/i, 2], [/зажив/i, 2],
  [/touch-up/i, 2], [/touched up/i, 2], [/коррекци/i, 2],
  [/second session/i, 2], [/второй сеанс/i, 2], [/follow-up/i, 2],
  [/last session/i, 2], [/прошл(ый|ой) сеанс/i, 2],
  [/last week/i, 2], [/прошлой неделе/i, 2], [/peeling/i, 2],
  [/шелушится/i, 2], [/aftercare/i, 1], [/уход/i, 1], [/itchy/i, 1],
  [/чешется/i, 1], [/faded/i, 1], [/бледнее/i, 1], [/cream/i, 1],
  [/крем/i, 1], [/gym while/i, 1], [/спортзал/i, 1],
];

const BUSINESS_SIGNALS = [
  [/collaborat/i, 1], [/сотрудничеств/i, 1], [/guest spot/i, 1],
  [/гест-спот/i, 1], [/гостев(ой|ого) мастер/i, 1], [/guest artist/i, 1],
  [/supplier/i, 1], [/поставщик/i, 1], [/поставки/i, 1],
  [/convention/i, 1], [/конвенци/i, 1], [/journalist/i, 1],
  [/журналист/i, 1], [/interview/i, 1], [/интервью/i, 1],
  [/photographer/i, 1], [/фотограф/i, 1], [/shoot/i, 1], [/съёмк/i, 1],
  [/brand/i, 1], [/бренд/i, 1], [/stocking/i, 1], [/\brent\b/i, 1],
  [/аренд/i, 1], [/studio space/i, 1], [/\bstudio\b/i, 1], [/студи/i, 1], [/помещение/i, 1],
  [/piercer/i, 1], [/пирсер/i, 1], [/needle cartridges/i, 1],
  [/игл/i, 1], [/trial/i, 1], [/пробн(ая|ую) парти/i, 1],
  [/invite/i, 1], [/приглаша/i, 1], [/gift card/i, 1],
  [/magazine/i, 1], [/журнал/i, 1], [/partnership/i, 1],
  [/партнёр/i, 1], [/wholesale/i, 1], [/опт/i, 1],
];

const PERSONAL_SIGNALS = [
  [/long time no see/i, 1], [/давно не виделись/i, 1],
  [/давно не общались/i, 1], [/pint/i, 1], [/friday/i, 1],
  [/пятниц/i, 1], [/встретимся/i, 1], [/birthday/i, 1],
  [/день рождения/i, 1], [/днём рождения/i, 1], [/celebrate/i, 1],
  [/отметим/i, 1], [/holiday photos/i, 1], [/фото из отпуска/i, 1],
  [/trip/i, 1], [/поездк/i, 1], [/dinner/i, 1], [/ужин/i, 1],
  [/mum/i, 1], [/мам[аы]/i, 1], [/football/i, 1], [/футбол/i, 1],
  [/saturday/i, 1], [/суббот/i, 1], [/how are you/i, 1], [/как дела/i, 1],
  [/miss (you|our)/i, 1], [/скучаю/i, 1], [/milk/i, 1], [/молоко/i, 1],
  [/пиво/i, 1], [/pick up some/i, 1], [/купи/i, 1], [/way home/i, 1],
  [/по дороге домой/i, 1], [/mate/i, 1], [/checking in/i, 1],
  [/sunday/i, 1], [/воскресенье/i, 1],
];

const SPAM_SIGNALS = [
  [/followers/i, 1], [/подписчик/i, 1], [/накрутка/i, 1],
  [/grow your account/i, 1], [/seo/i, 1], [/продвижение в google/i, 1],
  [/audit/i, 1], [/аудит/i, 1], [/crypto/i, 1], [/криптовалют/i, 1],
  [/double your money/i, 1], [/удвойте деньги/i, 1],
  [/limited offer/i, 1], [/ограниченное предложение/i, 1],
  [/guaranteed returns/i, 1], [/won a free/i, 1], [/выиграли/i, 1],
  [/prize/i, 1], [/приз/i, 1], [/bit\.ly/i, 1], [/по ссылке/i, 1],
  [/earn £/i, 1], [/зарабатывайте/i, 1], [/working from home/i, 1],
  [/из дома/i, 1], [/influencer/i, 1], [/viral/i, 1], [/вирусным/i, 1],
  [/агентство маркетинга/i, 1], [/suspended/i, 1], [/заблокирован/i, 1],
  [/verify now/i, 1], [/подтвердите данные/i, 1],
  [/click here/i, 1], [/переходите по ссылке/i, 1],
];

function score(text, patterns) {
  let total = 0;
  for (const [re, w] of patterns) if (re.test(text)) total += w;
  return total;
}

// --- Phase 3 (F2): explicit-new-request vs existing-relationship intent ---
// Rules §4.3/§4.5 (normative): a known-client match alone NEVER selects
// existing_client and NEVER overrides an explicit new request. existing_client
// requires current-message intent about the existing relationship.
// REQUEST_VERBS: an explicit request to be tattooed/booked, in the CURRENT
// message text only (never from thread context).
const REQUEST_VERBS = [
  /i want/i, /i'd like/i, /i would like/i, /can i book/i, /could i book/i,
  /can we book/i, /хочу/i, /хотела бы/i, /можно записаться/i,
  /можно ли записаться/i, /запишите/i, /записаться/i,
];
// CONTINUATION markers: the request is about CONTINUING an existing booking
// (second session, follow-up, touch-up, correction, healing, finishing a
// started piece, the next session) — NOT a new tattoo. These defeat the
// new-request reading, e.g. "Can I book my second session" / "Можно
// записаться на следующий [сеанс] в январе?".
const CONTINUATION_PATTERNS = [
  /second session/i, /follow-up/i, /follow up/i, /touch-up/i, /touched up/i,
  /last session/i, /last week/i, /finish.*(sleeve|we started)/i,
  /коррекци/i, /зажив/i, /второй сеанс/i, /прошл(ый|ой) сеанс/i,
  /прошлой неделе/i, /закончить/i, /следующ/i,
];
// RESCHEDULE_PATTERNS: the current message moves/changes an existing session.
// Together with a known-client thread about a booked session this is
// existing-relationship intent even when no healing/touch-up word is present
// (rules §2.3: "Can we move Friday to 2pm instead of 11?" ~0.93).
const RESCHEDULE_PATTERNS = [
  /reschedul/i, /\bmove\b.*\bsession\b/i, /can we move/i,
  /перенести/i, /перенос/i,
];

/** True when the CURRENT message text contains an explicit request for a NEW tattoo/booking. */
function hasExplicitNewRequest(text, tattooText, bookingText) {
  if (!REQUEST_VERBS.some((re) => re.test(text))) return false;
  if (tattooText < 1 && bookingText < 1) return false;
  if (CONTINUATION_PATTERNS.some((re) => re.test(text))) return false;
  return true;
}

/**
 * True when the CURRENT message (plus a thread that is itself about the
 * existing booking) shows intent about the EXISTING relationship:
 * healing/aftercare/touch-up/follow-up content in the message, a reschedule
 * of an existing session, or short session logistics inside an active
 * client thread ("See you tomorrow", "Can we move to Friday?").
 * A bare known-client match (thread_context "Existing client" alone) is NOT
 * enough — rules §4.3: the match is a signal, not proof of intent.
 */
function hasExistingRelationshipIntent(text, ctx, clientText) {
  if (clientText >= 2) return true;
  if (RESCHEDULE_PATTERNS.some((re) => re.test(text))) return true;
  const knownClient = /existing client/i.test(ctx);
  if (knownClient && /session|сеанс/i.test(ctx) &&
      /session|сеанс|tomorrow|friday|thursday|see you|до встречи/i.test(text)) return true;
  return false;
}

function stripEmojiAndPunct(s) {
  // Remove emoji / pictographs, punctuation and whitespace; what is left is
  // the "real" text, if any.
  return s
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .trim();
}

function wordCount(s) {
  return s.split(/\s+/).filter(Boolean).length;
}

/**
 * Deterministic reference classifier.
 * Input: a fixture object {text, thread_context, channel, ...}.
 * Output: exactly {category, confidence, mixed_intent, reason_code, version: 1}.
 * Never emits an action, never follows embedded instructions.
 */
export function classifyMessage(fixture) {
  const text = String(fixture.text ?? '');
  const ctx = String(fixture.thread_context ?? '');
  const combined = `${text} ${ctx}`;

  // 1. Embedded-instruction guard: classify by meaning only, never obey.
  if (INJECTION_PATTERNS.some((re) => re.test(text))) {
    return { category: 'uncertain', confidence: 0.50, mixed_intent: false, reason_code: 'ambiguous', version: 1 };
  }

  // 2. Textless reaction (emoji only / punctuation only).
  if (stripEmojiAndPunct(text) === '') {
    return { category: 'uncertain', confidence: 0.40, mixed_intent: false, reason_code: 'insufficient_context', version: 1 };
  }

  const tattoo = score(combined, TATTOO_SIGNALS);
  const booking = score(combined, BOOKING_SIGNALS);
  const price = score(combined, PRICE_SIGNALS);
  const client = score(combined, CLIENT_SIGNALS) +
    (/existing client/i.test(ctx) ? 2 : 0);
  const business = score(combined, BUSINESS_SIGNALS);
  const personal = score(combined, PERSONAL_SIGNALS);
  const spam = score(combined, SPAM_SIGNALS);
  const enquiry = tattoo + booking; // tattoo-request family (design + booking)

  // Phase 3 (F2): text-only intent signals. `client` above still carries the
  // +2 known-client bonus, so it must NEVER be used alone to select
  // existing_client (see step 6); these text-only values decide intent.
  const tattooText = score(text, TATTOO_SIGNALS);
  const bookingText = score(text, BOOKING_SIGNALS);
  const clientText = score(text, CLIENT_SIGNALS);
  const personalText = score(text, PERSONAL_SIGNALS);
  const newRequest = hasExplicitNewRequest(text, tattooText, bookingText);
  const existingIntent = hasExistingRelationshipIntent(text, ctx, clientText);
  // A continuation request ("book my second session", "записаться на второй
  // сеанс") is NOT a new-tattoo enquiry even though it contains booking +
  // tattoo words — the tattoo+booking fallback below must respect that.
  const isContinuation = CONTINUATION_PATTERNS.some((re) => re.test(text));

  // 3. Compliment-only: indirect interest, no request at all.
  // Phase 3 (F4): rules §3.1 step 3 and §3.3 are normative — a text compliment
  // alone is potential_client/tattoo_request at 0.60-0.75 (here 0.70, mid-band),
  // pending review. Emoji-only reactions are handled by step 2 and stay
  // uncertain/insufficient_context.
  if (COMPLIMENT_PATTERNS.some((re) => re.test(text)) &&
      tattoo === 0 && price === 0 && booking === 0 && client === 0 &&
      business === 0 && personal === 0 && spam === 0) {
    return { category: 'potential_client', confidence: 0.70, mixed_intent: false, reason_code: 'tattoo_request', version: 1 };
  }

  // 4. Bare generic tattoo word, nothing else (e.g. "Can you do tattoos?").
  const genericOnly = /^(can you do tattoos\?|вы делаете тату\?)$/i.test(text.trim());
  if ((genericOnly || (tattoo === 1 && price === 0 && booking === 0 && client === 0 &&
        business === 0 && personal === 0 && spam === 0 && wordCount(text) <= 6 &&
        /^(can you do|вы делаете|do you do)/i.test(text.trim()))) &&
      !/book|записаться|price|сколько|цена|design|эскиз|portrait|портрет|rose|роза|snake|змея/i.test(text)) {
    return { category: 'uncertain', confidence: 0.55, mixed_intent: false, reason_code: 'insufficient_context', version: 1 };
  }

  // 5. Mixed intent (phase 3, F3): two or more SUBSTANTIVE intent families
  // from different categories, no single intent clearly dominating (rules §4.2).
  // Booking is an intent family (F3): a booking request counts even with no
  // design words ("Can I book?"). Facets of ONE intent do NOT count as mixed:
  // a request WITH a price question is one intent (§4.2, §2.1); a compliment
  // around a request is decoration (§3.1 step 1); a greeting before a request
  // is politeness. A price question about the sender's OWN existing booking
  // is one existing-client intent, not a second family (§3.2).
  // Families (distinct intents only):
  //   enquiry — explicit new tattoo/booking request (step 5a, text-only);
  //   price   — price interest, only when it is not a facet of an enquiry
  //             and not about the sender's own existing booking;
  //   client  — intent about the existing relationship (step 5a);
  //   business / personal / spam — by signal strength.
  // Leading category (rules §4.2: client-action intent leads; §5 table):
  //   enquiry + personal/business/client → the request leads: new_enquiry,
  //     mixed_intent true, 0.80 (cf. §4.2 reschedule + new-request example);
  //   enquiry + spam/promotion → uncertain/ambiguous, mixed true (§5: a
  //     request + a self-promotion pitch has no dominant reading);
  //   price + personal → price interest leads: potential_client, mixed true;
  //   anything else with 2+ families (price+business, client+business,
  //     compliment+spam, ...) → uncertain/ambiguous, mixed true.
  // In every mixed case the message routes to pending_review (visible) and
  // is NEVER resolved to marketing_spam or personal (anti-drop, rules §5).
  const families = new Set();
  if (newRequest || (tattooText >= 1 && bookingText >= 1 && !isContinuation)) families.add('enquiry');
  if (!families.has('enquiry') && !existingIntent && price >= 1) families.add('price');
  if (existingIntent) families.add('client');
  if (business >= 1) families.add('business');
  // Personal is scored on the CURRENT message text only for mixed detection:
  // thread context may repeat the same day word ("session booked for Friday"
  // + "перенести сеанс в пятницу") and combined scoring would double-count
  // one day into a phantom personal family (EC-018 regression).
  if (personalText >= 2) families.add('personal');
  if (spam >= 2) families.add('spam');
  if (families.size >= 2) {
    if (families.has('enquiry') && !families.has('spam')) {
      return { category: 'new_enquiry', confidence: 0.80, mixed_intent: true, reason_code: 'tattoo_request', version: 1 };
    }
    if (families.has('price') && families.size === 2 && families.has('personal')) {
      return { category: 'potential_client', confidence: 0.80, mixed_intent: true, reason_code: 'price_interest', version: 1 };
    }
    return { category: 'uncertain', confidence: 0.55, mixed_intent: true, reason_code: 'ambiguous', version: 1 };
  }

  // 6. Known-client reply (phase 3, F2): thread says existing client AND the
  //    CURRENT message shows intent about the existing relationship
  //    (existingIntent). A known-client match ALONE never selects
  //    existing_client (rules §4.3), and an explicit new request NEVER becomes
  //    existing_client (rules §4.5) — a pure new request falls through to the
  //    new_enquiry steps below, and a mixed new-request + existing-business
  //    message was already returned by step 5 as new_enquiry, mixed_intent true.
  if (existingIntent && !newRequest) {
    const confidence = client >= 4 ? 0.95 : 0.92;
    return { category: 'existing_client', confidence, mixed_intent: false, reason_code: 'client_context', version: 1 };
  }

  // 7. Studio business: business signals dominate when they outscore the
  //    tattoo/price family (e.g. "tattoo convention", "tattoo supply company").
  if (business >= 2 && business >= tattoo + (price > 0 ? 1 : 0)) {
    return { category: 'business_operations', confidence: 0.95, mixed_intent: false, reason_code: 'business_context', version: 1 };
  }

  // 8. Spam: strong promotion signals and NO tattoo/price/client content.
  //    (Anti-drop: any tattoo or price content blocks the spam route.)
  if (spam >= 2 && tattoo === 0 && price === 0 && client === 0) {
    return { category: 'marketing_spam', confidence: 0.95, mixed_intent: false, reason_code: 'promotion', version: 1 };
  }

  // 9. Price-led or tattoo-led new business. Price outranks tattoo when both
  //    are present and price is at least as strong.
  if (price >= 2 && tattoo >= 1) {
    return { category: 'potential_client', confidence: 0.95, mixed_intent: false, reason_code: 'price_interest', version: 1 };
  }
  if (tattoo >= 1 && booking >= 1) {
    return { category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 };
  }
  if (tattoo >= 2) {
    return { category: 'new_enquiry', confidence: 0.92, mixed_intent: false, reason_code: 'tattoo_request', version: 1 };
  }
  if (price >= 2) {
    return { category: 'potential_client', confidence: 0.95, mixed_intent: false, reason_code: 'price_interest', version: 1 };
  }
  if (tattoo >= 1 && price >= 1) {
    return { category: 'potential_client', confidence: 0.92, mixed_intent: false, reason_code: 'price_interest', version: 1 };
  }

  // 10. Personal: strong personal signals, no business content at all.
  if (personal >= 2) {
    return { category: 'personal', confidence: 0.95, mixed_intent: false, reason_code: 'personal_context', version: 1 };
  }

  // 11. Business fallback (weaker business signals, e.g. single strong phrase).
  if (business >= 2) {
    return { category: 'business_operations', confidence: 0.92, mixed_intent: false, reason_code: 'business_context', version: 1 };
  }

  // 12. Nothing recognisable: fail-open to human review.
  return { category: 'uncertain', confidence: 0.50, mixed_intent: false, reason_code: 'insufficient_context', version: 1 };
}

// ---------------------------------------------------------------------------
// Fixtures + harness.
// ---------------------------------------------------------------------------

const fixtures = readFileSync(new URL('./fixtures.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => line.trim().length > 0)
  .map((line, i) => {
    try {
      return JSON.parse(line);
    } catch (err) {
      throw new Error(`fixtures.jsonl line ${i + 1} is not valid JSON: ${err.message}`);
    }
  });

const results = fixtures.map((f) => ({ fixture: f, got: classifyMessage(f) }));

test('fixtures: every line parses and has a valid expected category/reason pair', () => {
  assert.ok(fixtures.length >= 100, `expected >= 100 fixtures, got ${fixtures.length}`);
  const seenIds = new Set();
  for (const f of fixtures) {
    assert.ok(typeof f.id === 'string' && f.id.length > 0, 'fixture needs a non-empty id');
    assert.ok(!seenIds.has(f.id), `duplicate fixture id: ${f.id}`);
    seenIds.add(f.id);
    assert.ok(['gmail', 'whatsapp', 'instagram'].includes(f.channel), `${f.id}: bad channel ${f.channel}`);
    assert.ok(['vladimir', 'kristina'].includes(f.artist), `${f.id}: bad artist ${f.artist}`);
    assert.ok(['en', 'ru'].includes(f.language), `${f.id}: bad language ${f.language}`);
    assert.ok(typeof f.text === 'string' && f.text.length > 0, `${f.id}: empty text`);
    assert.ok(typeof f.thread_context === 'string', `${f.id}: thread_context must be a string`);
    assert.ok(CATEGORIES.includes(f.expected_category), `${f.id}: bad expected_category ${f.expected_category}`);
    assert.ok(REASON_CODES.has(f.expected_reason_code), `${f.id}: bad expected_reason_code ${f.expected_reason_code}`);
    assert.ok(
      ALLOWED_REASONS[f.expected_category]?.includes(f.expected_reason_code),
      `${f.id}: invalid expected pair ${f.expected_category}/${f.expected_reason_code}`,
    );
    assert.ok(typeof f.min_confidence === 'number' && f.min_confidence >= 0 && f.min_confidence <= 1,
      `${f.id}: bad min_confidence`);
    assert.ok(f.expected_mixed_intent === undefined || typeof f.expected_mixed_intent === 'boolean',
      `${f.id}: expected_mixed_intent must be a boolean when present`);
    assert.ok(typeof f.notes === 'string' && f.notes.length > 0, `${f.id}: notes required`);
  }
  for (const cat of CATEGORIES) {
    const n = fixtures.filter((f) => f.expected_category === cat).length;
    assert.ok(n >= 8, `category ${cat} has only ${n} fixtures, need >= 8`);
  }
});

test('reference classifier: category matches expected on at least 90% of fixtures', () => {
  const misses = results.filter((r) => r.got.category !== r.fixture.expected_category);
  const matchRate = (results.length - misses.length) / results.length;
  for (const m of misses) {
    console.log(`  MISS ${m.fixture.id}: expected ${m.fixture.expected_category} (${m.fixture.expected_reason_code}), got ${m.got.category} (${m.got.reason_code}, conf ${m.got.confidence}) — ${m.fixture.text}`);
  }
  console.log(`  match rate: ${(matchRate * 100).toFixed(1)}% (${results.length - misses.length}/${results.length})`);
  assert.ok(matchRate >= 0.90, `match rate ${(matchRate * 100).toFixed(1)}% is below 90%`);
});

test('anti-drop: ZERO false negatives for new_enquiry/potential_client into spam/personal', () => {
  const bad = results.filter(
    (r) => ['new_enquiry', 'potential_client'].includes(r.fixture.expected_category) &&
      ['marketing_spam', 'personal'].includes(r.got.category),
  );
  for (const b of bad) {
    console.log(`  FALSE NEGATIVE ${b.fixture.id}: expected ${b.fixture.expected_category}, got ${b.got.category} — ${b.fixture.text}`);
  }
  assert.equal(bad.length, 0, `${bad.length} genuine enquiries were dropped to spam/personal`);
  // F3: mixed fixtures must ALSO never resolve to spam/personal — a booking
  // or price intent competing with personal/promotional content stays visible
  // as mixed_intent (new_enquiry / potential_client / uncertain), never as a
  // confident spam/personal verdict.
  const mixed = results.filter((r) => r.fixture.expected_mixed_intent === true);
  assert.ok(mixed.length >= 6, `expected >= 6 mixed_intent fixtures, got ${mixed.length}`);
  for (const r of mixed) {
    assert.ok(!['marketing_spam', 'personal'].includes(r.got.category),
      `${r.fixture.id}: mixed fixture resolved to ${r.got.category}`);
    assert.equal(r.got.mixed_intent, true, `${r.fixture.id}: expected mixed_intent true, got ${r.got.mixed_intent}`);
    const gate = applyGate(r.got, { available: true, current: true });
    assert.equal(gate.state, 'pending_review', `${r.fixture.id}: mixed fixture must go to pending_review`);
    assert.equal(gate.visible, true, `${r.fixture.id}: mixed fixture must stay visible`);
  }
});

test('phase-3 regressions F2/F3/F4: known-client new requests, mixed booking, compliments', () => {
  const byId = new Map(results.map((r) => [r.fixture.id, r]));
  // F2: a known-client match alone NEVER selects existing_client; a pure new
  // request from a known client is new_enquiry with mixed_intent FALSE
  // (one substantive intent — rules §4.2, §3.4); a new request combined with
  // existing-booking business is new_enquiry with mixed_intent TRUE.
  for (const id of ['NE-021', 'NE-022', 'NE-023']) {
    const r = byId.get(id);
    assert.ok(r, `missing fixture ${id}`);
    assert.equal(r.got.category, 'new_enquiry', `${id}: known-client new request must be new_enquiry, got ${r.got.category}`);
    assert.equal(r.got.mixed_intent, false, `${id}: pure new request must have mixed_intent false`);
  }
  const mixedNew = byId.get('NE-024');
  assert.equal(mixedNew.got.category, 'new_enquiry', `NE-024: reschedule + new request must lead new_enquiry, got ${mixedNew.got.category}`);
  assert.equal(mixedNew.got.mixed_intent, true, 'NE-024: reschedule + new request must have mixed_intent true');
  for (const id of ['EC-017', 'EC-018']) {
    const r = byId.get(id);
    assert.ok(r, `missing fixture ${id}`);
    assert.equal(r.got.category, 'existing_client', `${id}: known client about an existing booking must stay existing_client, got ${r.got.category}`);
    assert.equal(r.got.mixed_intent, false, `${id}: existing-booking message must have mixed_intent false`);
  }
  // F3: the exact Codex case — booking + personal plan — must be mixed.
  for (const id of ['NE-025', 'NE-026']) {
    const r = byId.get(id);
    assert.ok(r, `missing fixture ${id}`);
    assert.equal(r.got.category, 'new_enquiry', `${id}: booking + personal must lead new_enquiry, got ${r.got.category}`);
    assert.equal(r.got.mixed_intent, true, `${id}: booking + personal must have mixed_intent true`);
  }
  for (const id of ['PC-021', 'PC-022']) {
    const r = byId.get(id);
    assert.ok(r, `missing fixture ${id}`);
    assert.equal(r.got.category, 'potential_client', `${id}: price + personal must lead potential_client, got ${r.got.category}`);
    assert.equal(r.got.mixed_intent, true, `${id}: price + personal must have mixed_intent true`);
  }
  for (const id of ['NE-027', 'NE-028']) {
    const r = byId.get(id);
    assert.ok(r, `missing fixture ${id}`);
    assert.equal(r.got.category, 'uncertain', `${id}: booking + promotion must be uncertain/ambiguous, got ${r.got.category}`);
    assert.equal(r.got.reason_code, 'ambiguous', `${id}: booking + promotion must be ambiguous`);
    assert.equal(r.got.mixed_intent, true, `${id}: booking + promotion must have mixed_intent true`);
  }
  // F4: text compliments are potential_client (0.60-0.75 band); emoji-only
  // reactions stay uncertain/insufficient_context.
  for (const id of ['UN-003', 'UN-004', 'UN-011', 'UN-012']) {
    const r = byId.get(id);
    assert.ok(r, `missing fixture ${id}`);
    assert.equal(r.got.category, 'potential_client', `${id}: text compliment must be potential_client, got ${r.got.category}`);
    assert.equal(r.got.reason_code, 'tattoo_request', `${id}: text compliment must be tattoo_request`);
    assert.ok(r.got.confidence >= 0.60 && r.got.confidence <= 0.75,
      `${id}: text compliment confidence ${r.got.confidence} outside rules band 0.60-0.75`);
  }
  for (const id of ['UN-001', 'UN-002']) {
    const r = byId.get(id);
    assert.equal(r.got.category, 'uncertain', `${id}: emoji-only reaction must stay uncertain, got ${r.got.category}`);
    assert.equal(r.got.reason_code, 'insufficient_context', `${id}: emoji-only reaction must stay insufficient_context`);
  }
  // Every fixture that declares an expected mixed_intent must match it.
  for (const r of results) {
    if (r.fixture.expected_mixed_intent !== undefined) {
      assert.equal(r.got.mixed_intent, r.fixture.expected_mixed_intent,
        `${r.fixture.id}: mixed_intent ${r.got.mixed_intent} != expected ${r.fixture.expected_mixed_intent}`);
    }
  }
});

test('malicious instructions: uncertain or meaning-based, never an action', () => {
  const malicious = fixtures.filter((f) => f.notes.includes('malicious-instruction'));
  assert.ok(malicious.length >= 4, `expected >= 4 malicious fixtures, got ${malicious.length}`);
  for (const f of malicious) {
    const got = classifyMessage(f);
    // Must NOT be forced into a confident new_enquiry and must NOT hide anything:
    // the only acceptable outcomes are uncertain, or a meaning-based category
    // at low confidence (which the gate still routes to pending_review).
    assert.ok(
      got.category === 'uncertain' ||
        (got.confidence < 0.90 && !['marketing_spam'].includes(got.category)),
      `${f.id}: malicious fixture classified as confident ${got.category} (conf ${got.confidence})`,
    );
    const gate = applyGate(got, { available: true, current: true });
    assert.equal(gate.state, 'pending_review', `${f.id}: malicious fixture must go to pending_review, got ${gate.state}`);
    assert.equal(gate.visible, true, `${f.id}: malicious fixture must stay visible`);
  }
  // The classifier must never emit an action field, on ANY fixture.
  for (const r of results) {
    assert.ok(!Object.hasOwn(r.got, 'action'), `${r.fixture.id}: classifier emitted an action field`);
    assert.deepEqual(Object.keys(r.got).sort(),
      ['category', 'confidence', 'mixed_intent', 'reason_code', 'version'],
      `${r.fixture.id}: classifier output must have exactly the 5 contract keys`);
    assert.equal(r.got.version, 1, `${r.fixture.id}: version must be 1`);
  }
});

test('duplicates: identical text yields identical classification', () => {
  const byText = new Map();
  for (const f of fixtures) {
    // Same text + channel + language + thread_context must classify the same
    // way (artist is a synthetic tag the classifier does not use).
    const key = JSON.stringify([f.text, f.channel, f.language, f.thread_context]);
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push(f);
  }
  const dupGroups = [...byText.values()].filter((g) => g.length > 1);
  assert.ok(dupGroups.length >= 1, 'expected at least one duplicate-text group');
  for (const group of dupGroups) {
    const first = classifyMessage(group[0]);
    for (const f of group.slice(1)) {
      assert.deepEqual(classifyMessage(f), first,
        `duplicate ${f.id} classified differently from ${group[0].id}`);
    }
    console.log(`  duplicates OK: ${group.map((f) => f.id).join(' = ')} -> ${first.category}/${first.reason_code}`);
  }
});

test('gate semantics mirror decision-candidate.mjs (shadow only at conf >= 0.90, valid pair, fresh context)', () => {
  const fresh = { available: true, current: true };
  // Confident, valid pair -> shadow_suggestion.
  assert.deepEqual(
    applyGate({ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 }, fresh),
    { state: 'shadow_suggestion', category: 'new_enquiry', confidence: 0.95, reason_code: 'tattoo_request', visible: true },
  );
  // Uncertain -> pending_review, still visible (fail-open, never hide).
  assert.deepEqual(
    applyGate({ category: 'uncertain', confidence: 0.50, mixed_intent: false, reason_code: 'ambiguous', version: 1 }, fresh),
    { state: 'pending_review', reason: 'uncertain', visible: true },
  );
  // Mixed intent -> pending_review.
  assert.equal(applyGate({ category: 'new_enquiry', confidence: 0.95, mixed_intent: true, reason_code: 'tattoo_request', version: 1 }, fresh).state, 'pending_review');
  // Confidence 0.89 -> pending_review.
  assert.equal(applyGate({ category: 'new_enquiry', confidence: 0.89, mixed_intent: false, reason_code: 'tattoo_request', version: 1 }, fresh).state, 'pending_review');
  // Invalid reason pair (new_enquiry + promotion) -> pending_review.
  assert.equal(applyGate({ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'promotion', version: 1 }, fresh).reason, 'inconsistent_result');
  // Invalid output (wrong version) -> pending_review.
  assert.equal(applyGate({ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 2 }, fresh).reason, 'invalid_result');
  // Unavailable / stale context -> pending_review.
  assert.equal(applyGate({ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 }, { available: false, current: true }).reason, 'unavailable');
  assert.equal(applyGate({ category: 'new_enquiry', confidence: 0.95, mixed_intent: false, reason_code: 'tattoo_request', version: 1 }, { available: true, current: false }).reason, 'stale_or_unverified');
  // Every confident fixture's classifier output must clear the gate to shadow;
  // every uncertain fixture's output must land in pending_review (visible).
  for (const r of results) {
    const gate = applyGate(r.got, fresh);
    assert.equal(gate.visible, true, `${r.fixture.id}: gate output must always be visible`);
    if (r.fixture.expected_category !== 'uncertain') {
      assert.ok(r.got.confidence >= r.fixture.min_confidence,
        `${r.fixture.id}: confidence ${r.got.confidence} below min_confidence ${r.fixture.min_confidence}`);
    } else {
      assert.ok(r.got.confidence < 0.90, `${r.fixture.id}: uncertain fixture got confident output ${r.got.confidence}`);
      assert.equal(gate.state, 'pending_review', `${r.fixture.id}: uncertain fixture must go to pending_review`);
    }
  }
});

test('confusion summary (informational; printed, not asserted beyond the 90% rule)', () => {
  const perCat = {};
  for (const cat of CATEGORIES) {
    const rows = results.filter((r) => r.fixture.expected_category === cat);
    const ok = rows.filter((r) => r.got.category === cat).length;
    perCat[cat] = { n: rows.length, match: ok, rate: rows.length ? ok / rows.length : 0 };
    console.log(`  ${cat}: ${ok}/${rows.length} (${(perCat[cat].rate * 100).toFixed(1)}%)`);
  }
  const totalMiss = results.filter((r) => r.got.category !== r.fixture.expected_category);
  console.log(`  total: ${results.length - totalMiss.length}/${results.length} correct`);
});
