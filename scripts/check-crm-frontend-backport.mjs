// Admission for releasing a frontend-only backport to the operator host.
//
// The host split releases commits from the canonical lineage. When the canonical
// branch carries work that production cannot take yet (unapplied migrations,
// undeployed Workers), a presentation change cannot reach production that way.
// This is the one other door, and it is narrower: it is run by the workflow as
// it stands on the canonical head, and it admits a commit only if it sits
// directly on what production serves now, touches nothing but presentation, and
// has passed CI on that exact SHA.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REQUIRED_CHECKS = [
  'CRM and booking validation',
  'CRM WebKit layout validation',
  'Static Validation',
  'Vishar skills integrity',
];

const ALLOWED = [
  /^admin\/src\//,
  /^admin\/ux-preview\//,
  /^admin\/public\/fonts\//,
  /^specs\//,
];
// The layers that decide what is read, written and permitted, and the entry
// points that choose configuration. A change there is not a presentation change.
const DENIED = [
  /^admin\/src\/lib\/([a-z-]+-)?api\.tsx?$/,
  /^admin\/src\/lib\/(supabase|session|inbox-session|permissions|surface|artist-scope|control-plane-access|product-analytics)\.tsx?$/,
  /^admin\/src\/lib\/(meta-|monzo-connector)/,
  /^admin\/src\/main\.tsx$/,
];
const DATA_ACCESS = /\.rpc\(|\bsupabase\b|\bfetch\(|import\.meta\.env|XMLHttpRequest|sendBeacon|new WebSocket/;

export function disallowedPaths(paths) {
  return paths.filter((path) => !ALLOWED.some((rule) => rule.test(path)) || DENIED.some((rule) => rule.test(path)));
}

/** Added lines of shipped source that reach for data or configuration. */
export function addedDataAccess(diff) {
  let file = '';
  const found = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.slice(6); continue; }
    if (!line.startsWith('+') || !file.startsWith('admin/src/') || file.startsWith('admin/src/test/')) continue;
    if (DATA_ACCESS.test(line)) found.push(`${file}: ${line.slice(1).trim()}`);
  }
  return found;
}

export function missingChecks(runs, sha) {
  return REQUIRED_CHECKS.filter((name) => !runs.some((run) => run.name === name
    && run.head_sha === sha && run.status === 'completed' && run.conclusion === 'success'));
}

/** The commit of the project's canonical (served) production deployment. */
export function servedCommit(project) {
  const commit = project?.canonical_deployment?.deployment_trigger?.metadata?.commit_hash ?? '';
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('The served production commit could not be read.');
  return commit;
}

async function getJson(url, token) {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}`, 'user-agent': 'crm-backport-gate' } });
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}.`);
  return response.json();
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const isAncestor = (left, right) => {
  try { git('merge-base', '--is-ancestor', left, right); return true; } catch { return false; }
};

async function main(env) {
  const need = (name) => {
    if (!env[name]) throw new Error(`${name} is required.`);
    return env[name];
  };
  const sha = need('BACKPORT_SHA');
  const canonical = need('CANONICAL_SHA');
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.STAGE !== 'deploy-internal') {
    throw new Error('A backport is released only by a manual deploy-internal run.');
  }
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('backport_sha must be a full commit SHA.');
  if (need('GITHUB_SHA') !== canonical) throw new Error('The gate must run from the exact canonical CRM head.');

  const project = await getJson(
    `https://api.cloudflare.com/client/v4/accounts/${need('CLOUDFLARE_ACCOUNT_ID')}/pages/projects/${need('INTERNAL_PAGES_PROJECT')}`,
    need('CLOUDFLARE_API_TOKEN'),
  );
  const base = servedCommit(project.result);
  if (!isAncestor(base, canonical)) throw new Error('The served commit is not in canonical lineage.');
  if (base === sha || !isAncestor(base, sha)) throw new Error(`The backport does not sit on the served commit ${base}.`);

  const paths = git('diff', '--no-renames', '--name-only', base, sha).split('\n').filter(Boolean);
  const outside = disallowedPaths(paths);
  if (outside.length) throw new Error(`Not a frontend-only backport: ${outside.join(', ')}`);
  const access = addedDataAccess(git('diff', '--no-renames', '--unified=0', base, sha, '--', 'admin/src'));
  if (access.length) throw new Error(`Adds data or configuration access: ${access.join(' | ')}`);

  const runs = await getJson(
    `https://api.github.com/repos/${need('GITHUB_REPOSITORY')}/actions/runs?head_sha=${sha}&per_page=100`,
    need('GH_TOKEN'),
  );
  const missing = missingChecks(runs.workflow_runs ?? [], sha);
  if (missing.length) throw new Error(`No successful run on ${sha} for: ${missing.join(', ')}`);

  console.log(`Backport admitted: ${paths.length} files on top of ${base}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch((error) => { console.error(error.message); process.exit(1); });
}
