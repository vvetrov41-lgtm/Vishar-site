import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('record row CSS cascade', () => {
  it('keeps grid layout more specific than the later global .row rule', () => {
    const css = readFileSync(new URL('../components/RecordRow.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.row\.crm-record-row\s*\{[^}]*display:\s*grid\s*;/);
  });
});
