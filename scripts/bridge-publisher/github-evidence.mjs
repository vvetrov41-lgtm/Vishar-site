import {Buffer} from 'node:buffer';
// Read only the GitHub records needed by observeSource. This does not mint
// credentials, download archives, establish independence, or authorize publication.
const ORIGIN = 'https://api.github.com';
const MAX = 1024 * 1024;
const decimal = v => typeof v === 'string' && /^[1-9][0-9]{0,19}$/.test(v);
const sha = v => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);

export function createGitHubEvidenceReader({plan, repository, installationToken, fetchImpl = fetch} = {}) {
  if (!plan || typeof repository !== 'string' || repository !== plan.repository ||
      !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repository) ||
      repository.split('/').some(part => part === '.' || part === '..') ||
      typeof installationToken !== 'string' || !/^[a-zA-Z0-9._-]{16,8192}$/.test(installationToken) ||
      typeof fetchImpl !== 'function' ||
      !['pr','workflowId','runId','attempt'].every(k => decimal(plan[k])) ||
      !sha(plan.sha) || !sha(plan.reviewHead) || typeof plan.workflowPath !== 'string' ||
      !/^\.github\/workflows\/[A-Za-z0-9_-]+\.ya?ml$/.test(plan.workflowPath)) {
    throw Error('invalid source reader');
  }
  const root = '/repos/' + repository;
  const run = '/actions/runs/' + plan.runId;
  const pr = '/pulls/' + plan.pr;
  const allowed = new Set([
    '', '/git/ref/heads/main', '/git/commits/' + plan.sha, '/git/commits/' + plan.reviewHead,
    pr, pr + '/reviews?per_page=100', '/actions/workflows/' + plan.workflowId,
    '/contents/' + plan.workflowPath + '?ref=' + plan.sha, run,
    run + '/attempts/' + plan.attempt + '/jobs?per_page=100', run + '/artifacts?per_page=100'
  ].map(path => root + path));
  return async path => {
    if (!allowed.has(path)) throw Error('request outside exact GitHub evidence');
    const signal = AbortSignal.timeout(8000);
    let reader;
    let finished = false;
    try {
      const res = await fetchImpl(ORIGIN + path, {method:'GET',redirect:'error',signal,
        headers:{accept:'application/vnd.github+json',authorization:'Bearer '+installationToken,
          // The 2026 REST representation omits merge_commit_sha on merged PRs.
          // Keep the supported 2022 representation only for the exact PR metadata GET.
          'x-github-api-version':path===root+pr?'2022-11-28':'2026-03-10','user-agent':'vishar-bridge-evidence-reader'}});
      reader = res.body?.getReader();
      if (res.status !== 200 || !/^application\/(?:json|vnd\.github\+json)(?:\s*;|$)/i.test(res.headers.get('content-type') ?? '') ||
          !reader) throw Error();
      const chunks = [];
      let size = 0;
      while (!finished) {
        const {value, done} = await reader.read();
        finished = done;
        if (done) break;
        size += value.byteLength;
        if (size > MAX) throw Error();
        chunks.push(value);
      }
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
    } catch {
      // Do not return or log provider responses, redirects or request headers.
      throw Error('GitHub evidence unavailable');
    } finally {
      if (reader && !finished) void reader.cancel().catch(() => {});
    }
  };
}
