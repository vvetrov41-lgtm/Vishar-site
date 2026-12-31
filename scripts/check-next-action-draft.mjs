#!/usr/bin/env node
// The pgTAP suite exercises the installed migration, not a duplicate definition.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const candidate = '20261231110000_next_action_queue.sql';
const draft = read('specs/next-action-authority/draft/next_action_queue.sql');
assert.equal(read(`supabase/migrations/${candidate}`), draft, 'migration and reviewed source must match');
assert(!read('supabase/tests/425_next_action_rules_s1.sql').includes('-- BEGIN draft: next_action_queue'), 'pgTAP must exercise the installed functions');
for (const name of readdirSync(new URL('../supabase/migrations/', import.meta.url))) {
  if (name !== candidate) assert(!read(`supabase/migrations/${name}`).includes('read_next_action_queue'), `${name}: duplicate next-action registration`);
}
console.log('Next Action migration matches source; pgTAP checks installed functions.');
