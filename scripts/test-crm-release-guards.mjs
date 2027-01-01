#!/usr/bin/env node
// The three things the paired CRM release must refuse. Synthetic Cloudflare and
// Auth responses only.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertAuthRedirects } from './check-crm-auth-redirects.mjs';
import { failureReport, waitForServing } from './crm-pages-serving.mjs';

const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const env = { CLOUDFLARE_ACCOUNT_ID: 'c'.repeat(32), CLOUDFLARE_API_TOKEN: 'synthetic' };

// 1. Only the current deployment counts, and only a successful one.
const serving = (byProject) => async (url) => {
  const [commit, status = 'success', environment = 'production'] = byProject[url.split('/').pop()];
  return Response.json({ success: true, result: { canonical_deployment: {
    id: 'dep', environment, latest_stage: { name: 'deploy', status },
    deployment_trigger: { metadata: { commit_hash: commit } },
  } } });
};
const both = (internal, production) => ({
  env, attempts: 1,
  fetchImpl: serving({ 'vishar-crm-internal': internal, 'vishar-crm-production': production }),
});
const projects = ['vishar-crm-internal', 'vishar-crm-production'];
await waitForServing(projects, SHA, both([SHA], [SHA]));
for (const bad of [[OLD], [SHA, 'failure'], [SHA, 'active'], [SHA, 'success', 'preview']]) {
  await assert.rejects(waitForServing(projects, SHA, both([SHA], bad)), /vishar-crm-production serves/);
}
const partial = await failureReport(SHA, both([SHA], [OLD]));
assert.match(partial, /NOT confirmed as synchronized/);
assert.match(partial, /Restore `app`/);

// 2. The operator preflight runs the real script against a synthetic account.
const preload = `data:text/javascript,${encodeURIComponent(`
const scenario = process.env.SCENARIO;
const json = (result) => Response.json({ success: true, result });
const hosts = ['app.vishartattoo.com', 'vishar-crm-internal.pages.dev', '*.vishar-crm-internal.pages.dev'];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if ((init.method || 'GET') !== 'GET') throw new Error('WRITE ' + init.method + ' ' + url);
  if (url.host !== 'api.cloudflare.com') {
    if (scenario === 'ungated') return new Response('open', { status: 200 });
    return new Response(null, { status: 302, headers: {
      location: 'https://vishar-site-pages.cloudflareaccess.com/cdn-cgi/access/login/' + url.host } });
  }
  const path = url.pathname;
  if (path.endsWith('/zones')) return json([{ id: 'z', name: 'vishartattoo.com' }]);
  if (path.endsWith('/policies')) {
    if (scenario === 'bypass') return json([{ decision: 'allow' }, { decision: 'bypass' }]);
    if (scenario === 'everyone') return json([{ decision: 'allow', include: [{ everyone: {} }] }]);
    return json([{ decision: 'allow', include: [{ email: {} }] }]);
  }
  if (path.endsWith('/access/apps')) {
    return json(path.includes('/zones/') ? hosts.map((domain, id) => ({ id: String(id), domain })) : []);
  }
  if (path.endsWith('/deployments')) return json([{ id: 'd' }]);
  if (path.endsWith('/pages/projects/vishar-crm-internal')) {
    return json({ subdomain: 'vishar-crm-internal.pages.dev', production_branch: 'production', source: null,
      domains: scenario === 'domain' ? ['vishar-crm-internal.pages.dev']
        : ['vishar-crm-internal.pages.dev', 'app.vishartattoo.com'] });
  }
  throw new Error('unexpected ' + url);
};
`)}`;
const preflight = (scenario) => spawnSync(process.execPath, [
  '--import', preload, fileURLToPath(new URL('./crm-host-split.mjs', import.meta.url)), 'deploy-internal',
], { env: { ...process.env, ...env, SCENARIO: scenario }, encoding: 'utf8' });
const good = preflight('good');
assert.equal(good.status, 0, good.stderr);
for (const [scenario, reason] of [
  ['domain', /domain set mismatch/], ['bypass', /opens it/], ['everyone', /opens it/],
  ['ungated', /Access boundary missing/],
]) {
  const result = preflight(scenario);
  assert.notEqual(result.status, 0, scenario);
  assert.match(result.stderr, reason, scenario);
}

// 3. Auth must cover both hosts.
const crm = 'https://crm.vishartattoo.com';
const app = 'https://app.vishartattoo.com';
const auth = (extra) => ({ site_url: crm, uri_allow_list: [crm, `${crm}/`, `${crm}/**`, ...extra].join(',') });
assertAuthRedirects(auth([`${app}/**`]));
assertAuthRedirects(auth([`${app}/?signup=1`, `${app}/?staff_invite=1`]));
assert.throws(() => assertAuthRedirects(auth([])), /does not cover/);
assert.throws(() => assertAuthRedirects(auth([app, `${app}/`])), /does not cover/);
assert.throws(() => assertAuthRedirects({ site_url: app, uri_allow_list: `${app}/**` }), /site_url/);

console.log('CRM paired release guards passed.');
