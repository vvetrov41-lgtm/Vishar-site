import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import { canEditRejectedGroupedReceipt, groupedReceiptInput, parseDepositPence } from '../components/GroupedDepositReceiptPanel';

describe('grouped deposit receipt allocation', () => {
  const entries = [
    { sessionId: 's1', price: 980, raw: '100' },
    { sessionId: 's2', price: 910, raw: '120' },
    { sessionId: 's3', price: 560, raw: '80' },
  ];
  it('records the actual transfer, not the standard deposit tariff', () => {
    expect(groupedReceiptInput(entries, '300')).toEqual({
      amount: 300,
      allocations: [{ sessionId: 's1', amount: 100 }, { sessionId: 's2', amount: 120 }, { sessionId: 's3', amount: 80 }],
    });
  });
  it('requires exact total, at least two dates, no duplicate dates or excessive deposit', () => {
    expect(groupedReceiptInput(entries, '301')).toBeNull();
    expect(groupedReceiptInput(entries.slice(0,1), '100')).toBeNull();
    expect(groupedReceiptInput([entries[0], entries[0]], '200')).toBeNull();
    expect(groupedReceiptInput([{ ...entries[0], raw: '981' }, entries[1]], '1101')).toBeNull();
    expect(groupedReceiptInput(Array.from({ length: 13 }, (_, i) => ({ sessionId: String(i), price: 100, raw: '1' })), '13')).toBeNull();
  });
  it('validates integer pence without floating-point sum mismatch', () => {
    expect(parseDepositPence('100,05')).toBe(10005);
    expect(parseDepositPence('1.001')).toBeNull();
    expect(parseDepositPence('0')).toBeNull();
    expect(parseDepositPence('1e2')).toBeNull();
    expect(groupedReceiptInput([{ sessionId: 'a', price: 1, raw: '0.10' }, { sessionId: 'b', price: 1, raw: '0.20' }], '0.30')?.amount).toBe(0.3);
  });
});


describe('grouped receipt edit lock after RPC failure', () => {
  const dbError = (code: string, message: string) => new ApiError('friendly message', { code, message });
  it('unlocks a first request rejected by the database for stale session eligibility', () => {
    expect(canEditRejectedGroupedReceipt(dbError('23514', 'appointment already covered, not eligible, or has no agreed price'), false)).toBe(true);
    expect(canEditRejectedGroupedReceipt(dbError('23503', 'appointment does not exist'), false)).toBe(true);
    expect(canEditRejectedGroupedReceipt(dbError('22023', 'project cannot receive this grouped GBP deposit'), false)).toBe(true);
  });
  it('preserves the exact operation after ambiguous outcomes, even if a retry gets a definitive rejection', () => {
    expect(canEditRejectedGroupedReceipt(new Error('network timeout'), false)).toBe(false);
    expect(canEditRejectedGroupedReceipt(dbError('23514', 'appointment already covered, not eligible, or has no agreed price'), true)).toBe(false);
    expect(canEditRejectedGroupedReceipt(dbError('22023', 'grouped receipt id was reused with different terms'), false)).toBe(false);
    expect(canEditRejectedGroupedReceipt(dbError('23514', 'unexpected database error'), false)).toBe(false);
    expect(canEditRejectedGroupedReceipt(dbError('PGRST000', 'connection failed'), false)).toBe(false);
    expect(canEditRejectedGroupedReceipt({ cause: { code: '23514', message: 'appointment already covered, not eligible, or has no agreed price' } }, false)).toBe(false);
  });
});
