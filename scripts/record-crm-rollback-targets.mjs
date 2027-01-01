#!/usr/bin/env node
// Read only. Prints what each CRM host serves now, so a rollback has a target.

import { appendFileSync } from 'node:fs';
import { CRM_PROJECTS, readServing } from './crm-pages-serving.mjs';

const lines = ['### CRM rollback targets (serving before this attempt)', ''];
for (const project of CRM_PROJECTS) {
  const state = await readServing(project);
  const note = state.commit === process.env.GITHUB_SHA
    ? ' - already this SHA: take the rollback id from the first attempt'
    : '';
  lines.push(`- \`${project}\`: deployment \`${state.id}\`, source \`${state.commit}\`${note}`);
}

console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
