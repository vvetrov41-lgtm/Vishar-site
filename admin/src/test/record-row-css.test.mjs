import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('record row CSS cascade', () => {
  it('keeps grid layout more specific than the later global .row rule', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/RecordRow.css'), 'utf8');
    expect(css).toMatch(/\.row\.crm-record-row\s*\{[^}]*display:\s*grid\s*;/);
  });
});
