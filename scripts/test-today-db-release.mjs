import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeHistory, removeHistory } from './inject-historical-migration.mjs';
import { createHash } from 'node:crypto';
import { compareProductionMigrationLedger } from './check-production-migration-ledger.mjs';
import { verifyTodayLineage, deferredTodayMigration, verifyTodayReleaseLineage, CAPTION_HISTORY } from './verify-today-db-release.mjs';
import './test-private-image-snapshot-staging.mjs';
const valid = ' Local | Remote | Time\n 20261010080000 | 20261010080000 | t\n 20261010170000 | | t';
assert.equal(verifyTodayLineage(valid), '20261010170000');
// Captured format from the pinned CLI 2.110.0 in the production runner.
const markdown = ' Local | Remote | Time (UTC)\n `20261010080000` | `20261010080000` | `2026-10-10 08:00:00`\n `20261010170000` | ` ` | `2026-10-10 17:00:00`';
assert.equal(verifyTodayLineage(markdown), '20261010170000');
assert.throws(() => verifyTodayLineage(markdown.replaceAll('20261010080000', '20261009230000')));
assert.throws(() => verifyTodayLineage(markdown+'\n `20261010180000` | ` ` | time'));

for (const invalid of ['', valid.replaceAll('20261010080000','20261009230000'), valid+'\n 20261010180000 | | t', valid+'\n | 20261006140000 | t', valid.replace('20261010170000','20261005093649')]) {
  assert.throws(() => verifyTodayLineage(invalid));
}

const placementTransition = [
  ' Local | Remote | Time',
  ' 20261020090000 | 20261020090000 | t',
  ' 20261021074511 | 20261021074511 | t',
  ' 20261021090000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(placementTransition), '20261021090000');
assert.throws(() => verifyTodayLineage(placementTransition + '\n 20261021090100 | | t'));
assert.throws(() => verifyTodayLineage(placementTransition.replace(
  '20261021074511 | 20261021074511', '20261021074511 | '
)));

// Only the exact voice-note migration may follow the deployed database head.
const audioTransition = [
  ' Local | Remote | Time',
  ' 20261105165000 | 20261105165000 | t',
  ' 20261106010000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(audioTransition), '20261106010000');
for (const invalid of [
  audioTransition + '\n 20261106011000 | | t',
  audioTransition.replace('20261106010000 | |','20261106011000 | |'),
  audioTransition.replace('20261105165000 | 20261105165000','20261105165000 | '),
  audioTransition + '\n | 20261106020000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));

// Meta qualification is a single release after the preceding Today migration.
const metaQualification = ' Local | Remote | Time\n 20261128194714 | 20261128194714 | t\n 20261128230000 | | t';
assert.equal(verifyTodayLineage(metaQualification), '20261128230000');
assert.equal(deferredTodayMigration(metaQualification), null);
for (const invalid of [
  metaQualification.replaceAll('20261128194714', '20261128081500'),
  metaQualification.replace('20261128230000 | |', '20261128230001 | |'),
  metaQualification + '\n 20261128230001 | | t',
  metaQualification + '\n | 20261128220000 | t',
]) {
  assert.throws(() => verifyTodayLineage(invalid));
  assert.throws(() => deferredTodayMigration(invalid));
}

// The consultation address fix is the sole permitted next DB migration.
const consultationAddress = ' Local | Remote | Time\n 20261109190000 | 20261109190000 | t\n 20261109220000 | | t';
assert.equal(verifyTodayLineage(consultationAddress), '20261109220000');
assert.throws(() => verifyTodayLineage(consultationAddress.replace('20261109220000 | |', '20261109221000 | |')));
assert.throws(() => verifyTodayLineage(consultationAddress + '\n 20261109230000 | | t'));
assert.throws(() => verifyTodayLineage(consultationAddress.replace('20261109190000 | 20261109190000', '20261109190000 | ')));

// The third-button candidate is the only migration allowed after the
// already-confirmed London consultation location fix.
const preparationButton = ' Local | Remote | Time\n 20261109220000 | 20261109220000 | t\n 20261109230000 | | t';
assert.equal(verifyTodayLineage(preparationButton),'20261109230000');
assert.throws(()=>verifyTodayLineage(preparationButton.replace('20261109230000 | |','20261109230100 | |')));
assert.throws(()=>verifyTodayLineage(preparationButton+'\n 20261109231000 | | t'));

// The consultation-venue correction is the sole release after the 09 Nov head.
const venueSplit = ' Local | Remote | Time\n 20261109230000 | 20261109230000 | t\n 20261110020000 | | t';
assert.equal(verifyTodayLineage(venueSplit),'20261110020000');
assert.throws(()=>verifyTodayLineage(venueSplit.replace('20261110020000 | |','20261110021000 | |')));
assert.throws(()=>verifyTodayLineage(venueSplit+'\n 20261110023000 | | t'));

const yorkHouse = ' Local | Remote | Time\n 20261110020000 | 20261110020000 | t\n 20261110095000 | | t';
assert.equal(verifyTodayLineage(yorkHouse),'20261110095000');
assert.throws(()=>verifyTodayLineage(yorkHouse.replace('20261110095000 | |','20261110095100 | |')));
assert.throws(()=>verifyTodayLineage(yorkHouse+'\n 20261110100000 | | t'));

// Fresh Meta approvals gate the sole York House WhatsApp activation migration.
const yorkHouseActivation=' Local | Remote | Time\n 20261110200000 | 20261110200000 | t\n 20261111060000 | | t';
assert.equal(verifyTodayLineage(yorkHouseActivation),'20261111060000');
assert.throws(()=>verifyTodayLineage(yorkHouseActivation.replace('20261111060000 | |','20261111060001 | |')));
assert.throws(()=>verifyTodayLineage(yorkHouseActivation+'\n 20261111061000 | | t'));

// The Phase 4 workflow admits exactly one reviewed project RPC migration.
const phase4Project = [
  ' Local | Remote | Time',
  ' 20261113233000 | 20261113233000 | t',
  ' 20261114090000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(phase4Project), '20261114090000');
assert.throws(() => verifyTodayLineage(phase4Project + '\n 20261114090100 | | t'));
assert.throws(() => verifyTodayLineage(phase4Project.replace('20261114090000 | |', '20261114090100 | |')));
assert.throws(() => verifyTodayLineage(phase4Project.replace('20261113233000 | 20261113233000', '20261113233000 | ')));

const workflow = readFileSync('.github/workflows/deploy-private-production-database.yml','utf8');
for (const guard of ['backend-auth-today-database-only', 'GITHUB_REPOSITORY_OWNER', 'canonical_sha', 'Required exact-head workflow', 'Verify Today production lineage', 'verify-today-db-release.mjs', 'supabase db push --dry-run', 'Remote database is up to date.', 'DB_DEPLOY_ENABLED', 'DEPLOY_PRIVATE_CRM_DATABASE']) {
  assert.ok(workflow.includes(guard === 'DB_DEPLOY_ENABLED' ? 'CRM_PRODUCTION_DB_DEPLOY_ENABLED' : guard), guard);
}
assert.ok(!workflow.includes('--include-all'));
assert.ok(!workflow.includes('wrangler'));
console.log('Today database-only lineage and release boundaries passed');

const operator = readFileSync('.github/workflows/crm-host-split-operator.yml','utf8');
assert.ok(operator.includes('VITE_POSTHOG_HOST: eu.i.posthog.com'));
assert.ok(!operator.includes('vars.CRM_PRODUCTION_POSTHOG_HOST'));

// The reliability release cannot carry an extra migration or hide remote drift.
const shadow = ' Local | Remote | Time\n 20261020090000 | 20261020090000 | t\n 20261021074511 | | t';
assert.equal(verifyTodayLineage(shadow), '20261021074511');
for (const invalid of [
  shadow.replaceAll('20261020090000', '20261019200000'),
  shadow.replace('20261021074511', '20261021080000'),
  shadow + '\n 20261022090000 | | t',
  shadow + '\n | 20261020120000 | t',
  shadow.replace('20261021074511', '20261010170000'),
]) assert.throws(() => verifyTodayLineage(invalid));


// PR #1141: only the exact read-only Coexistence state migration may follow
// the deployed 20261030175000 production head.
const coexistenceTransition = [
  ' Local | Remote | Time',
  ' 20261030175000 | 20261030175000 | t',
  ' 20261101180000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(coexistenceTransition), '20261101180000');
for (const invalid of [
  coexistenceTransition + '\n 20261101181000 | | t',
  coexistenceTransition.replace('20261101180000 | |', '20261101190000 | |'),
  coexistenceTransition.replace('20261030175000 | 20261030175000', '20261030175000 | '),
  coexistenceTransition.replace('20261030175000 | 20261030175000', '20261030174000 | 20261030174000'),
  coexistenceTransition + '\n | 20261101181000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));

// PR #1133 then PR #1140: two single-step releases, in order, with no
// skipped, extra, reordered or unknown migration.
const metaReconciliation = [
  ' Local | Remote | Time',
  ' 20261101180000 | 20261101180000 | t',
  ' 20261102010000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(metaReconciliation), '20261102010000');
const metaFunnel = [
  ' Local | Remote | Time',
  ' 20261101180000 | 20261101180000 | t',
  ' 20261102010000 | 20261102010000 | t',
  ' 20261102011000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(metaFunnel), '20261102011000');
for (const invalid of [
  metaReconciliation + '\n 20261102011000 | | t',
  metaReconciliation.replace('20261102010000 | |', '20261102011000 | |'),
  metaReconciliation.replace('20261101180000 | 20261101180000', '20261101180000 | '),
  metaReconciliation + '\n | 20261102005000 | t',
  metaFunnel.replace('20261102010000 | 20261102010000', '20261102010000 | '),
  metaFunnel + '\n 20261102012000 | | t',
]) assert.throws(() => verifyTodayLineage(invalid));


// Coexistence Option A: only the exact metadata-only once-per-onboarding
// migration is allowed after the actual production head.
const coexistenceSyncTransition = [
  ' Local | Remote | Time',
  ' 20261103010000 | 20261103010000 | t',
  ' 20261103070000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(coexistenceSyncTransition), '20261103070000');
for (const invalid of [
  coexistenceSyncTransition + '\n 20261103080000 | | t',
  coexistenceSyncTransition.replace('20261103070000 | |', '20261103071000 | |'),
  coexistenceSyncTransition.replace('20261103010000 | 20261103010000', '20261103010000 | '),
  coexistenceSyncTransition.replaceAll('20261103010000', '20261102210000'),
  coexistenceSyncTransition + '\n | 20261103090000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));


// Exact release authorization for the preferred-channel lifecycle migration.
const preferredChannel = [
  ' Local | Remote | Time',
  ' 20261105165000 | 20261105165000 | t',
  ' 20261106010000 | 20261106010000 | t',
  ' 20261106090000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(preferredChannel), '20261106090000');
for (const invalid of [
  preferredChannel + '\n 20261106090500 | | t',
  preferredChannel.replace('20261106090000 | |','20261106091000 | |'),
  preferredChannel.replace('20261106010000 | 20261106010000','20261106010000 | '),
  preferredChannel + '\n | 20261106095000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));

// Annual welcome preparation: only the exact additive disabled migration.
const annualWelcome = ' Local | Remote | Time\n 20261106180000 | 20261106180000 | t\n 20261106184619 | | t';
assert.equal(verifyTodayLineage(annualWelcome), '20261106184619');
for (const invalid of [
 annualWelcome + '\n 20261106190000 | | t',
 annualWelcome.replace('20261106184619 | |', '20261106184620 | |'),
 annualWelcome.replaceAll('20261106180000','20261106170000'),
 annualWelcome + '\n | 20261106183000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));

// Staged v2 Meta Utility candidates never replace the active v1 registry.
// Only this single migration can follow the 072200 production head.
const reminderCandidate = [
  ' Local | Remote | Time',
  ' 20261107210000 | 20261107210000 | t',
  ' 20261107220000 | 20261107220000 | t',
  ' 20261107230000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(reminderCandidate), '20261107230000');
for (const invalid of [
  reminderCandidate + '\n 20261107231000 | | t',
  reminderCandidate.replace('20261107230000 | |', '20261107240000 | |'),
  reminderCandidate.replace('20261107220000 | 20261107220000', '20261107220000 | '),
  reminderCandidate + '\n | 20261107250000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));

// Live v2 reminder promotion is permitted only after provider-preapproval
// and one-shot WhatsApp template smoke migration are already deployed.
const approvedReminderActivation = [
  ' Local | Remote | Time',
  ' 20261107230000 | 20261107230000 | t',
  ' 20261107233000 | 20261107233000 | t',
  ' 20261107240000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(approvedReminderActivation), '20261107240000');
for (const invalid of [
  approvedReminderActivation + '\n 20261107241000 | | t',
  approvedReminderActivation.replace('20261107240000 | |', '20261107242000 | |'),
  approvedReminderActivation.replace('20261107233000 | 20261107233000', '20261107233000 | '),
  approvedReminderActivation + '\n | 20261107250000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));


// Consultation v2 Meta candidate is isolated from active v1 deliveries.
const consultationCardCandidate = [
  ' Local | Remote | Time',
  ' 20261107233000 | 20261107233000 | t',
  ' 20261107240000 | 20261107240000 | t',
  ' 20261107250000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(consultationCardCandidate), '20261107250000');
for (const invalid of [
  consultationCardCandidate + '\n 20261107251000 | | t',
  consultationCardCandidate.replace('20261107250000 | |', '20261107252000 | |'),
  consultationCardCandidate.replace('20261107240000 | 20261107240000', '20261107240000 | '),
]) assert.throws(() => verifyTodayLineage(invalid));


// Provider-approved consultation cards may only promote after the candidate.
const consultationCardPromotion = [
  ' Local | Remote | Time',
  ' 20261107240000 | 20261107240000 | t',
  ' 20261107250000 | 20261107250000 | t',
  ' 20261108000000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(consultationCardPromotion), '20261108000000');
for (const invalid of [
  consultationCardPromotion + '\n 20261108001000 | | t',
  consultationCardPromotion.replace('20261108000000 | |', '20261108003000 | |'),
  consultationCardPromotion.replace('20261107250000 | 20261107250000', '20261107250000 | '),
]) assert.throws(() => verifyTodayLineage(invalid));


// Stage first-person v3 consultation with two Meta quick replies, only after
// approved production v2. No zero-evidence activation in clean CI.
const consultV3Candidate = [
  ' Local | Remote | Time',
  ' 20261107250000 | 20261107250000 | t',
  ' 20261108000000 | 20261108000000 | t',
  ' 20261108010000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(consultV3Candidate), '20261108010000');
for (const invalid of [
  consultV3Candidate + '\n 20261108012000 | | t',
  consultV3Candidate.replace('20261108010000 | |', '20261108020000 | |'),
  consultV3Candidate.replace('20261108000000 | 20261108000000', '20261108000000 | '),
]) assert.throws(() => verifyTodayLineage(invalid));


// Kristina's 2026-11-03 notice must be accepted before a booking can persist.
// Only one safe, pre-reviewed consent allowlist migration may be pending.
const kristinaPrivacyRepair = [
  ' Local | Remote | Time',
  ' 20261108000000 | 20261108000000 | t',
  ' 20261108010000 | 20261108010000 | t',
  ' 20261108015000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(kristinaPrivacyRepair), '20261108015000');
for(const invalid of [
  kristinaPrivacyRepair + '\n 20261108020000 | | t',
  kristinaPrivacyRepair.replace('20261108015000 | |','20261108020000 | |'),
  kristinaPrivacyRepair.replace('20261108010000 | 20261108010000','20261108010000 | '),
]) assert.throws(()=>verifyTodayLineage(invalid));

const postSessionFirstPersonTransition = [
  ' Local | Remote | Time',
  ' 20261110095000 | 20261110095000 | t',
  ' 20261110200000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(postSessionFirstPersonTransition), '20261110200000');
for (const invalid of [
  postSessionFirstPersonTransition + '\n 20261110203000 | | t',
  postSessionFirstPersonTransition.replace('20261110200000 | |', '20261110210000 | |'),
  postSessionFirstPersonTransition.replace('20261110095000 | 20261110095000', '20261110095000 | '),
]) assert.throws(() => verifyTodayLineage(invalid));

// First-person messages are the only allowed next production DB change.
const firstPersonOutbound = ' Local | Remote | Time\n 20261111060000 | 20261111060000 | t\n 20261111072000 | | t';
assert.equal(verifyTodayLineage(firstPersonOutbound), '20261111072000');
for (const invalid of [
  firstPersonOutbound + '\n 20261111072100 | | t',
  firstPersonOutbound.replace('20261111072000 | |', '20261111080000 | |'),
  firstPersonOutbound.replace('20261111060000 | 20261111060000', '20261111060000 | '),
]) assert.throws(() => verifyTodayLineage(invalid));

// Meta-approved first-person post-session template cutover, bounded to one migration.
const postSessionV2 = ' Local | Remote | Time\n 20261111072000 | 20261111072000 | t\n 20261111083000 | | t';
assert.equal(verifyTodayLineage(postSessionV2), '20261111083000');
for (const invalid of [
  postSessionV2 + '\n 20261111083500 | | t',
  postSessionV2.replace('20261111083000 | |','20261111090000 | |'),
  postSessionV2.replace('20261111072000 | 20261111072000','20261111072000 | '),
]) assert.throws(() => verifyTodayLineage(invalid));


// Vladimir cash-note release: authorize precisely one additive proposal/email
// migration after the confirmed production head, never an arbitrary new DDL.
const cashBookingTransition=[
  ' Local | Remote | Time',
  ' 20261112133000 | 20261112133000 | t',
  ' 20261112164000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(cashBookingTransition),'20261112164000');
for(const invalid of [
  cashBookingTransition+'\n 20261112165000 | | t',
  cashBookingTransition.replace('20261112164000 | |','20261112165000 | |'),
  cashBookingTransition.replace('20261112133000 | 20261112133000','20261112133000 | '),
  cashBookingTransition+'\n | 20261112163500 | t',
]) assert.throws(()=>verifyTodayLineage(invalid));

// Audit fixes: the refusal migration (#1235) may follow the cash-booking head,
// and the lifecycle retry migration (#1246) may follow only the refusal one.
const refusalTransition = [
  ' Local | Remote | Time',
  ' 20261112164000 | 20261112164000 | t',
  ' 20261112200000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(refusalTransition), '20261112200000');
for (const invalid of [
  refusalTransition + '\n 20261112210000 | | t',
  refusalTransition.replace('20261112200000 | |', '20261112210000 | |'),
  refusalTransition.replace('20261112164000 | 20261112164000', '20261112164000 | '),
  refusalTransition + '\n | 20261112190000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));

const lifecycleRetryTransition = [
  ' Local | Remote | Time',
  ' 20261112164000 | 20261112164000 | t',
  ' 20261112200000 | 20261112200000 | t',
  ' 20261112210000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(lifecycleRetryTransition), '20261112210000');
for (const invalid of [
  lifecycleRetryTransition + '\n 20261112220000 | | t',
  lifecycleRetryTransition.replace('20261112210000 | |', '20261112220000 | |'),
  lifecycleRetryTransition.replace('20261112200000 | 20261112200000', '20261112200000 | '),
  lifecycleRetryTransition + '\n | 20261112205000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));


// Cash v3 cannot skip the separate lifecycle-retry production migration.
const cashV3Transition=[
  ' Local | Remote | Time',
  ' 20261112210000 | 20261112210000 | t',
  ' 20261112220000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(cashV3Transition),'20261112220000');
for(const invalid of [
  cashV3Transition+'\n 20261112230000 | | t',
  cashV3Transition.replace('20261112220000 | |','20261112225000 | |'),
  cashV3Transition.replace('20261112210000 | 20261112210000','20261112210000 | '),
  cashV3Transition+'\n | 20261112215000 | t',
]) assert.throws(()=>verifyTodayLineage(invalid));

// The background Gmail memory migration is the sole approved next step.
const gmailAiCapture = ' Local | Remote | Time\n 20261112220000 | 20261112220000 | t\n 20261113010000 | | t';
assert.equal(verifyTodayLineage(gmailAiCapture), '20261113010000');
for (const invalid of [
  gmailAiCapture + '\n 20261113011000 | | t',
  gmailAiCapture.replace('20261113010000 | |', '20261113011000 | |'),
  gmailAiCapture.replace('20261112220000 | 20261112220000', '20261112220000 | '),
  gmailAiCapture + '\n | 20261113010900 | t',
]) assert.throws(() => verifyTodayLineage(invalid));


// Audit 2026-11-13: exactly one bounded Meta status-race correction may
// follow the latest verified production head. Never include historical SQL.
const metaPreackLineage=[
  ' Local | Remote | Time (UTC)',
  ' 20261113010000 | 20261113010000 | t',
  ' 20261113100000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(metaPreackLineage), '20261113100000');
assert.throws(() => verifyTodayLineage(metaPreackLineage.replace(
  '20261113100000 | |', '20261113100001 | |')));
assert.throws(() => verifyTodayLineage(metaPreackLineage+'\n 20261113100100 | | t'));

// PR #1264 stages only the client-facing 24h v5 candidate; v4 stays live.
// A missing production predecessor, extra migration, or unrecognized name fails.
const clean24hV5=[
  ' Local | Remote | Time (UTC)',
  ' 20261113110000 | 20261113110000 | t',
  ' 20261113120000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(clean24hV5),'20261113120000');
for (const invalid of [
  clean24hV5+'\n 20261113130000 | | t',
  clean24hV5.replace('20261113120000 | |', '20261113120001 | |'),
  clean24hV5.replace('20261113110000 | 20261113110000', '20261113110000 | '),
  clean24hV5+'\n | 20261113130000 | t',
]) assert.throws(()=>verifyTodayLineage(invalid));


// PR #1259 must be applied by itself before the future v5 staging migration.
const oauthOnly = [
  ' Local | Remote | Time (UTC)',
  ' 20261113100000 | 20261113100000 | t',
  ' 20261113110000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(oauthOnly), '20261113110000');
assert.equal(deferredTodayMigration(oauthOnly), null);
const stagedPair = oauthOnly + '\n 20261113120000 | | t';
assert.equal(deferredTodayMigration(stagedPair),
  '20261113120000_whatsapp_reminder_24h_clean_v5.sql');
assert.throws(() => verifyTodayLineage(stagedPair),
  'two pending migrations still fail the ordinary one-migration release gate');
for (const bad of [
  stagedPair + '\n 20261113130000 | | t',
  stagedPair.replace('20261113120000 | |', '20261113120001 | |'),
  stagedPair.replace('20261113110000 | |', '20261113110001 | |'),
  stagedPair.replace('20261113100000 | 20261113100000', '20261113100000 | '),
  stagedPair.replace('20261113100000 | 20261113100000', '20261113100000 | 20261113090000'),
]) assert.throws(() => deferredTodayMigration(bad));
assert.equal(deferredTodayMigration(clean24hV5), null);
assert.throws(() => verifyTodayLineage(oauthOnly.replace(
  '20261113110000 | |', '20261113120000 | |')),
  'v5 cannot skip the prior OAuth migration');

// 17 Nov: #1304 and #1303 merged before either was released. Defer only the
// inert healing candidate, so 160000 goes out alone; nothing else qualifies.
const slotAndHealing = [
  ' Local | Remote | Time (UTC)',
  ' 20261116150000 | 20261116150000 | t',
  ' 20261116160000 | | t',
  ' 20261116170000 | | t',
].join('\n');
assert.equal(deferredTodayMigration(slotAndHealing),
  '20261116170000_healing_check_whatsapp_candidate.sql');
assert.throws(() => verifyTodayLineage(slotAndHealing),
  'two pending migrations still fail the ordinary one-migration release gate');
assert.equal(verifyTodayLineage(slotAndHealing.replace('\n 20261116170000 | | t', '')), '20261116160000');
for (const bad of [
  slotAndHealing + '\n 20261116180000 | | t',
  slotAndHealing.replace('20261116170000 | |', '20261116170001 | |'),
  slotAndHealing.replace('20261116160000 | |', '20261116160001 | |'),
  slotAndHealing.replace('20261116150000 | 20261116150000', '20261116150000 | '),
  slotAndHealing.replace('20261116150000 | 20261116150000', '20261116150000 | 20261116113000'),
]) assert.throws(() => deferredTodayMigration(bad));

// A personal-conversation notice clean-up is permitted only after production
// confirms every previously applied (including remote-reconciled) migration.
const personalNoticeLineage = [
  ' Local | Remote | Time (UTC)',
  ' 20261113155317 | 20261113155317 | t',
  ' 20261113170000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(personalNoticeLineage), '20261113170000');
assert.equal(deferredTodayMigration(personalNoticeLineage), null);
for (const invalid of [
  personalNoticeLineage.replace('20261113170000 | |', '20261113170001 | |'),
  personalNoticeLineage.replace('20261113155317 | 20261113155317', '20261113155317 | '),
  personalNoticeLineage + '\n 20261113170100 | | t',
]) assert.throws(() => verifyTodayLineage(invalid));

// Both gate helpers and immutable migration files must remain inside release.
const dbReleaseWorkflow = readFileSync('.github/workflows/deploy-private-production-database.yml','utf8');
for (const guard of [
  'stage-today-db-release.mjs --stage',
  'stage-today-db-release.mjs --restore',
  'check-production-migration-ledger.mjs',
  'verify-today-db-release.mjs',
  'supabase db push --dry-run',
]) assert.ok(dbReleaseWorkflow.includes(guard), guard);


// The reply-overdue cleanup cannot run before the separately reviewed OAuth
// and WhatsApp v5 staging migrations have actually reached production.
const dismissReplyTransition = [
  ' Local | Remote | Time (UTC)',
  ' 20261113120000 | 20261113120000 | t',
  ' 20261113130000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(dismissReplyTransition), '20261113130000');
assert.equal(deferredTodayMigration(dismissReplyTransition), null);
for (const bad of [
  dismissReplyTransition.replace('20261113130000 | |', '20261113130001 | |'),
  dismissReplyTransition.replace('20261113120000 | 20261113120000', '20261113120000 | '),
  dismissReplyTransition + '\n 20261113140000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
assert.throws(() => deferredTodayMigration(dismissReplyTransition + '\n 20261113140000 | | t'));

// Visit outcomes: one additive migration after the recovered 13 Nov head.
const visitOutcomes = [
  ' Local | Remote | Time (UTC)',
  ' 20261113153028 | 20261113153028 | t',
  ' 20261113155152 | 20261113155152 | t',
  ' 20261113155317 | 20261113155317 | t',
  ' 20261113170000 | 20261113170000 | t',
  ' 20261113180000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(visitOutcomes), '20261113180000');
assert.equal(deferredTodayMigration(visitOutcomes), null);
for (const bad of [
  visitOutcomes.replace('20261113170000 | 20261113170000', '20261113170000 | '),
  visitOutcomes + '\n 20261113190000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));

// Visit outcomes, grouped deposits: one read-only function after the live head
// (the gated 72h activation guard, 20261114210000).
const groupedDeposit = [
  ' Local | Remote | Time (UTC)',
  ' 20261114210000 | 20261114210000 | t',
  ' 20261114220000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(groupedDeposit), '20261114220000');
assert.equal(deferredTodayMigration(groupedDeposit), null);
for (const bad of [
  groupedDeposit.replace('20261114220000 | |', '20261114220001 | |'),
  groupedDeposit + '\n 20261114230000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Resilience: CRM agent quota deferral, one migration after the GPT
// consultation outcome (20261115110000).
const agentQuotaDeferral = [
  ' Local | Remote | Time (UTC)',
  ' 20261115110000 | 20261115110000 | t',
  ' 20261115120000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(agentQuotaDeferral), '20261115120000');
assert.equal(deferredTodayMigration(agentQuotaDeferral), null);
for (const bad of [
  agentQuotaDeferral.replace('20261115120000 | |', '20261115120001 | |'),
  agentQuotaDeferral.replace('20261115110000 | 20261115110000', '20261115110000 | '),
  agentQuotaDeferral + '\n 20261115130000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Resilience: stale lifecycle jobs withdrawn, one migration after the
// Today enquiry fact conflicts (20261115193915).
const staleLifecycleJobs = [
  ' Local | Remote | Time (UTC)',
  ' 20261115193915 | 20261115193915 | t',
  ' 20261115200000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(staleLifecycleJobs), '20261115200000');
assert.equal(deferredTodayMigration(staleLifecycleJobs), null);
for (const bad of [
  staleLifecycleJobs.replace('20261115200000 | |', '20261115200001 | |'),
  staleLifecycleJobs.replace('20261115193915 | 20261115193915', '20261115193915 | '),
  staleLifecycleJobs + '\n 20261115210000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// GPT plugin booked outcome for a finished confirmed consultation, one
// migration after the stale lifecycle jobs withdrawal (20261115200000).
const gptBookedFinishedConsultation = [
  ' Local | Remote | Time (UTC)',
  ' 20261115200000 | 20261115200000 | t',
  ' 20261115203000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(gptBookedFinishedConsultation), '20261115203000');
assert.equal(deferredTodayMigration(gptBookedFinishedConsultation), null);
for (const bad of [
  gptBookedFinishedConsultation.replace('20261115203000 | |', '20261115203001 | |'),
  gptBookedFinishedConsultation.replace('20261115200000 | 20261115200000', '20261115200000 | '),
  gptBookedFinishedConsultation + '\n 20261115210000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Today next-session-missing pulse kind, one migration after the GPT
// booked-outcome fix (20261115203000).
const todayNextSessionMissing = [
  ' Local | Remote | Time (UTC)',
  ' 20261115203000 | 20261115203000 | t',
  ' 20261116113000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(todayNextSessionMissing), '20261116113000');
assert.equal(deferredTodayMigration(todayNextSessionMissing), null);
for (const bad of [
  todayNextSessionMissing.replace('20261116113000 | |', '20261116113001 | |'),
  todayNextSessionMissing.replace('20261115203000 | 20261115203000', '20261115203000 | '),
  todayNextSessionMissing + '\n 20261116120000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Fill a cancelled slot, one read-only migration after the Today next-session-missing
// pulse kind (20261116113000).
const cancelledSlotCandidates = [
  ' Local | Remote | Time (UTC)',
  ' 20261116113000 | 20261116113000 | t',
  ' 20261116150000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(cancelledSlotCandidates), '20261116150000');
assert.equal(deferredTodayMigration(cancelledSlotCandidates), null);
for (const bad of [
  cancelledSlotCandidates.replace('20261116150000 | |', '20261116150001 | |'),
  cancelledSlotCandidates.replace('20261116113000 | 20261116113000', '20261116113000 | '),
  cancelledSlotCandidates + '\n 20261116160000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Fill a cancelled slot stage 3, one GPT read wrapper after stage 1.
const gptCancelledSlotCandidates = [
  ' Local | Remote | Time (UTC)',
  ' 20261116150000 | 20261116150000 | t',
  ' 20261116160000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(gptCancelledSlotCandidates), '20261116160000');
assert.equal(deferredTodayMigration(gptCancelledSlotCandidates), null);
for (const bad of [
  gptCancelledSlotCandidates.replace('20261116160000 | |', '20261116160001 | |'),
  gptCancelledSlotCandidates.replace('20261116150000 | 20261116150000', '20261116150000 | '),
  gptCancelledSlotCandidates + '\n 20261116170000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Healing question Meta candidate, one migration after the GPT cancelled-slot
// wrapper (20261116160000).
const healingCheckCandidate = [
  ' Local | Remote | Time (UTC)',
  ' 20261116160000 | 20261116160000 | t',
  ' 20261116170000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(healingCheckCandidate), '20261116170000');
assert.equal(deferredTodayMigration(healingCheckCandidate), null);
for (const bad of [
  healingCheckCandidate.replace('20261116170000 | |', '20261116170001 | |'),
  healingCheckCandidate.replace('20261116160000 | 20261116160000', '20261116160000 | '),
  healingCheckCandidate + '\n 20261116180000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Function body reconciliation follows the healing question Meta candidate.
const functionBodyReconcile = [
  ' Local | Remote | Time (UTC)',
  ' 20261116170000 | 20261116170000 | t',
  ' 20261117100000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(functionBodyReconcile), '20261117100000');
assert.equal(deferredTodayMigration(functionBodyReconcile), null);
for (const bad of [
  functionBodyReconcile.replace('20261117100000 | |', '20261117100001 | |'),
  functionBodyReconcile.replace('20261116170000 | 20261116170000', '20261116170000 | '),
  functionBodyReconcile + '\n 20261117110000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Review request suggestions follow the function body reconciliation.
const reviewRequestSuggestions = [
  ' Local | Remote | Time (UTC)',
  ' 20261117100000 | 20261117100000 | t',
  ' 20261118230000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(reviewRequestSuggestions), '20261118230000');
assert.equal(deferredTodayMigration(reviewRequestSuggestions), null);
for (const bad of [
  reviewRequestSuggestions.replace('20261118230000 | |', '20261118230001 | |'),
  reviewRequestSuggestions.replace('20261117100000 | 20261117100000', '20261117100000 | '),
  reviewRequestSuggestions + '\n 20261118240000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));
// Two pending migrations at once is not a single approved step.
assert.throws(() => verifyTodayLineage([
  ' Local | Remote | Time (UTC)',
  ' 20261115121000 | 20261115121000 | t',
  ' 20261115193915 | | t',
  ' 20261115200000 | | t',
].join('\n')));
// Candidate-only cash note may follow the verified Phase 4 migration head.
// The release gate still rejects an extra migration or an unexpected predecessor.
const reminder72CashCandidate=[
  ' Local | Remote | Time (UTC)',
  ' 20261114090000 | 20261114090000 | t',
  ' 20261114200000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(reminder72CashCandidate),'20261114200000');
assert.equal(deferredTodayMigration(reminder72CashCandidate),null);
for (const invalid of [
  reminder72CashCandidate+'\n 20261114210000 | | t',
  reminder72CashCandidate.replace('20261114200000 | |','20261114210000 | |'),
  reminder72CashCandidate.replace('20261114090000 | 20261114090000','20261114090000 | '),
  reminder72CashCandidate+'\n | 20261114190000 | t',
]) assert.throws(()=>verifyTodayLineage(invalid));

// Live candidate migration must precede the inert operator-only activation
// function and expanded sender allowlist; no skipped or extra schema versions.
const reminder72V5Activation=[
  ' Local | Remote | Time (UTC)',
  ' 20261114200000 | 20261114200000 | t',
  ' 20261114210000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(reminder72V5Activation),'20261114210000');
assert.equal(deferredTodayMigration(reminder72V5Activation),null);
for (const invalid of [
  reminder72V5Activation+'\n 20261114220000 | | t',
  reminder72V5Activation.replace('20261114210000 | |','20261114210001 | |'),
  reminder72V5Activation.replace('20261114200000 | 20261114200000','20261114200000 | '),
]) assert.throws(()=>verifyTodayLineage(invalid));

// Consultation-only GPT outcome read can be released as the sole next migration.
const consultationOutcomeAccess = [
  ' Local | Remote | Time (UTC)',
  ' 20261115120000 | 20261115120000 | t',
  ' 20261115121000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(consultationOutcomeAccess), '20261115121000');
assert.equal(deferredTodayMigration(consultationOutcomeAccess), null);
assert.throws(() => verifyTodayLineage(consultationOutcomeAccess + '\n 20261115130000 | | t'));

const enquiryFactConflicts = [
  ' Local | Remote | Time (UTC)',
  ' 20261115121000 | 20261115121000 | t',
  ' 20261115193915 | | t',
].join('\n');
assert.equal(verifyTodayLineage(enquiryFactConflicts), '20261115193915');
assert.equal(deferredTodayMigration(enquiryFactConflicts), null);
assert.throws(() => verifyTodayLineage(enquiryFactConflicts.replace(
  '20261115121000 | 20261115121000', '20261115121000 | '
)));
assert.throws(() => verifyTodayLineage(enquiryFactConflicts + '\n 20261115200000 | | t'));

const explicitReplyClosings = [
  ' Local | Remote | Time (UTC)',
  ' 20261118230000 | 20261118230000 | t',
  ' 20261119090000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(explicitReplyClosings), '20261119090000');
assert.equal(deferredTodayMigration(explicitReplyClosings), null);
assert.throws(() => verifyTodayLineage(explicitReplyClosings + '\n 20261119090100 | | t'));
// Reply draft context follows the explicit conversation closings.
const replyDraftContext = [
  ' Local | Remote | Time (UTC)',
  ' 20261119090000 | 20261119090000 | t',
  ' 20261119100000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(replyDraftContext), '20261119100000');
assert.equal(deferredTodayMigration(replyDraftContext), null);
for (const bad of [
  replyDraftContext.replace('20261119100000 | |', '20261119100001 | |'),
  replyDraftContext.replace('20261119090000 | 20261119090000', '20261119090000 | '),
  replyDraftContext + '\n 20261119110000 | | t',
]) assert.throws(() => verifyTodayLineage(bad));

const sendHealingQuestion = [
  ' Local | Remote | Time (UTC)',
  ' 20261119100000 | 20261119100000 | t',
  ' 20261119120000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(sendHealingQuestion), '20261119120000');
assert.equal(deferredTodayMigration(sendHealingQuestion), null);
assert.throws(() => verifyTodayLineage(sendHealingQuestion + '\n 20261119120100 | | t'));

const reviewFollowups = [
  ' Local | Remote | Time (UTC)',
  ' 20261119120000 | 20261119120000 | t',
  ' 20261119130000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(reviewFollowups), '20261119130000');
assert.equal(deferredTodayMigration(reviewFollowups), null);
assert.throws(() => verifyTodayLineage(reviewFollowups + '\n 20261119130100 | | t'));

// Never apply the wake migration before the in-flight review-channel release.
const wakeLineage = ' Local | Remote | Time\n 20261125204000 | 20261125204000 | t\n 20261125210000 | | t';
assert.equal(verifyTodayLineage(wakeLineage),'20261125210000');
assert.throws(()=>verifyTodayLineage(wakeLineage.replaceAll('20261125204000','20261123011000')));
assert.throws(()=>verifyTodayLineage(wakeLineage+'\n 20261125210001 | | t'));
assert.equal(deferredTodayMigration(wakeLineage),null);

// Booking calculator and detailed image body zones are one atomic release.
const calculatorRelease = ' Local | Remote | Time\n 20261125210000 | 20261125210000 | t\n 20261125213000 | | t';
assert.equal(verifyTodayLineage(calculatorRelease), '20261125213000');
assert.equal(deferredTodayMigration(calculatorRelease), null);
for (const invalid of [calculatorRelease+'\n 20261125213100 | | t', calculatorRelease.replace('20261125213000 | |','20261125213100 | |'), calculatorRelease.replaceAll('20261125210000','20261125204000'), calculatorRelease+'\n | 20261125212000 | t']) assert.throws(()=>verifyTodayLineage(invalid));
 
// PR #1339: the actual work hours migration is the sole next permitted step.
// Keep the reviewed consultation venue migration as the required predecessor.
const actualHoursRelease = [
  ' Local | Remote | Time (UTC)',
  ' 20261125213000 | 20261125213000 | t',
  ' 20261125215000 | 20261125215000 | t',
  ' 20261126233317 | | t',
].join('\n');
assert.equal(verifyTodayLineage(actualHoursRelease), '20261126233317');
assert.equal(deferredTodayMigration(actualHoursRelease), null);
for (const invalid of [
  actualHoursRelease.replace('20261126233317 | |', '20261126233318 | |'),
  actualHoursRelease.replace('20261125215000 | 20261125215000', '20261125215000 | '),
  actualHoursRelease + '\n 20261126233318 | | t',
  actualHoursRelease + '\n | 20261126233316 | t',
  actualHoursRelease.replace('20261126233317 | |', '20261126233317 | 20261126233317 |'),
]) {
  assert.throws(() => verifyTodayLineage(invalid));
  assert.throws(() => deferredTodayMigration(invalid));
}

// Release the two lead-magnet migrations in separate guarded steps.
const lmBase = ' Local | Remote | Time\n 20261126233317 | 20261126233317 | t';
const lmFirst = lmBase+'\n 20261127200000 | | t';
const lmBoth = lmFirst+'\n 20261127200100 | | t';
const lmSecond = lmBase+'\n 20261127200000 | 20261127200000 | t\n 20261127200100 | | t';
assert.equal(verifyTodayLineage(lmFirst), '20261127200000');
assert.equal(deferredTodayMigration(lmBoth), '20261127200100_lead_magnet_reporting.sql');
assert.throws(()=>verifyTodayLineage(lmBoth));
assert.equal(verifyTodayLineage(lmSecond), '20261127200100');
assert.equal(deferredTodayMigration(lmSecond), null);
for (const bad of [lmBoth+'\n 20261127200200 | | t',lmBoth.replace('20261127200100 | |','20261127200101 | |'),lmSecond.replace('20261127200000 | 20261127200000','20261127200000 | ')+'\n 20261127200200 | | t']) assert.throws(()=>deferredTodayMigration(bad));

// Only the reviewed first-outbound echo migration may follow live reporting.
const firstWhatsAppEchoTransition = [
  ' Local | Remote | Time',
  ' 20261127200100 | 20261127200100 | t',
  ' 20261128081500 | | t',
].join('\n');
assert.equal(verifyTodayLineage(firstWhatsAppEchoTransition), '20261128081500');
assert.equal(deferredTodayMigration(firstWhatsAppEchoTransition), null);
for (const invalid of [
  firstWhatsAppEchoTransition.replace('20261128081500 | |', '20261128081501 | |'),
  firstWhatsAppEchoTransition + '\n 20261128081600 | | t',
  firstWhatsAppEchoTransition.replace('20261127200100 | 20261127200100', '20261127200100 | '),
  firstWhatsAppEchoTransition + '\n | 20261128090000 | t',
]) assert.throws(() => verifyTodayLineage(invalid));


 // Clean proposals must follow the deployed qualified-lead migration.
 const cleanCopyTransition = [
   ' Local | Remote | Time',
   ' 20261128194714 | 20261128194714 | t',
   ' 20261128230000 | 20261128230000 | t',
   ' 20261129103500 | | t',
 ].join('\n');
 assert.equal(verifyTodayLineage(cleanCopyTransition), '20261129103500');
 assert.equal(deferredTodayMigration(cleanCopyTransition), null);
 assert.throws(()=>verifyTodayLineage(cleanCopyTransition.replace('20261128230000 | 20261128230000','20261128230000 | ')));
 assert.throws(()=>verifyTodayLineage(cleanCopyTransition+'\n 20261129103600 | | t'));

// Clean activation cannot skip the candidate staging migration.
const cleanActivationTransition = [
  ' Local | Remote | Time',
  ' 20261128230000 | 20261128230000 | t',
  ' 20261129103500 | 20261129103500 | t',
  ' 20261129230000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(cleanActivationTransition),'20261129230000');
assert.equal(deferredTodayMigration(cleanActivationTransition),null);
assert.throws(()=>verifyTodayLineage(cleanActivationTransition.replace('20261129103500 | 20261129103500','20261129103500 | ')));
assert.throws(()=>verifyTodayLineage(cleanActivationTransition+'\n 20261129230001 | | t'));

const manualWakeTransition = [
  ' Local | Remote | Time',
  ' 20261129103500 | 20261129103500 | t',
  ' 20261129230000 | 20261129230000 | t',
  ' 20261130100000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(manualWakeTransition),'20261130100000');
assert.equal(deferredTodayMigration(manualWakeTransition),null);
assert.throws(()=>verifyTodayLineage(manualWakeTransition.replace('20261129230000 | 20261129230000','20261129230000 | ')));
assert.throws(()=>verifyTodayLineage(manualWakeTransition+'\n 20261130100100 | | t'));

const factBatchTransition = [
  ' Local | Remote | Time',
  ' 20261129230000 | 20261129230000 | t',
  ' 20261130100000 | 20261130100000 | t',
  ' 20261130201429 | | t',
].join('\n');
assert.equal(verifyTodayLineage(factBatchTransition), '20261130201429');
assert.equal(deferredTodayMigration(factBatchTransition), null);
for (const bad of [
  factBatchTransition.replace('20261130100000 | 20261130100000','20261130100000 | '),
  factBatchTransition.replace('20261130201429 | |','20261130201430 | |'),
  factBatchTransition+'\n 20261130201430 | | t',
  factBatchTransition+'\n | 20261130150000 | t',
  factBatchTransition.replace('20261130201429 | |','20261130201429 | 20261130201429 |'),
]) {
  assert.throws(()=>verifyTodayLineage(bad));
  assert.throws(()=>deferredTodayMigration(bad));
}

// The outage notification function must follow the already-live ad report.
const marketingOutageTransition=[
  ' Local | Remote | Time',
  ' 20261203110500 | 20261203110500 | t',
  ' 20261204105200 | 20261204105200 | t',
  ' 20261204111400 | | t',
].join('\n');
assert.equal(verifyTodayLineage(marketingOutageTransition),'20261204111400');
assert.equal(deferredTodayMigration(marketingOutageTransition),null);
for(const invalid of [
  marketingOutageTransition.replace('20261204105200 | 20261204105200','20261204105200 | '),
  marketingOutageTransition.replace('20261204111400 | |','20261204111401 | |'),
  marketingOutageTransition+'\n 20261204111500 | | t',
  marketingOutageTransition+'\n | 20261204105300 | t',
  marketingOutageTransition.replace('20261204111400 | |','20261204111400 | 20261204111400 |'),
]){
  assert.throws(()=>verifyTodayLineage(invalid));
  assert.throws(()=>deferredTodayMigration(invalid));
}

// Messages media follows the live marketing outage alerts, exactly one migration.
const communicationMediaTransition=[
  ' Local | Remote | Time',
  ' 20261204105200 | 20261204105200 | t',
  ' 20261204111400 | 20261204111400 | t',
  ' 20261204160000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(communicationMediaTransition),'20261204160000');
assert.equal(deferredTodayMigration(communicationMediaTransition),null);
for(const invalid of [
  communicationMediaTransition.replace('20261204111400 | 20261204111400','20261204111400 | '),
  communicationMediaTransition.replace('20261204160000 | |','20261204160001 | |'),
  communicationMediaTransition+'\n 20261204160100 | | t',
  communicationMediaTransition+'\n | 20261204111500 | t',
  communicationMediaTransition.replace('20261204160000 | |','20261204160000 | 20261204160000 |'),
]){
  assert.throws(()=>verifyTodayLineage(invalid));
  assert.throws(()=>deferredTodayMigration(invalid));
}

const bookingCardFastPathTransition = [
  ' Local | Remote | Time',
  ' 20261202235000 | 20261202235000 | t',
  ' 20261202235900 | 20261202235900 | t',
  ' 20261203003023 | | t',
].join('\n');
assert.equal(verifyTodayLineage(bookingCardFastPathTransition), '20261203003023');
assert.equal(deferredTodayMigration(bookingCardFastPathTransition), null);
for (const invalid of [
  bookingCardFastPathTransition.replace('20261202235900 | 20261202235900','20261202235900 | '),
  bookingCardFastPathTransition.replace('20261203003023 | |','20261203003024 | |'),
  bookingCardFastPathTransition+'\n 20261203003024 | | t',
  bookingCardFastPathTransition+'\n | 20261203000000 | t',
  bookingCardFastPathTransition.replace('20261203003023 | |','20261203003023 | 20261203003023 |'),
]) {
  assert.throws(()=>verifyTodayLineage(invalid));
  assert.throws(()=>deferredTodayMigration(invalid));
}

const marketingAdReportTransition=[
  ' Local | Remote | Time',
  ' 20261203110500 | 20261203110500 | t',
  ' 20261204105200 | | t',
].join('\n');
assert.equal(verifyTodayLineage(marketingAdReportTransition),'20261204105200');
assert.equal(deferredTodayMigration(marketingAdReportTransition),null);
for (const invalid of [
  marketingAdReportTransition.replaceAll('20261203110500','20261203110400'),
  marketingAdReportTransition.replace('20261204105200 | |','20261204105201 | |'),
  marketingAdReportTransition+'\n 20261204111400 | | t',
  marketingAdReportTransition+'\n | 20261203120000 | t',
  marketingAdReportTransition.replace('20261204105200 | |','20261204105200 | 20261204105200 |'),
]) {
  assert.throws(()=>verifyTodayLineage(invalid));
  assert.throws(()=>deferredTodayMigration(invalid));
}

// PR #1492: admit exactly one attendance reply migration after live media.
const attendanceReplyTransition = [
  ' Local | Remote | Time',
  ' 20261204111400 | 20261204111400 | t',
  ' 20261204160000 | 20261204160000 | t',
  ' 20261204234500 | | t',
].join('\n');
assert.equal(verifyTodayLineage(attendanceReplyTransition), '20261204234500');
assert.equal(deferredTodayMigration(attendanceReplyTransition), null);
for (const invalid of [
  attendanceReplyTransition.replace('20261204160000 | 20261204160000','20261204160000 | '),
  attendanceReplyTransition.replace('20261204234500 | |','20261204234501 | |'),
  attendanceReplyTransition+'\n 20261204234501 | | t',
  attendanceReplyTransition+'\n | 20261204170000 | t',
  attendanceReplyTransition.replace('20261204234500 | |','20261204234500 | 20261204234500 |'),
]) {
  assert.throws(()=>verifyTodayLineage(invalid));
  assert.throws(()=>deferredTodayMigration(invalid));
}

// PR #1499: exactly one additive history migration; no deferred bypass.
const creativeObservationTransition = [
  ' Local | Remote | Time',
  ' 20261204160000 | 20261204160000 | t',
  ' 20261204234500 | 20261204234500 | t',
  ' 20261205013000 | | t',
].join('\n');
assert.equal(verifyTodayLineage(creativeObservationTransition), '20261205013000');
assert.equal(deferredTodayMigration(creativeObservationTransition), null);
for (const invalid of [
  creativeObservationTransition.replace('20261204234500 | 20261204234500','20261204234500 | '),
  creativeObservationTransition.replace('20261205013000 | |','20261205013001 | |'),
  creativeObservationTransition+'\n 20261205013001 | | t',
  creativeObservationTransition+'\n | 20261204234600 | t',
  creativeObservationTransition.replace('20261205013000 | |','20261205013000 | 20261205013000 |'),
]) {
  assert.throws(()=>verifyTodayLineage(invalid));
  assert.throws(()=>deferredTodayMigration(invalid));
}

// PR #1509: exactly one read-only filtered activity function, no deferred bypass.
const filteredActivityTransition = [
  ' Local | Remote | Time',
  ' 20261204234500 | 20261204234500 | t',
  ' 20261205013000 | 20261205013000 | t',
  ' 20261205230516 | | t',
].join('\n');
assert.equal(verifyTodayLineage(filteredActivityTransition), '20261205230516');
assert.equal(deferredTodayMigration(filteredActivityTransition), null);
for (const invalid of [
  filteredActivityTransition.replace('20261205013000 | 20261205013000','20261205013000 | '),
  filteredActivityTransition.replace('20261205230516 | |','20261205230517 | |'),
  filteredActivityTransition+'\n 20261205230517 | | t',
  filteredActivityTransition+'\n | 20261205013001 | t',
  filteredActivityTransition.replace('20261205230516 | |','20261205230516 | 20261205230516 |'),
]) {
  assert.throws(()=>verifyTodayLineage(invalid));
  assert.throws(()=>deferredTodayMigration(invalid));
}


// PR #1573: the database-only release source contains exactly the first
// dormant inbound migration. Its exact predecessor is the verified CRM ledger.
{
  const pending = '20261206230935';
  const files = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map((file) => file.split('_', 1)[0]).sort()
    .filter((version) => version < pending);
  assert.equal(predecessor.length, 452);
  assert.equal(predecessor.at(-1), '20261206190040');
  assert.equal(createHash('md5').update(predecessor.join(',')).digest('hex'),
    '915921c050f8a5f7cef86ab1e2621e1d');
  const ledger = predecessor.map((version) => ` ${version} | ${version} | t`).join('\n');
  const first = ledger + `\n ${pending} | | t`;
  assert.equal(verifyTodayLineage(first), pending);
  assert.equal(deferredTodayMigration(first), null);
  assert.deepEqual(compareProductionMigrationLedger(first, files).pending, [pending]);
  for (const next of ['20261207013003', '20261209220000', '20261210212758']) {
    assert.throws(() => verifyTodayLineage(first + `\n ${next} | | t`));
    assert.throws(() => deferredTodayMigration(first + `\n ${next} | | t`));
    assert.throws(() => verifyTodayLineage(ledger + `\n ${next} | | t`));
  }
  assert.throws(() => verifyTodayLineage(first.replace(`${pending} | |`, `${pending} | ${pending} |`)));
  assert.throws(() => compareProductionMigrationLedger(first.replace('0001 | 0001', '0001 |'), files));
}

// PR #1610: require the complete live prefix and exactly one long-text migration.
{
  const pending = '20261212212806';
  const files = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map((file) => file.split('_', 1)[0]).sort()
    .filter((version) => version < pending);
  assert.equal(predecessor.length, 453);
  assert.equal(predecessor.at(-1), '20261206230935');
  assert.equal(createHash('md5').update(predecessor.join(',')).digest('hex'),
    '7d7ff5640f533210841ec73f0ccb0870');
  const ledger = predecessor.map((version) => ` ${version} | ${version} | t`).join('\n');
  const first = ledger + `\n ${pending} | | t`;
  assert.equal(verifyTodayLineage(first), pending);
  assert.equal(deferredTodayMigration(first), null);
  assert.deepEqual(compareProductionMigrationLedger(first, files).pending, [pending]);
  for (const next of ['20261207013003', '20261209220000', '20261212212807']) {
    assert.throws(() => verifyTodayLineage(first + `\n ${next} | | t`));
    assert.throws(() => deferredTodayMigration(first + `\n ${next} | | t`));
    assert.throws(() => verifyTodayLineage(ledger + `\n ${next} | | t`));
  }
  assert.throws(() => verifyTodayLineage(first.replace(`${pending} | |`, `${pending} | ${pending} |`)));
  assert.throws(() => compareProductionMigrationLedger(first.replace('0001 | 0001', '0001 |'), files));
}

// PR #1573: admit recovery only after the complete WhatsApp prefix.
{
  const pending = '20261212213006';
  const files = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map((file) => file.split('_', 1)[0]).sort()
    .filter((version) => version < pending);
  assert.equal(predecessor.length, 454);
  assert.equal(predecessor.at(-1), '20261212212806');
  assert.equal(createHash('md5').update(predecessor.join(',')).digest('hex'),
    'b7c5ca160f1d65772736f92a63b62f29');
  const ledger = predecessor.map((version) => ` ${version} | ${version} | t`).join('\n');
  const first = ledger + `\n ${pending} | | t`;
  assert.equal(verifyTodayLineage(first), pending);
  assert.equal(deferredTodayMigration(first), null);
  assert.deepEqual(compareProductionMigrationLedger(first, files).pending, [pending]);
  for (const next of ['20261207013003', '20261209220000', '20261212213008']) {
    assert.throws(() => verifyTodayLineage(first + `\n ${next} | | t`));
    assert.throws(() => deferredTodayMigration(first + `\n ${next} | | t`));
    assert.throws(() => verifyTodayLineage(ledger + `\n ${next} | | t`));
  }
  assert.throws(() => verifyTodayLineage(first.replace(`${pending} | |`, `${pending} | ${pending} |`)));
  assert.throws(() => compareProductionMigrationLedger(first.replace('0001 | 0001', '0001 |'), files));
}

// PR #1573: admit delivery only after the recovery prefix.
{
  const pending = '20261212213008';
  const files = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map((file) => file.split('_', 1)[0]).sort()
    .filter((version) => version < pending);
  assert.equal(predecessor.length, 455);
  assert.equal(predecessor.at(-1), '20261212213006');
  assert.equal(createHash('md5').update(predecessor.join(',')).digest('hex'),
    '09cb5449659c148b1f362646f5a975bd');
  const ledger = predecessor.map((version) => ` ${version} | ${version} | t`).join('\n');
  const first = ledger + `\n ${pending} | | t`;
  assert.equal(verifyTodayLineage(first), pending);
  assert.equal(deferredTodayMigration(first), null);
  assert.deepEqual(compareProductionMigrationLedger(first, files).pending, [pending]);
  for (const next of ['20261207013003', '20261209220000', '20261212213009']) {
    assert.throws(() => verifyTodayLineage(first + `\n ${next} | | t`));
    assert.throws(() => deferredTodayMigration(first + `\n ${next} | | t`));
    assert.throws(() => verifyTodayLineage(ledger + `\n ${next} | | t`));
  }
  assert.throws(() => verifyTodayLineage(first.replace(`${pending} | |`, `${pending} | ${pending} |`)));
  assert.throws(() => compareProductionMigrationLedger(first.replace('0001 | 0001', '0001 |'), files));
}

// PR #1573: admit paging only after the private delivery prefix.
{
  const pending = '20261212213009';
  const files = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map((file) => file.split('_', 1)[0]).sort()
    .filter((version) => version < pending);
  assert.equal(predecessor.length, 456);
  assert.equal(predecessor.at(-1), '20261212213008');
  assert.equal(createHash('md5').update(predecessor.join(',')).digest('hex'),
    '4b00112b7c0c1e18aaabb758f80536b6');
  const ledger = predecessor.map((version) => ` ${version} | ${version} | t`).join('\n');
  const first = ledger + `\n ${pending} | | t`;
  assert.equal(verifyTodayLineage(first), pending);
  assert.equal(deferredTodayMigration(first), null);
  assert.deepEqual(compareProductionMigrationLedger(first, files).pending, [pending]);
  for (const next of ['20261207013003', '20261209220000', '20261212213011']) {
    assert.throws(() => verifyTodayLineage(first + `\n ${next} | | t`));
    assert.throws(() => deferredTodayMigration(first + `\n ${next} | | t`));
    assert.throws(() => verifyTodayLineage(ledger + `\n ${next} | | t`));
  }
  assert.throws(() => verifyTodayLineage(first.replace(`${pending} | |`, `${pending} | ${pending} |`)));
  assert.throws(() => compareProductionMigrationLedger(first.replace('0001 | 0001', '0001 |'), files));
}

// PR #1573: admit suggestions only after the paging prefix.
{
  const pending = '20261212213011';
  const files = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map((file) => file.split('_', 1)[0]).sort()
    .filter((version) => version < pending);
  assert.equal(predecessor.length, 457);
  assert.equal(predecessor.at(-1), '20261212213009');
  assert.equal(createHash('md5').update(predecessor.join(',')).digest('hex'),
    '543fb3175aa4bb19d46f20038afa1db1');
  const ledger = predecessor.map((version) => ` ${version} | ${version} | t`).join('\n');
  const first = ledger + `\n ${pending} | | t`;
  assert.equal(verifyTodayLineage(first), pending);
  assert.equal(deferredTodayMigration(first), null);
  assert.deepEqual(compareProductionMigrationLedger(first, files).pending, [pending]);
  for (const next of ['20261207013003', '20261209220000', '20261212213013']) {
    assert.throws(() => verifyTodayLineage(first + `\n ${next} | | t`));
    assert.throws(() => deferredTodayMigration(first + `\n ${next} | | t`));
    assert.throws(() => verifyTodayLineage(ledger + `\n ${next} | | t`));
  }
  assert.throws(() => verifyTodayLineage(first.replace(`${pending} | |`, `${pending} | ${pending} |`)));
  assert.throws(() => compareProductionMigrationLedger(first.replace('0001 | 0001', '0001 |'), files));
}

// PR #1588: only optional operator email after the full suggestions prefix.
{
  const pending = '20261212213013';
  const files = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map((file) => file.split('_', 1)[0]).sort()
    .filter((version) => version < pending);
  assert.equal(predecessor.length, 458);
  assert.equal(predecessor.at(-1), '20261212213011');
  assert.equal(createHash('md5').update(predecessor.join(',')).digest('hex'),
    'f9e05a87463f39d3bc4b3436fb0e9365');
  const ledger = predecessor.map((version) => ` ${version} | ${version} | t`).join('\n');
  const first = ledger + `\n ${pending} | | t`;
  assert.equal(verifyTodayLineage(first), pending);
  assert.equal(deferredTodayMigration(first), null);
  assert.deepEqual(compareProductionMigrationLedger(first, files).pending, [pending]);
  for (const next of ['20261207013003', '20261209220000', '20261212213014']) {
    assert.throws(() => verifyTodayLineage(first + `\n ${next} | | t`));
    assert.throws(() => deferredTodayMigration(first + `\n ${next} | | t`));
    assert.throws(() => verifyTodayLineage(ledger + `\n ${next} | | t`));
  }
  assert.throws(() => verifyTodayLineage(first.replace(`${pending} | |`, `${pending} | ${pending} |`)));
  assert.throws(() => compareProductionMigrationLedger(first.replace('0001 | 0001', '0001 |'), files));
}


// #1629: exact checked-in pair; preserve legacy one-pending behavior.
{
  const first = '20261214021117', second = '20261214090117';
  const files = readdirSync('supabase/migrations').filter(file =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= second);
  const versions = files.map(file => file.split('_', 1)[0]).sort();
  const prefix = versions.slice(0,-2);
  assert.equal(prefix.length,463);
  assert.equal(createHash('sha256').update(prefix.join('\n')).digest('hex'),
    '4e76e3a66d188b7ad50bf51974126ec9230d729b872d1383ba0e1615dc5f50de');
  const ledger = prefix.map(v => v+' | '+v+' | t').join('\n');
  const pair = ledger+'\n'+first+' | | t\n'+second+' | | t';
  const partial = pair.replace(first+' | |',first+' | '+first+' |');
  assert.deepEqual(verifyTodayReleaseLineage(pair),[first,second]);
  assert.deepEqual(verifyTodayReleaseLineage(partial),[second]);
  assert.deepEqual(compareProductionMigrationLedger(pair,files).pending,[first,second]);
  assert.equal(deferredTodayMigration(pair),null);
  assert.equal(deferredTodayMigration(partial),null);
  assert.throws(()=>verifyTodayLineage(pair));
  assert.throws(()=>verifyTodayLineage(partial));
  for (const invalid of [
    pair+'\n20261214090118 | | t',
    pair.replace(first+' | |', '20261214021118 | |'),
    pair.replace(second+' | |', '20261214090118 | |'),
    pair.replace('0001 | 0001 |','0001 | |'),
    pair.replace('0001 | 0001 |','0001 | 0002 |'),
    pair.replace(first+' | | t\n'+second+' | | t',second+' | | t\n'+first+' | | t'),
    pair.replace(second+' | |',second+' | '+second+' |'),
    pair.replace('0001 | 0001 | t\n',''),
    pair+'\n'+second+' | | t',
    ledger+'\n'+first+' | | t',
    ledger+'\n'+second+' | | t',
  ]) {
    assert.throws(()=>verifyTodayReleaseLineage(invalid));
    assert.throws(()=>deferredTodayMigration(invalid));
  }
  assert.deepEqual(verifyTodayReleaseLineage(valid), ['20261010170000']);
  console.log('Manual confirmation exact ordered pair and partial readback: PASS; 11 rejected variants; legacy unchanged');
}


// PR #1646: the sole reviewed lifecycle evidence migration, after the
// exact observed 465-version production prefix. No unrelated DDL.
{
  const pending = '20261214235153';
  const files = readdirSync('supabase/migrations').filter(file =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending);
  const predecessor = files.map(file => file.split('_', 1)[0]).sort()
    .filter(version => version < pending);
  assert.equal(predecessor.length, 465);
  assert.equal(predecessor.at(-1), '20261214090117');
  assert.equal(createHash('sha256').update(predecessor.join(',')).digest('hex'),
    '40cf1ae20f5672411ce38174765ed8f434adec54128ba23f85163ce9113eb29b');
  const ledger = predecessor.map(v => v + ' | ' + v + ' | t').join('\n');
  const candidate = ledger + '\n' + pending + ' | | t';
  assert.equal(verifyTodayLineage(candidate), pending);
  assert.deepEqual(verifyTodayReleaseLineage(candidate), [pending]);
  assert.equal(deferredTodayMigration(candidate), null);
  assert.deepEqual(compareProductionMigrationLedger(candidate, files).pending, [pending]);
  for (const invalid of [
    candidate + '\n20261215000000 | | t',
    candidate.replace(pending + ' | |', '20261214235154 | |'),
    candidate.replace('20261214090117 | 20261214090117 |', '20261214090117 | |'),
    candidate.replace(pending + ' | |', pending + ' | ' + pending + ' |'),
  ]) {
    assert.throws(() => verifyTodayReleaseLineage(invalid));
    assert.throws(() => deferredTodayMigration(invalid));
  }
  assert.throws(() => compareProductionMigrationLedger(candidate.replace('0001 | 0001 |', '0001 | |'), files));
  console.log('Lifecycle channel evidence: exact next migration and production prefix PASS');
}


// PR #1665: one caption RPC migration over the confirmed production history,
// 467 versions including 20261221055936, which was applied outside this
// repository. The ledger below is synthetic but carries the exact versions.
{
  const pending = '20261221083000';
  const history = CAPTION_HISTORY.version;
  const source = readdirSync('supabase/migrations').filter(file =>
    file.endsWith('.sql') && file.split('_', 1)[0] <= pending && file !== CAPTION_HISTORY.file);
  const files = [...source, CAPTION_HISTORY.file];
  const applied = files.map(file => file.split('_', 1)[0]).sort().filter(v => v < pending);
  const hash = list => createHash('sha256').update(list.join(',')).digest('hex');
  assert.equal(applied.length, 467);
  assert.equal(applied.at(-1), history);
  assert.equal(hash(applied), '9a0c75c12a1b1e2b31ab89c5b198c8e5e3287ce2f63a426aa8fa7372d41f6ea8');
  assert.equal(hash(applied.filter(v => v !== history)),
    '84a6cbbe0e374ba40c107256a9946e269aba3d22144ead04361c1e04db737c7f');
  assert.equal(createHash('sha256').update(readFileSync(
    'supabase/migrations/' + pending + '_whatsapp_media_captions.sql')).digest('hex'),
    'e946b4802398fe5fe6fedf83cd0ce8b7a9ded06b13e523a27db3f5e2c696244e');

  // Fabricated stand-in bytes: the real historical SQL is not in this repository.
  const standIn = Buffer.from('-- fabricated stand-in, not the production SQL\n');
  const pinned = { ...CAPTION_HISTORY, read: () => standIn,
    sha256: createHash('sha256').update(standIn).digest('hex') };
  const ledger = (versions, todo) => [...versions.map(v => v + ' | ' + v + ' | t'),
    ...todo.map(v => v + ' | | t')].join('\n');
  const exact = ledger(applied, [pending]);
  const without = applied.filter(v => v !== history);

  assert.deepEqual(verifyTodayReleaseLineage(exact, pinned), [pending]);
  assert.deepEqual(compareProductionMigrationLedger(exact, files).pending, [pending]);
  // Without the historical file in the source the ledger check stops the run.
  assert.throws(() => compareProductionMigrationLedger(exact, source), /missing from the repository: 20261221055936/);

  // Exact recovered-statement pin is public metadata; the SQL bytes are absent.
  assert.equal(CAPTION_HISTORY.sha256, "c16290718d29e6062d0e52a2befa8e6703f7b09122b55329ff7fdab9f8f82024");
  assert.throws(() => verifyTodayReleaseLineage(exact, { ...CAPTION_HISTORY, sha256: null }), /not been supplied and pinned/);
  assert.throws(() => verifyTodayReleaseLineage(exact), /ENOENT/);
  assert.throws(() => deferredTodayMigration(exact), /ENOENT/);
  assert.throws(() => verifyTodayReleaseLineage(exact,
    { ...pinned, read: () => Buffer.from('changed') }), /differs from the pinned SQL/);
  assert.throws(() => verifyTodayReleaseLineage(exact,
    { ...pinned, read: () => { throw new Error('ENOENT'); } }), /ENOENT/);

  for (const invalid of [
    // History missing in production: the old 466 state, or offered as pending.
    ledger(without, [pending]),
    ledger(without, [history, pending]),
    // Same count and head, one different version inside the prefix.
    ledger(applied.map(v => v === '20261214090117' ? '20261214090118' : v), [pending]),
    // Production holds one more version than confirmed.
    exact + '\n | 20261221060000 | t',
    // Calendar may not travel with the caption release.
    ledger(applied, [pending, '20261222090000']),
    // A different pending migration.
    ledger(applied, ['20261221083001']),
    // Already applied: nothing may be admitted again.
    ledger([...applied, pending], []),
    ledger([...applied, pending], ['20261222090000']),
  ]) assert.throws(() => verifyTodayReleaseLineage(invalid, pinned), invalid.slice(-80));

  // The private file reaches the runner only from the secret, byte for byte.
  const dir = mkdtempSync(join(tmpdir(), 'history-'));
  try {
    const secret = standIn.toString('base64');
    const target = join(dir, CAPTION_HISTORY.file);
    for (const [encoded, config, reason] of [
      [secret, { ...CAPTION_HISTORY, sha256: null }, /not pinned/],
      [secret, CAPTION_HISTORY, /does not hold the pinned SQL/],
      [undefined, pinned, /is not set/],
      ['', pinned, /is not set/],
      [Buffer.from('other').toString('base64'), pinned, /does not hold the pinned SQL/],
    ]) {
      assert.throws(() => placeHistory(encoded, config, dir), reason);
      assert.equal(existsSync(target), false);
    }
    placeHistory(secret + '\n', pinned, dir);
    assert.ok(readFileSync(target).equals(standIn));
    assert.deepEqual(verifyTodayReleaseLineage(exact, { ...pinned, read: () => readFileSync(target) }), [pending]);
    assert.throws(() => placeHistory(secret, pinned, dir), /EEXIST/);
    removeHistory(pinned, dir);
    assert.equal(existsSync(target), false);
    removeHistory(pinned, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Placed after the local stack stops, removed whatever happens, and the only
  // step that sees the secret.
  const yaml = readFileSync('.github/workflows/deploy-private-production-database.yml', 'utf8');
  const at = text => { const i = yaml.indexOf(text); assert.ok(i > 0, text); return i; };
  assert.ok(at('supabase stop --no-backup') < at('inject-historical-migration.mjs --place'));
  assert.ok(at('inject-historical-migration.mjs --place') < at('supabase link'));
  assert.ok(at('Verify complete migration ledger') < at('inject-historical-migration.mjs --remove'));
  assert.match(yaml, /if: always\(\)\n        run: node scripts\/inject-historical-migration\.mjs --remove/);
  assert.equal(yaml.split('HISTORICAL_MIGRATION_B64:').length, 2);
  assert.ok(!yaml.includes('upload-artifact'));
  console.log('WhatsApp media captions: confirmed 467 history, one pending, fail closed PASS');
}

// The finite Clef paid observation installs only its reviewed dormant RPCs.
{
  const pending='20261231001500';
  const applied=[...new Set([...readdirSync('supabase/migrations')
    .filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending),CAPTION_HISTORY.version])].sort();
  const standIn=Buffer.from('-- test only; not private production SQL');
  const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
  const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
  assert.equal(applied.length,490);
  assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20261231001600']),pinned),/history or exact SQL mismatch/);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.filter(v=>v!==CAPTION_HISTORY.version),[pending]),pinned),/history or exact SQL mismatch/);
  assert.throws(()=>verifyTodayReleaseLineage(ledger([...applied,pending],[]),pinned));
}

// Photo retry remains the sole pending migration after Clef dormant admission.
{
  const pending='20261231002600';
  const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
  const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
  const standIn=Buffer.from('-- test only; not private production SQL');
  const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
  const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
  assert.equal(applied.length,491);
  assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20261231002700']),pinned),/history or exact SQL mismatch/);
}

// Potential-enquiry browser label is the sole next read-only SQL.
{
  const pending='20261231010000';
  const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
  const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
  const standIn=Buffer.from('-- test only; not private production SQL');
  const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
  const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
  assert.equal(applied.length,492);
  assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20261231010100']),pinned),/history or exact SQL mismatch/);
}

// Combined Next Action + dormant Web Push: exact reviewed ordered pair.
{
  const pair=['20261231110000','20261231110500'];
  const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pair[0]);
  const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
  const standIn=Buffer.from('-- test only; not private production SQL');
  const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
  const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
  assert.equal(applied.length,493);
  assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,pair),pinned),pair);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[...pair,'20261231110600']),pinned),/history or exact SQL mismatch/);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,pair.slice(1)),pinned),/history or exact SQL mismatch/);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(1),pair),pinned),/history or exact SQL mismatch/);
  assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[...pair].reverse()),pinned),/history or exact SQL mismatch/);
}

// Exact voice storage after 495. Do not repeat the legacy deployment gate failure.
{
 const pending='20261231124536';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(applied.length,495);
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20261231124537']),pinned),/history or exact SQL mismatch/);
}

// Exact owner-test notification coexistence migration after the live voice-storage ledger.
{
 const pending='20261231134353';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(applied.length,496);
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20261231134354']),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(1),[pending]),pinned),/history or exact SQL mismatch/);
}

// Exact dormant transfer-proof migration after the verified 497 ledger.
{
 const pending='20261231140000';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(applied.length,497);
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20261231140001']),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(1),[pending]),pinned),/history or exact SQL mismatch/);
}

// Regular owner Web Push: exact 497 -> 499 pair or verified 498 -> 499 suffix.
{
 const pair=['20261231140000','20261231160000'];
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pair[0]);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(applied.length,497);
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,pair),pinned),pair);
 assert.deepEqual(verifyTodayReleaseLineage(ledger([...applied,pair[0]],pair.slice(1)),pinned),pair.slice(1));
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,pair.slice(1)),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[...pair,'20261231160001']),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[...pair].reverse()),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(1),pair),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger([...applied,pair[1]],[pair[0]]),pinned),/history or exact SQL mismatch/);
}

// Incoming photo: exact 504 -> 505 suffix only, no combined migration.
{
 const pending='20270101212135', predecessor='20270101200700';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 const hash=history=>createHash('sha256').update(history.join(',')).digest('hex');
 assert.equal(applied.length,504);
 assert.equal(applied.at(-1),predecessor);
 assert.equal(hash(applied.slice(0,-1)),'2ece5a2d60037af0a8649e71918b254e47acd8122a93dae13b21fc48d4483c3a');
 assert.equal(hash(applied),'10a86873a877657534c74a1f74f2b0b0065915a130da77767406eb5c1dd07692');
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,-1),[predecessor,pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.filter(v=>v!==CAPTION_HISTORY.version),[pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270101212136']),pinned),/history or exact SQL mismatch/);
}

// Clef continuation: exact 507 -> 508 only, no combined migration.
{
 const pending='20270102195000', predecessor='20270102030000';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 const hash=history=>createHash('sha256').update(history.join(',')).digest('hex');
 assert.equal(applied.length,507);
 assert.equal(applied.at(-1),predecessor);
 assert.equal(hash(applied.slice(0,-1)),'008fc0fe0fbf5ca1a8a5e1f577a639b5d5a849b202206de2bf3c0acd35accc63');
 assert.equal(hash(applied),'fe2a3045ad41be53c76fbeb4baa4703107a389e55040af1314e3d7e503175dbc');
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,-1),[predecessor,pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.filter(v=>v!==CAPTION_HISTORY.version),[pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270102195001']),pinned),/history or exact SQL mismatch/);
}

// Manual-owned Reel observation: exact dormant 506 -> 507 only.
{
 const pending='20270102030000', predecessor='20270101234238';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 const hash=history=>createHash('sha256').update(history.join(',')).digest('hex');
 assert.equal(applied.length,506);
 assert.equal(applied.at(-1),predecessor);
 assert.equal(hash(applied.slice(0,-1)),'83780abeb779913e5e1e2e886d7be1d31a9e6378e7e9a6bac8e64cef375f98df');
 assert.equal(hash(applied),'008fc0fe0fbf5ca1a8a5e1f577a639b5d5a849b202206de2bf3c0acd35accc63');
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,-1),[predecessor,pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.filter(v=>v!==CAPTION_HISTORY.version),[pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270102030001']),pinned),/history or exact SQL mismatch/);
}

// Today enquiry reply batch: exact 505 -> 506 only.
{
 const pending='20270101234238', predecessor='20270101212135';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 const hash=history=>createHash('sha256').update(history.join(',')).digest('hex');
 assert.equal(applied.length,505);
 assert.equal(applied.at(-1),predecessor);
 assert.equal(hash(applied.slice(0,-1)),'10a86873a877657534c74a1f74f2b0b0065915a130da77767406eb5c1dd07692');
 assert.equal(hash(applied),'83780abeb779913e5e1e2e886d7be1d31a9e6378e7e9a6bac8e64cef375f98df');
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,-1),[predecessor,pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.filter(v=>v!==CAPTION_HISTORY.version),[pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270101234239']),pinned),/history or exact SQL mismatch/);
}

// Clef terminal booking: exact 503 -> 504 suffix only, no combined migration.
{
 const pending='20270101200700', predecessor='20270101163300';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 const hash=history=>createHash('sha256').update(history.join(',')).digest('hex');
 assert.equal(applied.length,503);
 assert.equal(applied.at(-1),predecessor);
 assert.equal(hash(applied.slice(0,-1)),'c24643d1bf8d46492945812ccecc84aaf49e8d0878a8e3138130327eb06f9f5f');
 assert.equal(hash(applied),'2ece5a2d60037af0a8649e71918b254e47acd8122a93dae13b21fc48d4483c3a');
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,-1),[predecessor,pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.filter(v=>v!==CAPTION_HISTORY.version),[pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270101200701']),pinned),/history or exact SQL mismatch/);
}

// Stored enquiry JPEG: exact 502 -> 503 suffix only (one extra private history row).
{
 const pending='20270101163300', predecessor='20270101145600';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 const hash=history=>createHash('sha256').update(history.join(',')).digest('hex');
 assert.equal(applied.length,502);
 assert.equal(applied.at(-1),predecessor);
 assert.equal(hash(applied.slice(0,-1)),'a36fc0debf41a04b3897ea2a4c64cbac55ee5f01f26ae778ec20c41694f0e504');
 assert.equal(hash(applied),'c24643d1bf8d46492945812ccecc84aaf49e8d0878a8e3138130327eb06f9f5f');
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,-1),[predecessor,pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.filter(v=>v!==CAPTION_HISTORY.version),[pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger([...applied.slice(0,-2),'20270101145599',predecessor],[pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270101163301']),pinned),/history or exact SQL mismatch/);
}

// Web Push content: exact 501 -> 502 suffix only, not a combined pending 501/502.
{
 const pending='20270101145600';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(applied.length,501);
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,500),[applied[500],pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270101145601']),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(1),[pending]),pinned),/history or exact SQL mismatch/);
}

// Reel insights: exact 500 -> 501 suffix only.
{
 const pending='20270101143822';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(applied.length,500);
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,499),[applied[499],pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20270101143823']),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(1),[pending]),pinned),/history or exact SQL mismatch/);
}

// Transfer-proof activation prep: exact 499 -> 500 suffix only (must not widen 497 -> 499).
{
 const pending='20261231170000';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pending);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const standIn=Buffer.from('-- test only; not private production SQL');
 const pinned={...CAPTION_HISTORY,read:()=>standIn,sha256:createHash('sha256').update(standIn).digest('hex')};
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(applied.length,499);
 assert.deepEqual(verifyTodayReleaseLineage(ledger(applied,[pending]),pinned),[pending]);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(0,498),[applied[498],pending]),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied,[pending,'20261231170001']),pinned),/history or exact SQL mismatch/);
 assert.throws(()=>verifyTodayReleaseLineage(ledger(applied.slice(1),[pending]),pinned),/history or exact SQL mismatch/);
}

// A newer canonical source includes 500, but the pending approved release is 498/499.
{
 const pair=['20261231140000','20261231160000'], prep='20261231170000';
 const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).map(f=>f.split('_',1)[0]).filter(v=>v<pair[0]);
 const applied=[...new Set([...files,CAPTION_HISTORY.version])].sort();
 const ledger=(history,todo)=>[...history.map(v=>v+' | '+v+' | t'),...todo.map(v=>v+' | | t')].join('\n');
 assert.equal(deferredTodayMigration(ledger(applied,[...pair,prep])),prep+'_transfer_proof_activation_prep.sql');
 assert.equal(deferredTodayMigration(ledger([...applied,pair[0]],[pair[1],prep])),prep+'_transfer_proof_activation_prep.sql');
 assert.throws(()=>deferredTodayMigration(ledger(applied.slice(1),[...pair,prep])));
 assert.throws(()=>deferredTodayMigration(ledger(applied,[pair[1],prep])));
 assert.throws(()=>deferredTodayMigration(ledger(applied,[...pair,prep,'20261231170001'])));
}
