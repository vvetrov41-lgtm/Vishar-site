// Money received for a session is told apart from its own retry only by the
// request id. If the answer is lost, the same id must be sent again, also after
// the tab reloads, or the money can be recorded twice.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SessionCheckout } from '../components/SessionCheckout';
import { ApiError } from '../lib/api';
import type { Appointment } from '../lib/appointment-api';
import { forgetMoneyIntentMemory } from '../lib/money-intent';
import { createPaymentApi } from '../lib/payment-api';
import { RouterProvider } from '../lib/router';

const api = vi.hoisted(() => ({
  getVisitOutcomeContext: vi.fn(),
  listInvoices: vi.fn(),
  getProjectFinance: vi.fn(),
  getArtistSessionPricing: vi.fn(),
  recordSessionReceipt: vi.fn(),
  findSessionReceipt: vi.fn(),
}));
const session = vi.hoisted(() => ({ profile: { id: 'user-1', role: 'owner' }, memberships: [] }));
vi.mock('../lib/session', () => ({ useApi: () => api, useSession: () => session, useOptionalSession: () => session }));
vi.mock('../lib/confirm-dialog', () => ({ confirmDialog: async () => true, cancelLabelFor: () => 'Cancel' }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: 'en' as const, label: (_: string, value: string) => value }) }));

const APPOINTMENT = {
  id: 'session-1', artist_id: 'artist-1', project_id: 'project-1', appointment_type: 'tattoo_session',
  status: 'completed', payment_status: 'unpaid', currency: 'GBP', duration_hours: 3,
  start_at: '2026-09-01T10:00:00Z', end_at: '2026-09-01T13:00:00Z',
} as Appointment;
const LOST = () => new ApiError('Could not record that.', { code: '', message: 'TypeError: Failed to fetch' });

/** The real read-back over rows the fake filters as the database would. */
function readBack(tables: Record<string, Record<string, unknown>[]>) {
  const client = {
    from: (table: string) => {
      let rows = tables[table] ?? [];
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => { rows = rows.filter((row) => row[column] === value); return query; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (result: unknown) => unknown) => resolve({ data: rows, error: null }),
      };
      return query;
    },
  };
  return createPaymentApi(client as never).findSessionReceipt;
}

/** What an invoice payment under this id leaves, its credit in the given state. */
const invoicePayment = (requestId: string, status: string) => readBack({
  payment_requests: [{ idempotency_key: requestId, id: 'request-1', artist_id: 'artist-1', project_id: 'project-1', invoice_id: 'invoice-1' }],
  payment_transactions: [{
    payment_request_id: 'request-1', transaction_type: 'manual_payment', direction: 'credit',
    status, safe_note_code: 'crm_invoice_payment', amount: 100,
  }],
  invoice_line_items: [{ invoice_id: 'invoice-1', session_id: 'session-1' }],
});

beforeEach(() => {
  api.getVisitOutcomeContext.mockReset().mockResolvedValue({
    finance: { stored_price: 300, deposit_paid: 0, invoiced_paid: 0, due: 300, warnings: [], payable_invoice_id: null },
    outcome: null,
  });
  api.listInvoices.mockReset().mockResolvedValue([]);
  api.getProjectFinance.mockReset().mockResolvedValue(null);
  api.getArtistSessionPricing.mockReset().mockResolvedValue(null);
  api.recordSessionReceipt.mockReset().mockRejectedValue(LOST());
  api.findSessionReceipt.mockReset().mockImplementation(readBack({}));
  forgetMoneyIntentMemory();
  window.localStorage.clear();
});

async function checkout() {
  const { unmount } = render(
    <RouterProvider initialPath="/projects/project-1"><SessionCheckout appointment={APPOINTMENT} /></RouterProvider>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Session checkout' }));
  await screen.findByRole('button', { name: 'Record money received' });
  const record = async (amount: string) => {
    fireEvent.change(screen.getByLabelText('Money actually received, GBP'), { target: { value: amount } });
    fireEvent.change(screen.getAllByLabelText('How the money was received')[0], { target: { value: 'cash' } });
    const button = screen.getByRole('button', { name: 'Record money received' });
    await waitFor(() => expect(button).toBeEnabled());
    const before = api.recordSessionReceipt.mock.calls.length;
    fireEvent.click(button);
    await waitFor(() => expect(api.recordSessionReceipt).toHaveBeenCalledTimes(before + 1));
    await waitFor(() => expect(button).toHaveTextContent('Record money received'));
  };
  const reload = () => { unmount(); forgetMoneyIntentMemory(); return checkout(); };
  return { record, reload };
}

const sent = (call: number) => api.recordSessionReceipt.mock.calls[call][0];

describe('money received whose answer was lost', () => {
  it('keeps one request id over a reload until the record is found', async () => {
    let view = await checkout();
    await view.record('100');
    expect(Object.values({ ...window.localStorage })).toEqual([sent(0).requestId]);

    view = await view.reload();
    expect(await screen.findByText(/was not confirmed/)).toBeInTheDocument();
    await view.record('80');
    expect(sent(1).requestId).toBe(sent(0).requestId);

    api.findSessionReceipt.mockImplementation(invoicePayment(sent(0).requestId, 'succeeded'));
    await view.reload();
    expect(await screen.findByText(/earlier attempt was recorded: £100/)).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
  });

  it('keeps the id when the request found under it has no succeeded credit', async () => {
    const view = await checkout();
    await view.record('100');
    api.findSessionReceipt.mockImplementation(invoicePayment(sent(0).requestId, 'failed'));
    await view.reload();
    expect(await screen.findByText(/was not confirmed/)).toBeInTheDocument();
    expect(screen.queryByText(/attempt was recorded/)).not.toBeInTheDocument();
    expect(Object.values({ ...window.localStorage })).toEqual([sent(0).requestId]);
  });
});
