import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { PAYMENTS_ARTIST_STORAGE_KEY } from '../pages/PaymentsPage';
import { CLIENT_ID, PROJECT_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(PAYMENTS_ARTIST_STORAGE_KEY, VLADIMIR_ARTIST_ID);
});
afterEach(() => window.localStorage.clear());

const unread = 'Could not be read. This does not mean there is nothing here.';
const open = (options: Record<string, unknown>) =>
  renderWithSession(<App />, { role: 'owner', path: '/payments', ...options });

describe('visit history: unread outcomes are said so', () => {
  const warning = 'Visit outcomes could not be read. Durations are the booked ones.';

  it.each([`/clients/${CLIENT_ID}`, `/projects/${PROJECT_ID}`])('warns on %s only when the read fails', async (path) => {
    const failed = renderWithSession(<App />, { role: 'owner', path, failRpc: 'list_client_visit_outcomes' });
    expect((await screen.findAllByText(warning)).length).toBeGreaterThan(0);
    failed.unmount();
    renderWithSession(<App />, { role: 'owner', path });
    await waitFor(() => expect(screen.queryByText(/Loading/)).not.toBeInTheDocument());
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
  });
});

describe('payments: a failed read is not an empty list', () => {
  it('does not call an unread link catalogue empty', async () => {
    open({ failRpc: 'list_monzo_payment_destinations' });
    expect(await screen.findByText(unread)).toBeInTheDocument();
    expect(screen.queryByText('No reusable payment links yet.')).not.toBeInTheDocument();
  });

  it('shows the policy form when every read succeeds', async () => {
    open({});
    expect(await screen.findByRole('button', { name: 'Save deposit policy', hidden: true })).toBeInTheDocument();
    expect(screen.queryByText(unread)).not.toBeInTheDocument();
  });

  it('offers no policy form over a policy it could not read', async () => {
    open({ failRpc: 'get_project_deposit_policy' });
    expect(await screen.findByText(unread)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save deposit policy', hidden: true })).not.toBeInTheDocument();
  });

  it('says the lists are unread when the page read fails', async () => {
    open({ failRpc: 'list_monzo_reconciliation_candidates' });
    await waitFor(() => expect(screen.getAllByText(unread).length).toBeGreaterThanOrEqual(3));
    expect(screen.queryByText('No reusable payment links yet.')).not.toBeInTheDocument();
  });
});
