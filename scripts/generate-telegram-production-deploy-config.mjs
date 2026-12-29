import fs from 'node:fs';
import path from 'node:path';
import { readMarketingSpendReleaseState, readTelegramTodayActiveValue } from './marketing-spend-release-mode.mjs';

const source = new URL('../wrangler.telegram-drain.production.toml', import.meta.url);
const args = process.argv.slice(2);
const enableLinking = args.includes('--enable-linking');
const enableMetaAds = args.includes('--enable-meta-ads');
const preserveMarketingSpend = args.includes('--preserve-marketing-spend');
let enableMarketingSpend = args.includes('--enable-marketing-spend');
let disableMarketingSpend = args.includes('--disable-marketing-spend');
if (Number(enableMarketingSpend) + Number(disableMarketingSpend) + Number(preserveMarketingSpend) > 1) throw new Error('Conflicting marketing spend options');
const outputArg = args.find((arg) => !arg.startsWith('--'));
if (!outputArg) throw new Error('output path is required');
for (const arg of args) {
  if (arg.startsWith('--') && arg !== '--enable-linking' && arg !== '--enable-meta-ads' && arg !== '--enable-marketing-spend' && arg !== '--disable-marketing-spend' && arg !== '--preserve-marketing-spend') {
    throw new Error(`unknown option: ${arg}`);
  }
}

let preserveOutageValue='false',preserveHistoryValue='false',preserveTodayValue='false';
if (preserveMarketingSpend) {
  const state = await readMarketingSpendReleaseState(process.env.CLOUDFLARE_API_TOKEN, process.env.CLOUDFLARE_ACCOUNT_ID);
  enableMarketingSpend = state.mode === 'enabled';
  disableMarketingSpend = state.mode === 'disabled-bound';
  preserveOutageValue=state.outage;
  preserveHistoryValue=state.history;
  preserveTodayValue=await readTelegramTodayActiveValue(process.env.CLOUDFLARE_API_TOKEN, process.env.CLOUDFLARE_ACCOUNT_ID);
  if(preserveTodayValue!==state.todayPulse)throw new Error('Telegram Today active/settings drift; refusing ordinary release');
  if(preserveTodayValue==='true'&&!enableLinking)throw new Error('Cannot disable linking while /today is live');
}

const output = path.resolve(outputArg);
const sourcePath = path.resolve(source.pathname);
if (output === sourcePath) throw new Error('refusing to overwrite the tracked production template');

const workerEntrypoint = path.join(path.dirname(sourcePath), 'workers/telegram-production-scheduler.js');
if (!fs.existsSync(workerEntrypoint)) {
  throw new Error('production shared scheduler entrypoint is missing');
}
const relativeWorkerEntrypoint = path.relative(path.dirname(output), workerEntrypoint)
  .split(path.sep)
  .join('/');
if (!relativeWorkerEntrypoint || path.isAbsolute(relativeWorkerEntrypoint)) {
  throw new Error('failed to derive a relative production shared scheduler entrypoint');
}

let text = fs.readFileSync(source, 'utf8');
const required = [
  'name = "vishar-telegram-drain-production"',
  'main = "workers/telegram-drain-worker.js"',
  'workers_dev = false',
  'preview_urls = false',
  '{ pattern = "telegram.vishartattoo.com", zone_name = "vishartattoo.com", custom_domain = true, enabled = true, previews_enabled = false }',
  'VISHAR_ENVIRONMENT = "production"',
  'SUPABASE_URL = "https://vfjexhfdbrjmuxfdvbdx.supabase.co"',
  'CRM_ORIGIN = "https://crm.vishartattoo.com"',
  'TELEGRAM_DRAIN_ENABLED = "false"',
  'GMAIL_SHARED_DRAIN_ENABLED = "false"',
  'AUTOMATION_TICK_ENABLED = "false"',
  'ENQUIRY_AI_SHARED_DRAIN_ENABLED = "false"',
  'CRM_AGENT_SHARED_DRAIN_ENABLED = "false"',
  'WHATSAPP_SHARED_DRAIN_ENABLED = "false"',
  'INSTAGRAM_SHARED_MAINTENANCE_ENABLED = "false"',
  'META_ADS_DRAIN_ENABLED = "false"',
  'MARKETING_SPEND_SHARED_REFRESH_ENABLED = "false"',
  'MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED = "false"',
  'MARKETING_SPEND_OUTAGE_ALERTS_ENABLED = "false"',
  'CRM_AGENT_TELEGRAM_DIGEST_ENABLED = "false"',
  'CRM_TODAY_PULSE_ENABLED = "false"',
  'TELEGRAM_LINKING_ENABLED = "false"',
];
for (const needle of required) {
  if (!text.includes(needle)) throw new Error(`production template is missing ${needle}`);
}

const directives = text
  .split('\n')
  .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
  .filter(Boolean)
  .join('\n');
const forbidden = [
  'gwaliusblwrzisrwnsvs',
  'vishar-telegram-drain-staging',
  'vladimir-staging',
  'kristina-staging',
  'TELEGRAM_CHAT_ID',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GMAIL_TOKEN_ENCRYPTION_KEY',
  'GMAIL_OAUTH_STATE',
  'GMAIL_OAUTH_TOKENS',
];
for (const needle of forbidden) {
  if (directives.includes(needle)) {
    throw new Error(`production template contains forbidden staging/provider credential binding: ${needle}`);
  }
}
if (/^\s*\[triggers\]\s*$/m.test(text) || /^\s*crons\s*=/m.test(text)) {
  throw new Error('tracked production template must remain unscheduled');
}
if (/^\s*\[\[services\]\]\s*$/m.test(text)) {
  throw new Error('tracked production template must remain unbound');
}

text = text.replace(
  'main = "workers/telegram-drain-worker.js"',
  `main = "${relativeWorkerEntrypoint}"`,
);
text = text.replace('TELEGRAM_DRAIN_ENABLED = "false"', 'TELEGRAM_DRAIN_ENABLED = "true"');
text = text.replace('GMAIL_SHARED_DRAIN_ENABLED = "false"', 'GMAIL_SHARED_DRAIN_ENABLED = "true"');
text = text.replace('AUTOMATION_TICK_ENABLED = "false"', 'AUTOMATION_TICK_ENABLED = "true"');
text = text.replace('ENQUIRY_AI_SHARED_DRAIN_ENABLED = "false"', 'ENQUIRY_AI_SHARED_DRAIN_ENABLED = "true"');
text = text.replace('CRM_AGENT_SHARED_DRAIN_ENABLED = "false"', 'CRM_AGENT_SHARED_DRAIN_ENABLED = "true"');
text = text.replace('WHATSAPP_SHARED_DRAIN_ENABLED = "false"', 'WHATSAPP_SHARED_DRAIN_ENABLED = "true"');
text = text.replace('INSTAGRAM_SHARED_MAINTENANCE_ENABLED = "false"', 'INSTAGRAM_SHARED_MAINTENANCE_ENABLED = "true"');
if (enableMarketingSpend) {
  text = text.replace('MARKETING_SPEND_SHARED_REFRESH_ENABLED = "false"', 'MARKETING_SPEND_SHARED_REFRESH_ENABLED = "true"');
}
if (preserveHistoryValue==='true') {
  text=text.replace('MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED = "false"','MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED = "true"');
}
if (preserveTodayValue==='true') {
  text=text.replace('CRM_TODAY_PULSE_ENABLED = "false"','CRM_TODAY_PULSE_ENABLED = "true"');
}
if (preserveOutageValue==='true') {
  text=text.replace('MARKETING_SPEND_OUTAGE_ALERTS_ENABLED = "false"','MARKETING_SPEND_OUTAGE_ALERTS_ENABLED = "true"');
}
if (enableMetaAds) {
  text = text.replace('META_ADS_DRAIN_ENABLED = "false"', 'META_ADS_DRAIN_ENABLED = "true"');
}
text = text.replace('CRM_AGENT_TELEGRAM_DIGEST_ENABLED = "false"', 'CRM_AGENT_TELEGRAM_DIGEST_ENABLED = "true"');
if (enableLinking) {
  text = text.replace('TELEGRAM_LINKING_ENABLED = "false"', 'TELEGRAM_LINKING_ENABLED = "true"');
}

if (!text.includes(`main = "${relativeWorkerEntrypoint}"`)) {
  throw new Error('failed to resolve the production shared scheduler entrypoint');
}
for (const needle of [
  'TELEGRAM_DRAIN_ENABLED = "true"',
  'GMAIL_SHARED_DRAIN_ENABLED = "true"',
  'AUTOMATION_TICK_ENABLED = "true"',
  'ENQUIRY_AI_SHARED_DRAIN_ENABLED = "true"',
  'CRM_AGENT_SHARED_DRAIN_ENABLED = "true"',
  'CRM_AGENT_TELEGRAM_DIGEST_ENABLED = "true"',
  'WHATSAPP_SHARED_DRAIN_ENABLED = "true"',
  'INSTAGRAM_SHARED_MAINTENANCE_ENABLED = "true"',
]) {
  if (!text.includes(needle)) throw new Error(`failed to generate ${needle}`);
}
const expectedMetaAds = enableMetaAds ? 'true' : 'false';
if (!text.includes(`META_ADS_DRAIN_ENABLED = "${expectedMetaAds}"`)) {
  throw new Error(`failed to generate Meta CAPI drain=${expectedMetaAds}`);
}
const expectedLinking = enableLinking ? 'true' : 'false';
if (!text.includes(`TELEGRAM_LINKING_ENABLED = "${expectedLinking}"`)) {
  throw new Error(`failed to generate Telegram linking=${expectedLinking}`);
}

text += `\n[[services]]\nbinding = "GMAIL_SERVICE"\nservice = "vishar-gmail-production"\n`;
text += `\n[[services]]\nbinding = "TATTOOAI_SERVICE"\nservice = "tattooai"\n`;
text += `\n[[services]]\nbinding = "WHATSAPP_SERVICE"\nservice = "vishar-whatsapp-drain-production"\n`;
text += `\n[[services]]\nbinding = "INSTAGRAM_SERVICE"\nservice = "vishar-instagram-production"\n`;
if (enableMarketingSpend || disableMarketingSpend || preserveHistoryValue==='true') {
  text += '\n[[services]]\nbinding = "META_ANALYTICS_SERVICE"\nservice = "vishar-meta-analytics"\n';
}
text += `\n[triggers]\ncrons = ["*/5 * * * *"]\n\n[secrets]\nrequired = [\n  "SUPABASE_SECRET_KEY",\n  "ARTIST_TELEGRAM_VLADIMIR_HPRODUCTION",\n  "ARTIST_TELEGRAM_KRISTINA_HPRODUCTION",\n  "TELEGRAM_BOT_TOKEN",\n  "TELEGRAM_WEBHOOK_SECRET",\n]\n`;
fs.writeFileSync(output, text, { mode: 0o600 });