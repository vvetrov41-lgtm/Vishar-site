import { describe, expect, it } from 'vitest';
import { diaryDateTime, diaryInputIso, diaryInputValue } from '../lib/calendar-diary-time';

describe('calendar diary named-zone input', () => {
  const london = 'Europe/London';
  it('uses the same London instant for display and edited wall time', () => {
    expect(diaryInputValue('2026-09-01T10:00:00Z', london)).toBe('2026-09-01T11:00');
    expect(diaryDateTime('2026-09-01T10:00:00Z', 'en', london)).toContain('11:00');
    expect(diaryInputIso('2026-09-01T12:00', london, '2026-09-01T10:00:00Z')).toBe('2026-09-01T11:00:00.000Z');
  });
  it('does not invent a spring-gap or ambiguous autumn booking', () => {
    expect(diaryInputIso('2026-03-29T01:30', london, '2026-03-29T09:00:00Z')).toBeNull();
    expect(diaryInputIso('2026-10-25T01:30', london, '2026-10-25T09:00:00Z')).toBeNull();
    expect(diaryInputIso('2026-10-25T01:30', london, '2026-10-25T00:30:00Z')).toBe('2026-10-25T00:30:00.000Z');
    expect(diaryInputIso('2026-10-25T01:30', london, '2026-10-25T01:30:00Z')).toBe('2026-10-25T01:30:00.000Z');
    expect(diaryInputIso('2026-02-30T11:00', london, '2026-02-28T11:00:00Z')).toBeNull();
  });
});
