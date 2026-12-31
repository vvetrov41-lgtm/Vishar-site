import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Require the actual lazy queue screen in the internal executable bundle and
// its absence in the public one. Source maps are not executable.
const expected = process.argv[3];
assert.ok(expected === 'true' || expected === 'false', 'Invalid Next Action admission');
const root = join(process.argv[2], 'assets');
const files = readdirSync(root, { withFileTypes: true }).filter((file) => file.isFile() && file.name.endsWith('.js'));
assert.ok(files.length, 'CRM JS artifacts missing');
const markers = ['Choose one artist to see the queue.',
  'The queue could not be read. This does not mean there is nothing to do.'];
const found = new Set();
for (const file of files) {
  const source = readFileSync(join(root, file.name), 'utf8');
  for (const marker of markers) if (source.includes(marker)) found.add(marker);
}
assert.ok(markers.every((marker) => found.has(marker) === (expected === 'true')),
  'Compiled Next Action page does not match internal-only admission');
console.log('Next Action compiled page admission: ' + expected);
