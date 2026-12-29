#!/usr/bin/env node
// The pgTAP run proves the Next Action draft SQL only if it runs the same text.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const draft = read('specs/next-action-authority/draft/next_action_queue.sql');
const proof = read('supabase/tests/425_next_action_rules_s1.sql');
assert(proof.includes(`-- BEGIN draft: next_action_queue\n${draft}-- END draft: next_action_queue\n`),
  'the proof must carry the draft verbatim');
for (const name of readdirSync(new URL('../supabase/migrations/', import.meta.url))) {
  assert(!read(`supabase/migrations/${name}`).includes('read_next_action_queue'),
    `${name}: the draft is not to be registered as a migration yet`);
}
console.log('Next Action draft matches its proof and is not a migration.');
