import { describe, expect, it } from 'vitest';
import { formatHoursShort } from '../lib/format';

describe('formatHoursShort', () => {
  it("uses the reader's decimal mark and unit", () => {
    expect(formatHoursShort(6.5, 'ru')).toBe('6,5 ч');
    expect(formatHoursShort(6.5, 'en')).toBe('6.5 h');
    expect(formatHoursShort(3, 'ru')).toBe('3 ч');
  });
});
