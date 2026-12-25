import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Appointment } from '../lib/appointment-api';
import type { SessionFinance } from '../lib/types';
import { ApiError } from '../lib/api';
import { GroupedDepositReceiptPanel, canEditRejectedGroupedReceipt, groupedReceiptInput, parseDepositPence } from '../components/GroupedDepositReceiptPanel';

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


const { recordReceipt } = vi.hoisted(() => ({ recordReceipt: vi.fn() }));
vi.mock('../lib/session', () => ({
  useApi: () => ({ recordGroupedSessionDepositReceipt: recordReceipt }),
}));
vi.mock('../lib/confirm-dialog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/confirm-dialog')>(),
  confirmDialog: async () => true,
}));

describe('grouped receipt panel recovery', () => {
  beforeEach(() => recordReceipt.mockReset());

  const rejected = () => new ApiError('friendly rejection', {
    code: '23514', message: 'appointment already covered, not eligible, or has no agreed price',
  });

  function openPanel() {
    const appointments = ['s1', 's2'].map((id, i) => ({
      id, appointment_type: 'tattoo_session', status: 'confirmed', payment_status: 'unpaid',
      currency: 'GBP', start_at: new Date(Date.now() + (i + 1) * 86400000).toISOString(),
    })) as Appointment[];
    const sessionFinance = ['s1', 's2'].map(session_id => ({
      session_id, currency: 'GBP', payment_status: 'unpaid', price: 980,
    })) as SessionFinance[];
    const view = render(createElement(GroupedDepositReceiptPanel, {
      appointments, sessionFinance, onChanged: vi.fn(),
    }));
    view.container.querySelector('details')!.open = true;
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
    for (const field of screen.getAllByLabelText('Deposit for this session')) {
      fireEvent.change(field, { target: { value: '100' } });
    }
    const total = screen.getByLabelText('Total actually received, GBP');
    fireEvent.change(total, { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record one deposit' }));
    return total;
  }

  it('re-enables inputs after a definitive first rejection and permits corrections', async () => {
    recordReceipt.mockRejectedValueOnce(rejected());
    const total = openPanel();
    await screen.findByRole('alert');
    expect(total).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Record one deposit' })).toBeEnabled();
    fireEvent.change(total, { target: { value: '201' } });
    expect(total).toHaveValue('201');
    expect(recordReceipt).toHaveBeenCalledTimes(1);
  });

  it('retains the exact pending request through an ambiguous result and a later rejection', async () => {
    recordReceipt.mockRejectedValueOnce(new Error('network timeout')).mockRejectedValueOnce(rejected());
    const total = openPanel();
    await screen.findByRole('alert');
    expect(total).toBeDisabled();
    const retry = screen.getByRole('button', { name: 'Retry the same receipt' });
    fireEvent.click(retry);
    await waitFor(() => expect(recordReceipt).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('friendly rejection'));
    expect(recordReceipt.mock.calls[1][0]).toBe(recordReceipt.mock.calls[0][0]);
    expect(total).toBeDisabled();
  });
});
