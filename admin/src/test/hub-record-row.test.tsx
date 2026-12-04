import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { renderWithSession } from './fixtures';

describe('shared Money and Settings navigation rows', () => {
  it('shows owner finance destinations as single links', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/money' });
    const heading = await screen.findByRole('heading', { level: 2, name: 'Money' });
    const section = heading.closest('section')!;
    const invoices = within(section).getByRole('link', { name: /Invoices/ });
    expect(invoices).toHaveAttribute('href', '#/invoices');
    expect(invoices).toHaveClass('crm-record-row');
    expect(within(invoices).queryByRole('button')).not.toBeInTheDocument();
    expect(within(section).getByRole('link', { name: /Payments/ })).toHaveAttribute('href', '#/payments');
  });
  it('preserves permitted setup navigation without finance or administration escalation', async () => {
    renderWithSession(<App />, { role: 'read_only', path: '/settings' });
    const heading = await screen.findByRole('heading', { level: 2, name: 'Settings' });
    const section = heading.closest('section')!;
    expect(within(section).getByRole('link', { name: /Time off/ })).toHaveClass('crm-record-row');
    expect(within(section).queryByRole('link', { name: /Users/ })).not.toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: /Integrations/ })).not.toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: /Payments/ })).not.toBeInTheDocument();
  });
});
