import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { CLIENT_ID, INVOICE_ID, PAYMENT_REQUESTS, PROJECT_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

const invoice = {
  id: INVOICE_ID, artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, project_id: PROJECT_ID,
  invoice_number: 'INV-2026-00001', status: 'partially_paid', currency: 'GBP',
  issue_date: '2026-09-01', due_date: '2026-09-30', created_at: '2026-09-01T10:00:00Z',
  subtotal: 1000, discount_amount: 0, total: 1000, amount_paid: 200, amount_credited: 100,
  amount_outstanding: 700, is_overdue: false,
};

// An open invoice as `get_invoice` answers it, so the record form is on screen.
const detail = {
  invoice: { ...invoice, notes: null, void_reason: null, updated_at: invoice.created_at },
  artist: { id: VLADIMIR_ARTIST_ID, display_name: 'Vladimir Vishar', legal_name: 'Vishar Tattoo', timezone: 'Europe/London' },
  client: { id: CLIENT_ID, full_name: 'Fixture Client', email: null, phone: null },
  project: { id: PROJECT_ID, title: 'Fixture sleeve' },
  line_items: [], payments: [], credit_notes: [],
};

describe('shared invoice navigation row', () => {
  it('preserves invoice identity, scoped artist and authoritative financial totals', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/invoices', invoices: [invoice] });
    const row = await screen.findByRole('link', { name: /INV-2026-00001/ });
    expect(row).toHaveAttribute('href', `#/invoices/${INVOICE_ID}`);
    expect(row).toHaveClass('crm-record-row');
    expect(within(row).getByLabelText('Artist: Vladimir Vishar')).toBeInTheDocument();
    expect(within(row).getByText('Fixture Client')).toBeInTheDocument();
    expect(within(row).getByText('Part paid', { exact: true })).toBeInTheDocument();
    expect(within(row).getByText(/^Total:.*1,000/)).toBeInTheDocument();
    expect(within(row).getByText(/^Paid:.*200/)).toBeInTheDocument();
    expect(within(row).getByText(/^Credited:.*100/)).toBeInTheDocument();
    expect(within(row).getByText(/^Outstanding:.*700/)).toBeInTheDocument();
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
  });
  it('uses the same row in the project without embedding the invoice creation action', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/projects/${PROJECT_ID}`, invoices: [invoice] });
    const row = await screen.findByRole('link', { name: /INV-2026-00001/ });
    expect(row).toHaveClass('crm-record-row');
    expect(within(row).getByText(/^Outstanding:.*700/)).toBeInTheDocument();
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
  });
  it('says project payments could not be read, and a retry keeps the typed entry', async () => {
    // The barrier map is shared with the fake client, so dropping the entry ends the outage.
    const failed = Promise.reject(new Error('boom'));
    failed.catch(() => {});
    const outage: Record<string, Promise<void>> = { payment_requests: failed };
    renderWithSession(<App />, { role: 'owner', path: `/invoices/${INVOICE_ID}`, invoiceDocument: detail, tableBarrier: outage });
    const warning = await screen.findByText(/could not be read. Check them before recording/);
    const amount = within(screen.getByRole('form', { name: 'Record payment', hidden: true })).getByRole('spinbutton', { hidden: true });
    fireEvent.change(amount, { target: { value: '150' } });
    delete outage.payment_requests;
    // The retry reads a project with no requests: really empty is not a warning.
    const saved = PAYMENT_REQUESTS.splice(0);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(warning).not.toBeInTheDocument());
    } finally {
      PAYMENT_REQUESTS.push(...saved);
    }
    expect(within(screen.getByRole('form', { name: 'Record payment', hidden: true })).getByRole('spinbutton', { hidden: true })).toBe(amount);
    expect(amount).toHaveValue(150);
  });
});
