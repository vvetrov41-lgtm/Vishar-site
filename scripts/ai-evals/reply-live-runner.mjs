#!/usr/bin/env node
// Explicit operator-only synthetic reply evaluation. Not a production workflow.
// The existing ephemeral probe token must already be available to the runner.
// Never create a token, deploy a Worker, read CRM records or send messages here.
import { pathToFileURL } from 'node:url';
import { REPLY_QUALITY_CASES } from './reply-quality-fixtures.mjs';
import { REPLY_DRAFT_PROMPT_VERSION, diagnoseDraft } from '../../workers/lib/ai/reply-draft.js';
import { validateProductionEvalPlan, classifyProductionEvalStop } from './production-budget.mjs';

export const REPLY_BATCHES = Object.freeze({
  A: Object.freeze(['D01','R01','B01','H01','D02']),
  B: Object.freeze(['P01','P02','P03','B02','C01']),
  C: Object.freeze(['C02','A01']),
});
const eligible = REPLY_QUALITY_CASES.filter(row => row.outcome === 'draft');
const EXPECTED_ENDPOINT = 'https://tattooai.vvetrov41.workers.dev/internal/ai-router';
const PACE_MS = 3500;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Only a dedicated, explicit probe branch selects a reply batch. Invalid
// reply-prefixed refs must not fall through to the legacy eval.
export function selectReplyBatch(refName) {
  const prefix = 'probe/ai-model-eval-reply-';
  if (typeof refName !== 'string' || !refName.startsWith(prefix)) return null;
  const match = /^probe\/ai-model-eval-reply-([ABC])-[a-z0-9][a-z0-9-]{0,63}$/.exec(refName);
  if (!match) throw new Error('Invalid reply evaluation branch');
  return match[1];
}

export function replyBatchPlan(batch) {
  if (!Object.hasOwn(REPLY_BATCHES, batch)) throw new Error('Select exactly one reply batch: A, B or C');
  const fixtures = REPLY_BATCHES[batch];
  return validateProductionEvalPlan({
    repeats: 1, maxCalls: fixtures.length, minCallIntervalMs: PACE_MS,
    only: [batch], variants: [{ id: batch, task: 'reply_draft', fixtures }],
  }, { reply_draft: eligible.map(row => row.id) });
}

// Injectable transport for deterministic tests. Live CLI below owns the only
// network transport; no retries, no auto-advance to another batch.
export async function runReplyBatch({ batch, sourceSha, call, pause = sleep }) {
  const plan = replyBatchPlan(batch);
  if (!/^[a-f0-9]{40}$/.test(sourceSha ?? '')) throw new Error('Exact checked-out source SHA is required');
  const rows = [];
  let stopped = null;
  for (const id of plan.variants[0].fixtures) {
    if (rows.length) await pause(PACE_MS);
    const fixture = eligible.find(row => row.id === id);
    let result;
    try { result = await call({ mode: 'eval', task: 'reply_draft', fixture: id }); }
    catch { result = { httpStatus: 0 }; }
    const attempts = Array.isArray(result?.attempts) ? result.attempts : [];
    const quota = classifyProductionEvalStop(null, result?.httpStatus)
      ?? attempts.map(attempt => classifyProductionEvalStop(attempt)).find(Boolean);
    const row = {
      fixture: id, artist: fixture.artist, expected: fixture.expected,
      at: new Date().toISOString(), status: 'not_evaluated',
      provider: null, model: null, promptVersion: null, draft: null,
      semanticScore: null,
    };
    if (quota) {
      row.status = stopped = quota;
    } else if (!result || result.httpStatus !== undefined) {
      row.status = stopped = 'transport_failed';
    } else if (result.task !== 'reply_draft' || result.fixture !== id ||
      result.promptVersion !== REPLY_DRAFT_PROMPT_VERSION) {
      row.status = stopped = 'response_contract_or_version_mismatch';
    } else {
      row.promptVersion = result.promptVersion;
      row.provider = typeof result.provider === 'string' ? result.provider : null;
      row.model = typeof result.model === 'string' ? result.model : null;
      row.fallbackUsed = result.fallbackUsed === true;
      if (result.ok !== true || diagnoseDraft(result.answer, fixture.context) !== null) {
        row.status = 'draft_rejected';
      } else {
        row.status = 'needs_semantic_review';
        row.draft = result.answer.draft;
      }
    }
    rows.push(row);
    if (stopped) break;
  }
  return { batch, sourceSha, expectedPromptVersion: REPLY_DRAFT_PROMPT_VERSION,
    requests: rows.length, planned: plan.calls, stopped, rows,
    // This is structural evidence only. Human semantic review remains open.
    semanticReviewComplete: false };
}

async function main() {
  const args = process.argv.slice(2);
  const batch = args[0];
  if (args.length < 1 || args.length > 2 || (args.length === 2 && args[1] !== '--preflight'))
    throw new Error('Usage: node scripts/ai-evals/reply-live-runner.mjs A|B|C [--preflight]');
  const plan = replyBatchPlan(batch);
  if (args[1] === '--preflight') {
    console.log(JSON.stringify({ batch, requests: plan.calls, fixtures: plan.variants[0].fixtures }));
    return;
  }
  if (process.env.ENDPOINT !== EXPECTED_ENDPOINT || !process.env.PROBE_TOKEN ||
      process.env.PROBE_TOKEN.length < 32) throw new Error('Existing authorized production probe context required');
  const token = process.env.PROBE_TOKEN;
  const result = await runReplyBatch({ batch, sourceSha: process.env.GITHUB_SHA, call: async body => {
    const response = await fetch(EXPECTED_ENDPOINT, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) return { httpStatus: response.status };
    return response.json();
  }});
  console.log(JSON.stringify(result, null, 2));
  if (result.stopped || result.rows.some(row => row.status !== 'needs_semantic_review')) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Reply eval refused or failed; check authorized context and explicit batch.'); process.exitCode = 1; });
}
