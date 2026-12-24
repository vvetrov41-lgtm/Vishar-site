import assert from 'node:assert/strict';
import { ADMISSION, admit } from './check-crm-frontend-backport.mjs';

const head = 'c'.repeat(40);
const env = {
  GITHUB_EVENT_NAME: 'workflow_dispatch', STAGE: 'deploy-internal', BACKPORT_SHA: ADMISSION.commit,
  GITHUB_SHA: head, CANONICAL_SHA: head, CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't',
  INTERNAL_PAGES_PROJECT: 'p', GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 'g',
};
const run = { id: 1, head_sha: ADMISSION.commit, head_repository: { full_name: 'o/r' }, event: 'pull_request', status: 'completed', conclusion: 'success' };
const fake = ({ served = ADMISSION.base, runs = [run], job = (name) => [{ name, conclusion: 'success' }] } = {}) => async (url) => {
  if (url.includes('cloudflare')) return { result: { canonical_deployment: { deployment_trigger: { metadata: { commit_hash: served } } } } };
  if (url.includes('/jobs')) return { jobs: Object.values(ADMISSION.jobs).flat().flatMap(job) };
  return { workflow_runs: runs };
};

await admit(env, fake());
const refused = (overrides, world) => assert.rejects(admit({ ...env, ...overrides }, fake(world)));
await refused({ BACKPORT_SHA: 'd'.repeat(40) });
await refused({ STAGE: 'open-public' });
await refused({ GITHUB_EVENT_NAME: 'push' });
await refused({ GITHUB_SHA: 'd'.repeat(40) });
await refused({}, { served: ADMISSION.commit });
await refused({}, { runs: [] });
await refused({}, { runs: [run, { ...run, id: 2, conclusion: 'failure' }] });
await refused({}, { runs: [{ ...run, head_repository: { full_name: 'fork/r' } }] });
await refused({}, { job: (name) => [{ name, conclusion: name === 'Private CRM' ? 'skipped' : 'success' }] });
await refused({}, { job: (name) => (name === 'static-validation' ? [] : [{ name, conclusion: 'success' }]) });
console.log('CRM frontend backport admission: ok');
