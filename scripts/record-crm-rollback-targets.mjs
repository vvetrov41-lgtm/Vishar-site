#!/usr/bin/env node
// Read only. Prints what each CRM host serves now, so a rollback has a target.

import { appendFileSync } from 'node:fs';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN || '';
if (!/^[0-9a-f]{32}$/.test(ACCOUNT_ID) || !TOKEN) {
  throw new Error('Cloudflare production credentials are unavailable');
}

const lines = ['### CRM rollback targets (serving before this release)', ''];
for (const project of ['vishar-crm-internal', 'vishar-crm-production']) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/pages/projects/${project}`,
    { headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' }, redirect: 'error' },
  );
  const body = await response.json().catch(() => null);
  const current = body?.result?.canonical_deployment;
  if (!response.ok || !current?.id) throw new Error(`current deployment of ${project} could not be read`);
  const commit = current.deployment_trigger?.metadata?.commit_hash || 'unknown';
  lines.push(`- \`${project}\`: deployment \`${current.id}\`, source \`${commit}\``);
}

console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
