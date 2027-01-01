#!/usr/bin/env node
// Read only. What a CRM Pages project serves right now is its
// `canonical_deployment`; a matching entry in the deployment history is not
// enough, because a later upload or a rollback replaces it.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const CRM_PROJECTS = Object.freeze(['vishar-crm-internal', 'vishar-crm-production']);

export async function readServing(project, { fetchImpl = fetch, env = process.env } = {}) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID || '';
  const token = env.CLOUDFLARE_API_TOKEN || '';
  if (!/^[0-9a-f]{32}$/.test(accountId) || !token) {
    throw new Error('Cloudflare production credentials are unavailable');
  }
  const response = await fetchImpl(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${project}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, redirect: 'error' },
  );
  const body = await response.json().catch(() => null);
  const current = body?.result?.canonical_deployment;
  if (!response.ok || body?.success !== true || !current?.id) {
    throw new Error(`current deployment of ${project} could not be read`);
  }
  return {
    project,
    id: current.id,
    environment: current.environment,
    commit: current.deployment_trigger?.metadata?.commit_hash || 'unknown',
    stage: `${current.latest_stage?.name || 'unknown'}:${current.latest_stage?.status || 'unknown'}`,
  };
}

export function isServing(state, sha) {
  return /^[0-9a-f]{40}$/.test(sha)
    && state.environment === 'production'
    && state.commit === sha
    && state.stage === 'deploy:success';
}

export async function waitForServing(projects, sha, { attempts = 20, delayMs = 6000, ...options } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const states = [];
    for (const project of projects) states.push(await readServing(project, options));
    const stale = states.filter((state) => !isServing(state, sha));
    if (stale.length === 0) return states;
    if (attempt >= attempts) {
      throw new Error(stale.map((state) => (
        `${state.project} serves ${state.commit} (${state.environment}, ${state.stage}, ${state.id}), not ${sha}`
      )).join('; '));
    }
    await new Promise((resolve) => { setTimeout(resolve, delayMs); });
  }
}

/** For a failed run: say what each host serves and how to get back in step. */
export async function failureReport(sha, options) {
  const lines = ['### CRM release did not complete', ''];
  let synchronized = true;
  for (const project of CRM_PROJECTS) {
    try {
      const state = await readServing(project, options);
      synchronized &&= isServing(state, sha);
      lines.push(`- \`${project}\`: deployment \`${state.id}\`, source \`${state.commit}\`, ${state.stage}`);
    } catch (error) {
      synchronized = false;
      lines.push(`- \`${project}\`: ${error.message}`);
    }
  }
  lines.push('', synchronized
    ? `Both hosts serve \`${sha}\`, but a later check failed. Treat the release as unaccepted.`
    : `**The hosts are NOT confirmed as synchronized on \`${sha}\`.** Choose one:`);
  if (!synchronized) {
    lines.push(
      '- Restore `app`: roll `vishar-crm-internal` back to the id under "CRM rollback targets" of the first attempt.',
      '- Finish: fix the cause, then re-run this job, or if canonical has moved, dispatch this workflow on the same release ref with the same SHA and `deploy=true`.',
    );
  }
  return lines.join('\n');
}

async function main(args) {
  const sha = process.env.GITHUB_SHA || '';
  if (args[0] === '--report') {
    const report = await failureReport(sha);
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
    return;
  }
  const projects = args.length ? args : [...CRM_PROJECTS];
  for (const state of await waitForServing(projects, sha)) {
    console.log(`${state.project} serves ${sha.slice(0, 8)} (deployment ${state.id}).`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
