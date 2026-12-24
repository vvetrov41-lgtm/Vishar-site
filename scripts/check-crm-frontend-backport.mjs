// One-time admission of a single reviewed CRM frontend build to the operator
// host, outside canonical lineage.
//
// The canonical branch carries work production cannot take yet (unapplied
// migrations, undeployed Workers), so the approved design cannot reach
// production through it. This is not a general backport path: it names one
// commit and the one production commit it may replace. Once it is deployed the
// served commit changes and the same run is refused. Release scripts and tooling
// stay canonical; only admin/ is taken from the pinned commit.

import { pathToFileURL } from 'node:url';

export const ADMISSION = Object.freeze({
  // #1703: the approved design (#1694) on the served build, plus the dependency
  // fixes canonical already carries (#1648, #1661, #1667, #1678).
  commit: '8162a5090d362716e9ed13d49161f18158419c53',
  base: 'eaa94d71c8e6a71aaf2feb4a5ca39e93affb7366',
  jobs: Object.freeze({
    'crm-booking-validation.yml': Object.freeze([
      'Supabase migrations and pgTAP', 'Public site and Worker', 'Private CRM tests and typecheck',
      'Private CRM build and layout', 'Offline Meta booking browser compatibility', 'Private CRM',
    ]),
    'crm-webkit-layout.yml': Object.freeze(['Offline private CRM WebKit layout']),
    'static-validation.yml': Object.freeze(['static-validation']),
    'vishar-skills-integrity.yml': Object.freeze(['skills-integrity']),
  }),
});

export async function admit(env, getJson) {
  const need = (name) => {
    if (!env[name]) throw new Error(`${name} is required.`);
    return env[name];
  };
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.STAGE !== 'deploy-internal') {
    throw new Error('A backport is released only by a manual deploy-internal run.');
  }
  if (need('BACKPORT_SHA') !== ADMISSION.commit) throw new Error(`Only ${ADMISSION.commit} is admitted.`);
  if (need('GITHUB_SHA') !== need('CANONICAL_SHA')) throw new Error('The gate must run from the exact canonical CRM head.');

  const project = await getJson(
    `https://api.cloudflare.com/client/v4/accounts/${need('CLOUDFLARE_ACCOUNT_ID')}/pages/projects/${need('INTERNAL_PAGES_PROJECT')}`,
    need('CLOUDFLARE_API_TOKEN'),
  );
  const served = project?.result?.canonical_deployment?.deployment_trigger?.metadata?.commit_hash;
  if (served !== ADMISSION.base) throw new Error(`Production serves ${served ?? 'an unreadable commit'}, not ${ADMISSION.base}.`);

  const repository = need('GITHUB_REPOSITORY');
  const api = `https://api.github.com/repos/${repository}/actions`;
  for (const [workflow, jobs] of Object.entries(ADMISSION.jobs)) {
    const listed = await getJson(`${api}/workflows/${workflow}/runs?head_sha=${ADMISSION.commit}&per_page=100`, need('GH_TOKEN'));
    // The newest run decides, so a later failure withdraws an earlier success.
    const run = (listed.workflow_runs ?? [])
      .filter((entry) => entry.head_sha === ADMISSION.commit
        && entry.head_repository?.full_name === repository
        && ['pull_request', 'workflow_dispatch'].includes(entry.event))
      .sort((left, right) => right.id - left.id)[0];
    if (run?.status !== 'completed' || run.conclusion !== 'success') {
      throw new Error(`${workflow} has not succeeded on ${ADMISSION.commit}.`);
    }
    const detail = await getJson(`${api}/runs/${run.id}/jobs?filter=latest&per_page=100`, env.GH_TOKEN);
    for (const name of jobs) {
      const found = (detail.jobs ?? []).filter((job) => job.name === name);
      if (found.length !== 1 || found[0].conclusion !== 'success') {
        throw new Error(`${workflow}: job "${name}" did not run successfully.`);
      }
    }
  }
}

async function getJson(url, token) {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}`, 'user-agent': 'crm-backport-gate' } });
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}.`);
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  admit(process.env, getJson)
    .then(() => console.log(`Admitted ${ADMISSION.commit} over ${ADMISSION.base}.`))
    .catch((error) => { console.error(error.message); process.exit(1); });
}
