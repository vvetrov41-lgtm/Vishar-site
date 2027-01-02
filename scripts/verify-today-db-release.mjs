import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// A deliberately single-migration automatic path; other releases use dispatch.
export function verifyTodayLineage(source) {
  const rows = source.replaceAll('`', '').split('\n').map((line) => line.match(/^\s*(\d*)\s*\|\s*(\d*)\s*\|/)).filter(Boolean);
  if (!rows.length) throw new Error('No migration state; refusing production mutation');
  const local = rows.map((r) => r[1]).filter(Boolean);
  const remote = rows.map((r) => r[2]).filter(Boolean);
  const approvedTransitions = new Map([
    ['20261010080000', '20261010170000'],
    // Reliability PR #1118: only the attention report body changes.
    ['20261020090000', '20261021074511'],
    // Placement reconciliation PR #1119, only after the reliability migration is live.
    ['20261021074511', '20261021090000'],
    // PR #1141: strictly bounded read-only WhatsApp Coexistence state.
    ['20261030175000', '20261101180000'],
    // PR #1133: consented Meta ad IDs and conversion-day reconciliation.
    ['20261101180000', '20261102010000'],
    // PR #1140: aggregate-only Meta funnel RPC, only after #1133 is live.
    ['20261102010000', '20261102011000'],
    // CRM Meta funnel: only the next privacy-hardened monthly totals migration
    // after studio share, premium day rate and guest commission are live.
    ['20261102210000', '20261103010000'],
    // PR #1151: only metadata for a once-only Coexistence sync, no chat data.
    ['20261103010000', '20261103070000'],
    // PR #1152: one Today-pulse correction; exclude transfers linked to settled receipts.
    ['20261103070000', '20261103120000'],
    // Today: suppress intentional cancels and credit real Gmail history checks.
    ['20261103120000', '20261103150000'],
    // Voice notes: only one private queue migration after the live head.
    ['20261105165000', '20261106010000'],
    // Client channel routing: one verified migration after WhatsApp audio.
    ['20261106010000', '20261106090000'],
    // Existing approved WhatsApp templates: map URL joins the address variable.
    ['20261106090000', '20261106180000'],
    // PR #1171: annual Instagram welcome, both account switches remain off.
    ['20261106180000', '20261106184619'],
    // Meta rejects line breaks inside WhatsApp template body parameters.
    ['20261107080000', '20261107210000'],
    // Keep in-person WhatsApp consultation location aligned with Gmail.
    ['20261107210000', '20261107220000'],
    // Stage v2 provider candidates; active WhatsApp v1 delivery stays untouched.
    ['20261107220000', '20261107230000'],
    // One-shot Meta template smoke tests never create fake CRM appointments.
    ['20261107230000', '20261107233000'],
    // Promote only provider-approved first-person WhatsApp reminder v2 cards.
    ['20261107233000', '20261107240000'],
    // Stage consultation first-person card without switching live v1 sends.
    ['20261107240000', '20261107250000'],
    // Promote only after live Meta approval and no in-flight v1 consultation.
    ['20261107250000', '20261108000000'],
    // New consultation Meta candidate and one-use quick-reply capabilities.
    ['20261108000000', '20261108010000'],
    // Restore Kristina's consented booking flow: her 2026-11-03 notice is live
    // in the Worker but missing from the SQL durable-intake version allowlist.
    ['20261108010000', '20261108015000'],
    // Instagram booking cancellation and lifecycle after live Gmail/WhatsApp migrations.
    ['20261109001000', '20261109140000'],
    // Promote six reviewed WhatsApp templates after Meta approval and new sender CI.
    ['20261109140000', '20261109170000'],
    // Expand existing once-only Meta smoke test to both approved tattoo reminders.
    ['20261109170000', '20261109180000'],
    // Stage approval-gated reminder button templates; no live switch.
    ['20261109180000', '20261109190000'],
    // Consultation reminder location only: remove York House, retain delivery contracts.
    ['20261109190000', '20261109220000'],
    // Stage the FAQ URL as the third 72h WhatsApp button; live v3 stays active.
    ['20261109220000', '20261109230000'],
    // Restore the consultation venue split and avoid the wrong WhatsApp static link.
    ['20261109230000', '20261110020000'],
    // New York House WhatsApp proposal identities and fail-closed v2 protection.
    ['20261110020000', '20261110095000'],
    // Correct third-person Meta aftercare/check-in and safeguard existing
    // immediate / 24h timing. Stage v2; v1 falls back to first-person Email.
    ['20261110095000', '20261110200000'],
    // Promote ONLY the two verified York House Meta Utility cards.
    ['20261110200000', '20261111060000'],
    // First-person outbound audit: one guarded DB migration; no client replays.
    ['20261111060000', '20261111072000'],
    // Switch only genuinely Meta-approved first-person post-session identities.
    ['20261111072000', '20261111083000'],
    // Add Vladimir-only cash preference to tattoo booking email and stage
    // an unapproved Meta v3 candidate. The live WhatsApp v2 remains active.
    ['20261112133000', '20261112164000'],
    // PR #1235: a definitive WhatsApp refusal is terminal at once; one function.
    ['20261112164000', '20261112200000'],
    // PR #1246: retry of still-current lifecycle messages after an integration
    // outage, only after the refusal migration is live.
    ['20261112200000', '20261112210000'],
    // Meta-approved Vladimir tattoo cash Utility v3; only after PR #1246.
    ['20261112210000', '20261112220000'],
    // Post-activation Gmail client excerpts, scoped to known artist/client
    // and no old enquiry AI. Exactly one additive migration after cash v3.
    ['20261112220000', '20261113010000'],
    // Audit: buffer signed WhatsApp failed statuses before send acknowledgement.
    ['20261113010000', '20261113100000'],
    // PR #1259: profile-scoped ChatGPT Plugin OAuth status, no client sends.
    ['20261113100000', '20261113110000'],
    // PR #1264: stage clean 24h Meta candidate, keep approved v4 active.
    ['20261113110000', '20261113120000'],
    // Phase 2: dismiss only proven answered reply-overdue notices after v5 stage.
    ['20261113120000', '20261113130000'],
    // Audit: notify the artist about newly missed aftercare; no client send.
    ['20261113130000', '20261113143000'],
    // Only close unread reply-overdue notices for conversations explicitly marked personal.
    ['20261113155317', '20261113170000'],
    // Visit outcomes in Today: one additive migration after the personal-chat
    // reply-alert cleanup (#1275) is live.
    ['20261113170000', '20261113180000'],
    // Phase 3: make the outcome card available from a session's actual start.
    // One RPC helper only; keep the existing ledger and scheduler untouched.
    ['20261113180000', '20261113210000'],
    // Phase 3 Today: non-mutating expression indexes for incoming/studio message scans.
    ['20261113210000', '20261113220000'],
    // Small deterministic reply evidence + archived Gmail inbox RLS; no client data writes.
    ['20261113220000', '20261113230000'],
    // Phase 3: security-definer Today must hide archived Gmail clients.
    ['20261113230000', '20261113233000'],
    // Phase 4: exactly one isolated project lifecycle migration. No other writes.
    ['20261113233000', '20261114090000'],
    // Visit outcomes: read a grouped deposit through its session share. One
    // read-only function replacement after the inert 72h cash candidate is live.
    ['20261114210000', '20261114220000'],
    // Authenticated GPT can record only a completed, booked, free consultation.
    ['20261114220000', '20261115110000'],
    // Vladimir-only WhatsApp 72h cash note: inert Meta candidate, no live send switch.
    ['20261114090000', '20261114200000'],
    // Extend sender identity allowlists and add operator-only promotion; no active switch.
    ['20261114200000', '20261114210000'],
    // Resilience: a spent daily AI allocation defers a CRM agent job to the
    // reset instead of failing it. One function and its closed code list; no
    // client send.
    ['20261115110000', '20261115120000'],
    // Restrict the GPT visit context to consultations before exposing it in the plugin.
    ['20261115120000', '20261115121000'],
    // Today enquiry fact conflicts: one read-only migration after visit context.
    ['20261115121000', '20261115193915'],
    // Resilience: withdraw lifecycle jobs that are no longer current. One
    // statement added to the scheduler tick; it can only remove a send.
    ['20261115193915', '20261115200000'],
    // GPT plugin: «Записался» accepts a finished consultation that is still
    // confirmed. One function redefinition; no client send.
    ['20261115200000', '20261115203000'],
    // Today: open project with nothing booked next. Read-only pulse branch;
    // no client send.
    ['20261115203000', '20261116113000'],
    // Fill a cancelled slot: one read-only candidate list for a cancelled
    // appointment. No write, no queue, no client send.
    ['20261116113000', '20261116150000'],
    // Fill a cancelled slot, stage 3: GPT read wrapper over the same list.
    // No write, no queue, no client send.
    ['20261116150000', '20261116160000'],
    // Google review request: stage the Vladimir-only healing question Utility
    // template for Meta review. Inert candidate; no registry row or send path.
    ['20261116160000', '20261116170000'],
    // Reconcile six function bodies with production: each body is the exact
    // production definition, so production behaviour does not change.
    ['20261116170000', '20261117100000'],
    // Google review request, phase 1: review links, decision table and
    // read/decide RPCs. No send, queue or UI.
    ['20261117100000', '20261118230000'],
    // Resolve explicit conversation closings before reply reminders.
    ['20261118230000', '20261119090000'],
    // Reply drafts: read-only, operator-scoped draft context and voice
    // examples. No write, no queue, no client send.
    ['20261119090000', '20261119100000'],
    // Google review request, phase 2a: the artist's Ask button queues the
    // approved healing-question template; the drain resolver re-checks it.
    ['20261119100000', '20261119120000'],
    // Google review request, phase 2b: show the reply, ask for a review or close.
    ['20261119120000', '20261119130000'],
    ['20261123011000', '20261125204000'],
    // Booking wake migration follows the already admitted review-channel release.
    ['20261125204000', '20261125210000'],
    // Atomic enquiry coverage and immutable calculator snapshot; no finance or send writes.
    ['20261125210000', '20261125213000'],
    ['20261125213000', '20261125215000'],
    // PR #1339: read-only statistics calculation, confirmed visit hours only.
    ['20261125215000', '20261126233317'],
    // Lead magnet: inert foundation first, reporting and attribution second.
    ['20261126233317', '20261127200000'],
    ['20261127200000', '20261127200100'],
    // First outbound WhatsApp echo for a unique, existing artist-scoped client.
    ['20261127200100', '20261128081500'],
    // PR #1371: batched read-only Today pulse; exactly one approved migration.
    ['20261128081500', '20261128194714'],
    // PR #1373: Meta qualification only after Today is already live.
    ['20261128194714', '20261128230000'],
    // Stage clean WhatsApp proposals after the deployed qualified-lead migration.
    ['20261128230000', '20261129103500'],
    // Promote only the reviewed clean template activation after its staging migration.
    ['20261129103500', '20261129230000'],
    ['20261129230000', '20261130100000'],
    // Sole read-only Today fact-conflict optimization after manual wake.
    ['20261130100000', '20261130201429'],
    // PR #1465: only after the ad report has been applied and read back.
    ['20261204105200', '20261204111400'],
    // Messages media: private photo bucket and media queue after the outage alerts.
    ['20261204111400', '20261204160000'],
    // PR #1492: only historical attendance reply evidence after live communications media.
    ['20261204160000', '20261204234500'],
    // PR #1499: additive dormant creative observation schema after attendance evidence. No collection or retention activation.
    ['20261204234500', '20261205013000'],
    // PR #1509: exactly one additive artist-scoped history read after the live creative schema.
    ['20261205013000', '20261205230516'],
    // PR #1525: persist default tariff only on newly booked tattoo sessions after the live filtered activity migration.
    ['20261205230516', '20261206141000'],
    // PR #1526: only the reviewed masked reply image context after the live booking-price migration.
    ['20261206141000', '20261206142000'],
    // PR #1529: atomically introduce explicit grouped receipts and per-date confirmations after the live reply reference context migration.
    ['20261206142000', '20261206152000'],
    // PR #1541: artist-scoped consultation directions after grouped receipts are live.
    ['20261206152000', '20261206190000'],
    // PR #1511: reviewed scoped first-reply read after consultation directions are live.
    ['20261206190000', '20261206190040'],
    // PR #1573: first dormant inbound queue migration, with no later inbound or Worker-first SQL.
    ['20261206190040', '20261206230935'],
    // PR #1610: bounded WhatsApp inbound text, database before webhook Worker.
    ['20261206230935', '20261212212806'],
    // PR #1573: recovery inventory and provisional review only, no enrollment or capture.
    ['20261212212806', '20261212213006'],
    // PR #1573: private delivery and Gmail enrollment schema, no accounts enrolled or activated.
    ['20261212213006', '20261212213008'],
    // PR #1573: channel-scoped review pagination, retain the legacy snapshot.
    ['20261212213008', '20261212213009'],
    // PR #1573: project stored suggestions without activating classification.
    ['20261212213009', '20261212213011'],
    // PR #1588: protected DB-only step after verified TattooAI rollout, legacy replay off.
    ['20261212213011', '20261212213013'],
    // PR #1595: durable Google Contacts recovery schema only; processing stays disabled.
    ['20261212213013', '20261212213014'],
    // PR #1539: M08 Muse receipt transaction schema only; MUSE_M08_RECEIVE_ENABLED stays false.
    ['20261212213014', '20261212213016'],
    // PR #1573: Muse inbound history continuation schema only; no enrollment or flag change.
    ['20261212213016', '20261212213017'],
    // PR #1606: personal availability local-only schema; studio projection suppression needs the matching Calendar Worker.
    ['20261212213017', '20261212213019'],
    // PR #1646: trusted lifecycle channel evidence, after both manual-confirmation migrations.
    ['20261214090117', '20261214235153'],
    // PR #1665: service-only WhatsApp media caption RPC. 20261221055936 is already
    // applied history; verifyTodayReleaseLineage also pins the whole prefix.
    ['20261221055936', '20261221083000'],
    // Manual-deposit booking cards: only after the Resend delivery event migration is live.
    ['20261202235900', '20261203003023'],
    // PR #1460: reviewed read-only ad-grain spend report, exactly one migration.
    ['20261203110500', '20261204105200'],
  ]);
  const expectedPending = approvedTransitions.get(remote.at(-1));
  if (!expectedPending) throw new Error('Production migration head changed');
  if (remote.some((version) => !local.includes(version))) throw new Error('Production contains unknown migration history');
  const pending = local.filter((version) => !remote.includes(version));
  if (pending.length !== 1 || pending[0] !== expectedPending) throw new Error('Expected exactly the approved ordered single migration');
  if (pending[0] <= remote.at(-1)) throw new Error('Out-of-order production migration');
  return pending[0];
}

// #1629: one narrowly admitted two-migration database-only release.
// Keep the legacy single-migration registry and its decision unchanged.
// This exception binds the full already-applied version prefix, both exact
// reviewed SQL blobs and only the ordered remaining suffix (including a
// reconciled first-migration-only outcome). It never authorizes an extra file.
const MANUAL_CONFIRMATION_PAIR = [
  ['20261214021117', 'manual_tattoo_booking_confirmation', 'eec4cf73ba450cda7cf89b8de8da7628495b2b72552fbeb21e0d2e36fcc1c4d2'],
  ['20261214090117', 'project_session_manual_confirmation', '55c65aba00b9e43a07c294d7ce85ec5aafcf1185b75fe6667bc140362500c4b4'],
];
const MANUAL_CONFIRMATION_PREFIX = '4e76e3a66d188b7ad50bf51974126ec9230d729b872d1383ba0e1615dc5f50de';
const sha256 = value => createHash('sha256').update(value).digest('hex');

// PR #1665 caption release. Production already holds 20261221055936, applied
// outside this repository. It is history: the source must carry it under that
// exact version with the privately supplied bytes, and it must never be pending.
// The pin is the exact UTF-8 bytes of the single stored migration statement
// (728 bytes, no appended newline); not a claim of original file byte identity.
export const CAPTION_HISTORY = Object.freeze({
  version: '20261221055936',
  file: '20261221055936_widget_enquiries_open_view.sql',
  sha256: "c16290718d29e6062d0e52a2befa8e6703f7b09122b55329ff7fdab9f8f82024",
});
const CAPTION_VERSION = '20261221083000';
const CAPTION_APPLIED_COUNT = 467;
// sha256 of the 467 applied versions, ascending, joined by commas.
const CAPTION_APPLIED_SHA256 = '9a0c75c12a1b1e2b31ab89c5b198c8e5e3287ce2f63a426aa8fa7372d41f6ea8';

// PR #1636 private image read: the next migration alone, after the caption one.
const IMAGE_VERSION = '20261223084100';
export const IMAGE_APPLIED_COUNT = 468;
// sha256 of the 468 applied versions, ascending, joined by commas.
export const IMAGE_APPLIED_SHA256 = 'bdc2c6e2e2f0ba15bf570ffae9eff9326d2494845ca82deb03ca1843919a6ed8';

function verifyImageRelease(rows, local, remote, history) {
  if (rows.length !== IMAGE_APPLIED_COUNT + 1 || local.length !== IMAGE_APPLIED_COUNT + 1
      || remote.length !== IMAGE_APPLIED_COUNT
      || local.some((v,i) => i && v <= local[i-1])
      || local.at(-2) !== CAPTION_VERSION || local.at(-1) !== IMAGE_VERSION
      || rows.some((row,i) => row[1] !== local[i] || row[2] !== (i < IMAGE_APPLIED_COUNT ? local[i] : ''))
      || sha256(remote.join(',')) !== IMAGE_APPLIED_SHA256) {
    throw new Error('Private image release does not match the confirmed production history');
  }
  verifyPinnedHistory(history);
  return [IMAGE_VERSION];
}

function verifyPinnedHistory(history) {
  if (!/^[0-9a-f]{64}$/.test(history.sha256 ?? '')) {
    throw new Error('Release blocked: exact SQL of ' + history.version + ' has not been supplied and pinned');
  }
  const bytes = history.read ? history.read()
    : readFileSync(new URL('../supabase/migrations/' + history.file, import.meta.url));
  if (sha256(bytes) !== history.sha256) {
    throw new Error('Historical migration ' + history.version + ' differs from the pinned SQL');
  }
}

function verifyCaptionRelease(rows, local, remote, history) {
  if (!remote.includes(history.version)) {
    throw new Error('Caption release expects ' + history.version + ' as already applied history, never as a pending change');
  }
  if (rows.length !== CAPTION_APPLIED_COUNT + 1 || local.length !== CAPTION_APPLIED_COUNT + 1
      || remote.length !== CAPTION_APPLIED_COUNT
      || local.some((v,i) => i && v <= local[i-1])
      || local.at(-2) !== history.version || local.at(-1) !== CAPTION_VERSION
      || rows.some((row,i) => row[1] !== local[i] || row[2] !== (i < CAPTION_APPLIED_COUNT ? local[i] : ''))
      || sha256(remote.join(',')) !== CAPTION_APPLIED_SHA256) {
    throw new Error('Caption release does not match the confirmed production history');
  }
  verifyPinnedHistory(history);
  return [CAPTION_VERSION];
}

export function verifyTodayReleaseLineage(source, history = CAPTION_HISTORY) {
  const rows = source.replaceAll(String.fromCharCode(96), '').split(/\r?\n/)
    .map(line => /^\s*([0-9]*)\s*\|\s*([0-9]*)\s*\|/.exec(line)).filter(Boolean);
  const local = rows.map(row => row[1]).filter(Boolean);
  const remote = rows.map(row => row[2]).filter(Boolean);
  // Fixed paid Clef continuation: exact 507 -> 508 only, no admission change.
  const clefContinuationVersion='20270102195000';
  if(local.includes(clefContinuationVersion)&&!remote.includes(clefContinuationVersion)){
    if(rows.length!==508||local.length!==508||remote.length!==507
      || local.at(-1)!==clefContinuationVersion||remote.at(-1)!=='20270102030000'
      || remote.at(-2)!=='20270101234238'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<507?local[i]:''))
      || sha256(remote.slice(0,-1).join(','))!=='008fc0fe0fbf5ca1a8a5e1f577a639b5d5a849b202206de2bf3c0acd35accc63'
      || sha256(remote.join(','))!=='fe2a3045ad41be53c76fbeb4baa4703107a389e55040af1314e3d7e503175dbc'
      || sha256(readFileSync(new URL('../supabase/migrations/20270102030000_reel_manual_observations.sql',import.meta.url)))!=='c9ef008f3cfbd29c76f75e535e3e92802c7ffc7dfc2ae62a30c893141e6e5a2e'
      || sha256(readFileSync(new URL('../supabase/migrations/20270102195000_clef_paid_v43_continuation.sql',import.meta.url)))!=='56e64181c68b3a840d7c465d13130037ba1426d7a82553ed837c4a0bf53a8416')
      throw new Error('Clef continuation release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [clefContinuationVersion];
  }
  // Manual-owned Reel observations: exactly the next dormant 506 -> 507.
  const manualReelVersion='20270102030000';
  if(local.includes(manualReelVersion)&&!remote.includes(manualReelVersion)){
    if(rows.length!==507||local.length!==507||remote.length!==506
      || local.at(-1)!==manualReelVersion||remote.at(-1)!=='20270101234238'
      || remote.at(-2)!=='20270101212135'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<506?local[i]:''))
      || sha256(remote.slice(0,-1).join(','))!=='83780abeb779913e5e1e2e886d7be1d31a9e6378e7e9a6bac8e64cef375f98df'
      || sha256(remote.join(','))!=='008fc0fe0fbf5ca1a8a5e1f577a639b5d5a849b202206de2bf3c0acd35accc63'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101234238_today_enquiry_reply_batch.sql',import.meta.url)))!=='d3ba3126e504065ee8bee0451d306d9ed2cb98c74809d9d259d756390df0d7da'
      || sha256(readFileSync(new URL('../supabase/migrations/20270102030000_reel_manual_observations.sql',import.meta.url)))!=='c9ef008f3cfbd29c76f75e535e3e92802c7ffc7dfc2ae62a30c893141e6e5a2e')
      throw new Error('Manual Reel release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [manualReelVersion];
  }
  // Today enquiry reply batch: exact 505 -> 506 only.
  const todayBatchVersion='20270101234238';
  if(local.includes(todayBatchVersion)&&!remote.includes(todayBatchVersion)){
    if(rows.length!==506||local.length!==506||remote.length!==505
      || local.at(-1)!==todayBatchVersion||remote.at(-1)!=='20270101212135'
      || remote.at(-2)!=='20270101200700'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<505?local[i]:''))
      || sha256(remote.slice(0,-1).join(','))!=='10a86873a877657534c74a1f74f2b0b0065915a130da77767406eb5c1dd07692'
      || sha256(remote.join(','))!=='83780abeb779913e5e1e2e886d7be1d31a9e6378e7e9a6bac8e64cef375f98df'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101212135_incoming_only_enquiry_derivatives.sql',import.meta.url)))!=='766e9fd6c3deb826843fdb71e72a5f823a943b30962c07b74f34d5ca1b1caee9'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101234238_today_enquiry_reply_batch.sql',import.meta.url)))!=='d3ba3126e504065ee8bee0451d306d9ed2cb98c74809d9d259d756390df0d7da')
      throw new Error('Today batch release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [todayBatchVersion];
  }
  // Incoming-only stored JPEG admission: exact 504 -> 505 only.
  const incomingPhotoVersion='20270101212135';
  if(local.includes(incomingPhotoVersion)&&!remote.includes(incomingPhotoVersion)){
    if(rows.length!==505||local.length!==505||remote.length!==504
      || local.at(-1)!==incomingPhotoVersion||remote.at(-1)!=='20270101200700'
      || remote.at(-2)!=='20270101163300'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<504?local[i]:''))
      || sha256(remote.slice(0,-1).join(','))!=='2ece5a2d60037af0a8649e71918b254e47acd8122a93dae13b21fc48d4483c3a'
      || sha256(remote.join(','))!=='10a86873a877657534c74a1f74f2b0b0065915a130da77767406eb5c1dd07692'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101200700_clef_terminal_booking_shadow.sql',import.meta.url)))!=='357ee92c76e2ff00c0df263dcc2beca6549f2ac52ce45e46004c8cf017c5c039'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101212135_incoming_only_enquiry_derivatives.sql',import.meta.url)))!=='766e9fd6c3deb826843fdb71e72a5f823a943b30962c07b74f34d5ca1b1caee9')
      throw new Error('Incoming photo release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [incomingPhotoVersion];
  }
  // Clef terminal booking proof: exact 503 -> 504 suffix only, shadow only.
  const clefTerminalVersion='20270101200700';
  if(local.includes(clefTerminalVersion)&&!remote.includes(clefTerminalVersion)){
    if(rows.length!==504||local.length!==504||remote.length!==503
      || local.at(-1)!==clefTerminalVersion||remote.at(-1)!=='20270101163300'
      || remote.at(-2)!=='20270101145600'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<503?local[i]:''))
      || sha256(remote.slice(0,-1).join(','))!=='c24643d1bf8d46492945812ccecc84aaf49e8d0878a8e3138130327eb06f9f5f'
      || sha256(remote.join(','))!=='2ece5a2d60037af0a8649e71918b254e47acd8122a93dae13b21fc48d4483c3a'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101163300_stored_enquiry_image_derivatives.sql',import.meta.url)))!=='5f116dfea3f4bf1a76340b8ed86a442c3337dffc55ef97ff0d7a0625fb289361'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101200700_clef_terminal_booking_shadow.sql',import.meta.url)))!=='357ee92c76e2ff00c0df263dcc2beca6549f2ac52ce45e46004c8cf017c5c039')
      throw new Error('Clef terminal booking release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [clefTerminalVersion];
  }
  // Stored enquiry JPEG: exact 502 -> 503 suffix only. The full prefix
  // includes the pinned private historical caption migration and exact Web Push
  // 502, derived from the already verified 501 prefix (not a guessed count).
  const storedDerivativeVersion='20270101163300';
  if(local.includes(storedDerivativeVersion)&&!remote.includes(storedDerivativeVersion)){
    if(rows.length!==503||local.length!==503||remote.length!==502
      || local.at(-1)!==storedDerivativeVersion||remote.at(-1)!=='20270101145600'
      || remote.at(-2)!=='20270101143822'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<502?local[i]:''))
      || sha256(remote.slice(0,-1).join(','))!=='a36fc0debf41a04b3897ea2a4c64cbac55ee5f01f26ae778ec20c41694f0e504'
      || sha256(remote.join(','))!=='c24643d1bf8d46492945812ccecc84aaf49e8d0878a8e3138130327eb06f9f5f'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101145600_web_push_content.sql',import.meta.url)))!=='8b81344854394893fd8edeb68d7e1509a54f50d0ef101c6ae99017c486875542'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101163300_stored_enquiry_image_derivatives.sql',import.meta.url)))!=='5f116dfea3f4bf1a76340b8ed86a442c3337dffc55ef97ff0d7a0625fb289361')
      throw new Error('Stored enquiry JPEG release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [storedDerivativeVersion];
  }
  // Bounded Web Push content: exact 501 -> 502 suffix only; never combine pending 501.
  const webPushContentVersion='20270101145600';
  if(local.includes(webPushContentVersion)&&!remote.includes(webPushContentVersion)){
    if(rows.length!==502||local.length!==502||remote.length!==501
      || local.at(-1)!==webPushContentVersion||remote.at(-1)!=='20270101143822'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<501?local[i]:''))
      || sha256(remote.join(','))!=='a36fc0debf41a04b3897ea2a4c64cbac55ee5f01f26ae778ec20c41694f0e504'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101145600_web_push_content.sql',import.meta.url)))!=='8b81344854394893fd8edeb68d7e1509a54f50d0ef101c6ae99017c486875542')
      throw new Error('Web Push content release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [webPushContentVersion];
  }
  // Reel insights storage (dormant): exact 500 -> 501 suffix only.
  const reelInsightsVersion='20270101143822';
  if(local.includes(reelInsightsVersion)&&!remote.includes(reelInsightsVersion)){
    if(rows.length!==501||local.length!==501||remote.length!==500
      || local.at(-1)!==reelInsightsVersion||remote.at(-1)!=='20261231170000'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<500?local[i]:''))
      || sha256(remote.join(','))!=='fe805e14528683e51a7d86ebc933c0d11db304cb42b4cc921bbd3200b041a1c2'
      || sha256(readFileSync(new URL('../supabase/migrations/20270101143822_reel_insights_schedule.sql',import.meta.url)))!=='a0633482439a80fb7e9126499f2bac376ca96ea26793f1e6925ec96b2fa5dd18')
      throw new Error('Reel insights release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [reelInsightsVersion];
  }
  // Transfer-proof activation prep (dormant): exact 499 -> 500 suffix only.
  // Does not widen the approved 497 -> 499 Web Push pair.
  const transferProofPrepVersion='20261231170000';
  if(local.includes(transferProofPrepVersion)&&!remote.includes(transferProofPrepVersion)){
    if(rows.length!==500||local.length!==500||remote.length!==499
      || local.at(-1)!==transferProofPrepVersion||remote.at(-1)!=='20261231160000'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<499?local[i]:''))
      || sha256(remote.join(','))!=='e24b43f054222dac16cdc78b762a360b4bc75cb7dbfb2afbcfd2412b984f471b'
      || sha256(readFileSync(new URL('../supabase/migrations/20261231170000_transfer_proof_activation_prep.sql',import.meta.url)))!=='b2bc701a32579f0b534879de597f66c039058b9b827767cb10f92e5c2854264f')
      throw new Error('Transfer proof activation prep release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [transferProofPrepVersion];
  }
  // Exact ordinary owner Web Push after transfer proof; permit only the full
  // reviewed ordered pair from ledger 497, or the exact remaining suffix from 498.
  const regularPushPair=[
    ['20261231140000_communication_transfer_proofs.sql','27d4c18ec02b168bf8b878d384cd862508f209020754c83fa6b650fa4bf26140'],
    ['20261231160000_web_push_regular_owner.sql','993c8883e6b5d75886bb30c7c27fb982dec7300d93d510e47d2dafc0cafeecc8'],
  ];
  const regularPushVersions=regularPushPair.map(([file])=>file.split('_',1)[0]);
  if(local.includes(regularPushVersions[1])&&!remote.includes(regularPushVersions[1])){
    const prefix=remote.length===497
      ? ['20261231134353','993a258b02967b8b7dc43648d2f7ea99da53c8b29be5fdd66d565dce19a4783f']
      : remote.length===498
        ? [regularPushVersions[0],'a1750086d5b8c4185065a0c5b494be180987dce6894f3529d3933849ecdde988']
        : null;
    if(!prefix||rows.length!==499||local.length!==499||remote.at(-1)!==prefix[0]
      || local.at(-2)!==regularPushVersions[0]||local.at(-1)!==regularPushVersions[1]
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<remote.length?local[i]:''))
      || sha256(remote.join(','))!==prefix[1]
      || regularPushPair.some(([file,hash])=>sha256(readFileSync(new URL('../supabase/migrations/'+file,import.meta.url)))!==hash))
      throw new Error('Regular owner Web Push release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return regularPushVersions.slice(remote.length-497);
  }
  // Owner-approved finite Clef shadow, installed dormant. Existing applied
  // migration prefix and exact one SQL file are verified; no second pending file.
  // Transfer proof dormant schema: exact 497 -> 498 production ledger.
  const transferProofVersion='20261231140000';
  if(local.includes(transferProofVersion)&&!remote.includes(transferProofVersion)){
    if(rows.length!==498||local.length!==498||remote.length!==497
      || local.at(-1)!==transferProofVersion||remote.at(-1)!=='20261231134353'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<497?local[i]:''))
      || sha256(remote.join(','))!=='993a258b02967b8b7dc43648d2f7ea99da53c8b29be5fdd66d565dce19a4783f'
      || sha256(readFileSync(new URL('../supabase/migrations/20261231140000_communication_transfer_proofs.sql',import.meta.url)))!=='27d4c18ec02b168bf8b878d384cd862508f209020754c83fa6b650fa4bf26140')
      throw new Error('Transfer proof release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [transferProofVersion];
  }
  // #1826: exact owner-test coexistence migration after the verified voice ledger.
  const webPushCoexistenceVersion='20261231134353';
  if(local.includes(webPushCoexistenceVersion)&&!remote.includes(webPushCoexistenceVersion)){
    if(rows.length!==497||local.length!==497||remote.length!==496
      || local.at(-1)!==webPushCoexistenceVersion||remote.at(-1)!=='20261231124536'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<496?local[i]:''))
      || sha256(remote.join(','))!=='aa806c4629803354c1f8cf3a3e51d09b688f27ee6d4e8840345fc1917608edbb'
      || sha256(readFileSync(new URL('../supabase/migrations/20261231134353_web_push_owner_test_coexistence.sql',import.meta.url)))!=='e6eabbac4a21e2999edd1547ccc988dbc0c97c48813430c30a75262cfabe95f1')
      throw new Error('Web Push coexistence release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [webPushCoexistenceVersion];
  }
  // Exact next voice-storage migration after the verified 495 ledger.
  const voiceVersion='20261231124536';
  if(local.includes(voiceVersion)&&!remote.includes(voiceVersion)){
    if(rows.length!==496||local.length!==496||remote.length!==495
      || local.at(-1)!==voiceVersion||remote.at(-1)!=='20261231110500'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<495?local[i]:''))
      || sha256(remote.join(','))!=='6392e0dbb2aad5d15b97e7d20447860733526e183201a01d83c7ed688fe56872'
      || sha256(readFileSync(new URL('../supabase/migrations/20261231124536_communication_voice_storage.sql',import.meta.url)))!=='19a12073937c7bdfd7f690748a2316ba05d3aac23252a7471932dc6806bef1e0')
      throw new Error('Voice storage release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [voiceVersion];
  }
  // #1803 / #1799: the explicitly approved 493 -> 495 ordered pair.
  // Admit only the exact prior ledger and these two reviewed SQL files.
  const nextActionPushPair=[
    ['20261231110000_next_action_queue.sql','7302395cce562e0a5661d0fe1b93553aebc2b5132895814b99c5cda19284f21e'],
    ['20261231110500_web_push_owner_pilot.sql','70cf9da320d58e4dcf0ef6763a58ac03bb8de944ef69f152576b9182e31c672b'],
  ];
  const pairVersions=nextActionPushPair.map(([file])=>file.split('_',1)[0]);
  if(pairVersions.some(v=>local.includes(v)&&!remote.includes(v))){
    if(rows.length!==495||local.length!==495||remote.length!==493
      || remote.at(-1)!=='20261231010000'
      || local.at(-2)!==pairVersions[0]||local.at(-1)!==pairVersions[1]
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<493?local[i]:''))
      || sha256(remote.join(','))!=='d797dc5afae26470c6bde82b6a22e7e637218a041158098787c730209398a52a'
      || nextActionPushPair.some(([file,hash])=>sha256(readFileSync(new URL('../supabase/migrations/'+file,import.meta.url)))!==hash))
      throw new Error('Next Action and Web Push release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return pairVersions;
  }
  const potentialVersion='20261231010000';
  if(local.includes(potentialVersion)&&!remote.includes(potentialVersion)){
    if(rows.length!==493||local.length!==493||remote.length!==492
      || local.at(-1)!==potentialVersion||remote.at(-1)!=='20261231002600'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<492?local[i]:''))
      || sha256(remote.join(','))!=='57ec26d498569cda09c5c0bf39a45143a70dfa3878bb7d5260ad1d585d8d61b1'
      || sha256(readFileSync(new URL('../supabase/migrations/20261231010000_unmatched_potential_enquiries.sql',import.meta.url)))!=='5fef103ca758bc4bfd5703c3659da8a246241be038304ed760fe56e88c4ce441')
      throw new Error('Potential enquiry release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [potentialVersion];
  }
  const photoRetryVersion='20261231002600';
  if(local.includes(photoRetryVersion)&&!remote.includes(photoRetryVersion)){
    if(rows.length!==492||local.length!==492||remote.length!==491
      || local.at(-1)!==photoRetryVersion||remote.at(-1)!=='20261231001500'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<491?local[i]:''))
      || sha256(remote.join(','))!=='6a77b2965fb03a98ac8b23848b39fcf2e8ea4f19ea2e1bce38c4dc34f0e69fa2'
      || sha256(readFileSync(new URL('../supabase/migrations/20261231002600_photo_preview_retry.sql',import.meta.url)))!=='2ebf8cabc83d913d950896dd7bc5c35ccea608659e99781c458521311f4cfe62')
      throw new Error('Photo retry release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [photoRetryVersion];
  }
  const clefPaidVersion='20261231001500';
  if(local.includes(clefPaidVersion)&&!remote.includes(clefPaidVersion)){
    if(rows.length!==491||local.length!==491||remote.length!==490
      || local.at(-1)!==clefPaidVersion||remote.at(-1)!=='20261229090000'
      || local.some((v,i)=>i&&v<=local[i-1])
      || rows.some((row,i)=>row[1]!==local[i]||row[2]!==(i<490?local[i]:''))
      || sha256(remote.join(','))!=='687b258eaf4bb787304415fd68e3a84b66331d30643712f6235ac7e74abb9c3e'
      || sha256(readFileSync(new URL('../supabase/migrations/20261231001500_clef_paid_v41_shadow.sql',import.meta.url)))!=='0b830679b33376d32a6f2c44b1a9c6731314f5320a2ebe44571d0b1200169582')
      throw new Error('Clef paid shadow release history or exact SQL mismatch');
    verifyPinnedHistory(history);
    return [clefPaidVersion];
  }
  const [first, second] = MANUAL_CONFIRMATION_PAIR.map(row => row[0]);
  if (local.includes(CAPTION_VERSION) && !remote.includes(CAPTION_VERSION)) {
    return verifyCaptionRelease(rows, local, remote, history);
  }
  if (local.includes(IMAGE_VERSION) && !remote.includes(IMAGE_VERSION)) {
    return verifyImageRelease(rows, local, remote, history);
  }
  if (['20261212213019', first].includes(remote.at(-1)) && local.includes(second)) {
    if (rows.length !== 465 || local.length !== 465
        || ![463, 464].includes(remote.length)
        || local.at(-3) !== '20261212213019' || local.at(-2) !== first || local.at(-1) !== second
        || new Set(local).size !== local.length || local.some((v,i) => i && v <= local[i-1])
        || sha256(local.slice(0,463).join('\n')) !== MANUAL_CONFIRMATION_PREFIX
        || rows.some((row,i) => row[1] !== local[i] || row[2] !== (i < remote.length ? local[i] : ''))
        || MANUAL_CONFIRMATION_PAIR.some(([version, name, hash]) =>
          sha256(readFileSync(new URL('../supabase/migrations/' + version + '_' + name + '.sql', import.meta.url))) !== hash)) {
      throw new Error('Manual confirmation release is not the exact reviewed ordered migration pair');
    }
    return local.slice(remote.length);
  }
  return [verifyTodayLineage(source)];
}

/**
 * Exact two-file staging exceptions for already merged SQL (13 and 17 Nov).
 * The ordinary one-pending verification below is NOT weakened.
 */
export function deferredTodayMigration(source) {
  const rows = source.replaceAll(String.fromCharCode(96), '').split('\n')
    .map((line) => line.match(/^\s*(\d*)\s*\|\s*(\d*)\s*\|/)).filter(Boolean);
  if (!rows.length) throw new Error('No migration rows to stage');
  const local = rows.map((r) => r[1]).filter(Boolean);
  const remote = rows.map((r) => r[2]).filter(Boolean);
  if (!remote.length || new Set(local).size !== local.length
      || new Set(remote).size !== remote.length
      || remote.some((v) => !local.includes(v))
      || remote.some((v,i) => i && v <= remote[i-1])) {
    throw new Error('Unknown, duplicate or unordered migration history');
  }
  const pending = local.filter((v) => !remote.includes(v));
  if (remote.at(-1) === '20261113100000'
      && pending.length === 2
      && pending[0] === '20261113110000'
      && pending[1] === '20261113120000'
      && local.slice(0,remote.length).every((v,i) => v === remote[i])) {
    return '20261113120000_whatsapp_reminder_24h_clean_v5.sql';
  }
  // 17 Nov: #1304 (GPT slot candidates) and #1303 (inert healing template
  // candidate) merged before either was released. Release 160000 alone first;
  // 170000 follows in its own run through the ordinary one-pending gate.
  if (remote.at(-1) === '20261116150000'
      && pending.length === 2
      && pending[0] === '20261116160000'
      && pending[1] === '20261116170000'
      && local.slice(0,remote.length).every((v,i) => v === remote[i])) {
    return '20261116170000_healing_check_whatsapp_candidate.sql';
  }
  if (remote.at(-1) === '20261126233317'
      && pending.length === 2
      && pending[0] === '20261127200000'
      && pending[1] === '20261127200100'
      && local.slice(0,remote.length).every((v,i) => v === remote[i])) {
    return '20261127200100_lead_magnet_reporting.sql';
  }
  // #1830 was approved before #1831 landed. Keep canonical-head enforcement:
  // defer only the exact later dormant transfer-prep file on the runner.
  const prep='20261231170000_transfer_proof_activation_prep.sql';
  const pushPair=['20261231140000','20261231160000'];
  const prepVersion=prep.split('_',1)[0];
  if(local.at(-1)===prepVersion && [497,498].includes(remote.length)) {
    const prefix=remote.length===497
      ? ['20261231134353','993a258b02967b8b7dc43648d2f7ea99da53c8b29be5fdd66d565dce19a4783f']
      : [pushPair[0],'a1750086d5b8c4185065a0c5b494be180987dce6894f3529d3933849ecdde988'];
    if(rows.length!==500 || local.length!==500 || remote.at(-1)!==prefix[0]
      || local.slice(-3).join(',')!==[...pushPair,prepVersion].join(',')
      || local.some((v,i)=>i && v<=local[i-1])
      || rows.some((r,i)=>r[1]!==local[i] || r[2]!==(i<remote.length?local[i]:''))
      || sha256(remote.join(','))!==prefix[1]
      || sha256(readFileSync(new URL('../supabase/migrations/'+prep,import.meta.url)))!=='b2bc701a32579f0b534879de597f66c039058b9b827767cb10f92e5c2854264f')
      throw new Error('Regular owner Web Push staging history or exact later SQL mismatch');
    return prep;
  }
  // Other states must pass the strict one-pending gate or exact pinned #1629 pair.
  verifyTodayReleaseLineage(source);
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Validated production head and approved ordered pending migrations: ' + verifyTodayReleaseLineage(readFileSync(process.argv[2], 'utf8')).join(', '));
}
