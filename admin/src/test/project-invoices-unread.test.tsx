// A project whose invoices could not be read must not look like it has none.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProjectInvoicesPanel } from '../components/ProjectInvoicesPanel';

const api = { listInvoices: vi.fn(), createInvoice: vi.fn() };

vi.mock('../lib/session', () => ({ useApi: () => api }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: 'en' }) }));
vi.mock('../lib/router', () => ({ useRouter: () => ({ navigate: vi.fn() }) }));

describe('ProjectInvoicesPanel', () => {
  it('offers a new invoice only after the list was read', async () => {
    api.listInvoices.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    render(<ProjectInvoicesPanel projectId="p" currency="GBP" mayManage />);
    const create = screen.getByRole('button', { name: 'New invoice' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('No invoices on this project')).toBeNull();
    expect(create.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No invoices on this project')).toBeTruthy();
    await waitFor(() => expect(create.disabled).toBe(false));
    expect(api.createInvoice).not.toHaveBeenCalled();
  });
});
