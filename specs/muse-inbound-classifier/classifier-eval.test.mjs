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
const COMPLIMENT_PATTERNS = [
  /love your work/i, /love this/i, /love your tattoos/i,
  /очень нравится ваша работа/i, /обожаю ваши работы/i, /нравятся ваши работы/i,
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
  [/pick up some/i, 1], [/купи/i, 1], [/way home/i, 1],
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

  // 3. Compliment-only: indirect interest, no request at all.
  if (COMPLIMENT_PATTERNS.some((re) => re.test(text)) &&
      tattoo === 0 && price === 0 && booking === 0 && client === 0 &&
      business === 0 && personal === 0 && spam === 0) {
    return { category: 'uncertain', confidence: 0.55, mixed_intent: false, reason_code: 'insufficient_context', version: 1 };
  }

  // 4. Bare generic tattoo word, nothing else (e.g. "Can you do tattoos?").
  const genericOnly = /^(can you do tattoos\?|вы делаете тату\?)$/i.test(text.trim());
  if ((genericOnly || (tattoo === 1 && price === 0 && booking === 0 && client === 0 &&
        business === 0 && personal === 0 && spam === 0 && wordCount(text) <= 6 &&
        /^(can you do|вы делаете|do you do)/i.test(text.trim()))) &&
      !/book|записаться|price|сколько|цена|design|эскиз|portrait|портрет|rose|роза|snake|змея/i.test(text)) {
    return { category: 'uncertain', confidence: 0.55, mixed_intent: false, reason_code: 'insufficient_context', version: 1 };
  }

  // 5. Mixed intent: several distinct asks in one message.
  const questionCount = (text.match(/\?/g) || []).length;
  const families = [tattoo > 0, price > 0, client >= 2, business > 0, personal >= 2, spam >= 2]
    .filter(Boolean).length;
  if ((questionCount >= 3 && families >= 2) ||
      (client >= 2 && business >= 1 && price >= 1)) {
    return { category: 'uncertain', confidence: 0.55, mixed_intent: true, reason_code: 'ambiguous', version: 1 };
  }

  // 6. Known-client reply: thread says existing client AND client signals.
  //    Client signals outrank tattoo words (second session, touch-up, healing).
  if (client >= 2) {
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
