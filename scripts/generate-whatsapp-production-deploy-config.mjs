import fs from 'node:fs';
import path from 'node:path';

const source = new URL('../wrangler.whatsapp-drain.production.toml', import.meta.url);
const outputArg = process.argv[2];
if (!outputArg) throw new Error('output path is required');

const output = path.resolve(outputArg);
const sourcePath = path.resolve(source.pathname);
if (output === sourcePath) throw new Error('refusing to overwrite the tracked production template');

let text = fs.readFileSync(source, 'utf8');
const required = [
  'name = "vishar-whatsapp-drain-production"',
  'main = "workers/whatsapp-drain-worker.js"',
  'workers_dev = false',
  'preview_urls = false',
  'VISHAR_ENVIRONMENT = "production"',
  'SUPABASE_URL = "https://vfjexhfdbrjmuxfdvbdx.supabase.co"',
  'WHATSAPP_DRAIN_ENABLED = "false"',
  'WHATSAPP_BOOKING_TEMPLATE_MAINTENANCE_ENABLED = "false"',
  'WHATSAPP_LIFECYCLE_TEMPLATE_MAINTENANCE_ENABLED = "false"',
  'WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED = "false"',
  'COMMUNICATION_MEDIA_ENABLED = "false"',
  'WHATSAPP_TEMPLATE_SMOKE_ENABLED = "false"',
];
for (const needle of required) {
  if (!text.includes(needle)) throw new Error(`production template is missing ${needle}`);
}

// Comments may legitimately name a forbidden token while explaining why it is
// absent, so the check runs against directives only.
const forbidden = [
  'gwaliusblwrzisrwnsvs',
  'vishar-whatsapp-drain-staging',
  'vladimir-staging',
  'kristina-staging',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_APP_SECRET',
];
const directives = text
  .split('\n')
  .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
  .filter(Boolean)
  .join('\n');
for (const needle of forbidden) {
  if (directives.includes(needle)) throw new Error(`production template contains forbidden staging/global token: ${needle}`);
}
if (/^\s*\[triggers\]\s*$/m.test(text) || /^\s*crons\s*=/m.test(text)) {
  throw new Error('tracked production template must remain unscheduled');
}

text = text.replace('WHATSAPP_DRAIN_ENABLED = "false"', 'WHATSAPP_DRAIN_ENABLED = "true"');
text = text.replace(
  'WHATSAPP_BOOKING_TEMPLATE_MAINTENANCE_ENABLED = "false"',
  'WHATSAPP_BOOKING_TEMPLATE_MAINTENANCE_ENABLED = "true"',
);
text = text.replace(
  'WHATSAPP_LIFECYCLE_TEMPLATE_MAINTENANCE_ENABLED = "false"',
  'WHATSAPP_LIFECYCLE_TEMPLATE_MAINTENANCE_ENABLED = "true"',
);
text = text.replace(
  'WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED = "false"',
  'WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED = "true"',
);
// Client photos and the remaining voice notes (specs/messages-media).
text = text.replace(
  'COMMUNICATION_MEDIA_ENABLED = "false"',
  'COMMUNICATION_MEDIA_ENABLED = "true"',
);
text = text.replace(
  'WHATSAPP_TEMPLATE_SMOKE_ENABLED = "false"',
  'WHATSAPP_TEMPLATE_SMOKE_ENABLED = "true"',
);
if (!text.includes('WHATSAPP_DRAIN_ENABLED = "true"')
    || !text.includes('WHATSAPP_BOOKING_TEMPLATE_MAINTENANCE_ENABLED = "true"')
    || !text.includes('WHATSAPP_LIFECYCLE_TEMPLATE_MAINTENANCE_ENABLED = "true"')
    || !text.includes('WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED = "true"')
    || !text.includes('COMMUNICATION_MEDIA_ENABLED = "true"')
    || !text.includes('WHATSAPP_TEMPLATE_SMOKE_ENABLED = "true"')) {
  throw new Error('failed to enable the production drain/template maintenance in generated config');
}

// The account is on the Workers Free plan, which allows five cron triggers
// per account, and they are all in use. The drain runs on the existing shared
// production scheduler through a Service Binding instead; an explicit empty
// cron list keeps this Worker unscheduled on every deploy.
text += `\n[triggers]\ncrons = []\n\n# Artist-scoped secrets are discovered dynamically after the guarded workflow\n# validates every live name against ARTIST_WHATSAPP_<ROUTE>_HPRODUCTION.\n[secrets]\nrequired = ["SUPABASE_SECRET_KEY"]\n`;
fs.writeFileSync(output, text, { mode: 0o600 });
