import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { PAYMENTS_ARTIST_STORAGE_KEY } from '../pages/PaymentsPage';
import { CLIENT_ID, KRISTINA_ARTIST_ID, PROJECT_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(PAYMENTS_ARTIST_STORAGE_KEY, VLADIMIR_ARTIST_ID);
});
afterEach(() => { window.localStorage.clear(); vi.useRealTimers(); });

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
    expect((await screen.findAllByRole('link')).length).toBeGreaterThan(0);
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

  it('ignores a save that finishes after the operator moved to another artist', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    renderWithSession(<App />, {
      role: 'owner', path: '/payments', accessibleArtistIds: [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID],
      rpcBarrier: { configure_project_deposit_policy: barrier },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Save deposit policy', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Kristina Vishar', hidden: true }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Deposit summary' })).queryByText('—')).not.toBeInTheDocument());
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryAllByText('—', { selector: '.payments-stat strong' })).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Save deposit policy', hidden: true })).toBeInTheDocument();
  });

  it('keeps a late link save off the screen after switching away and back', async () => {
    let answer!: (value: { data: unknown; error: unknown }) => void;
    let sent = false;
    const pending = new Promise<{ data: unknown; error: unknown }>((resolve) => { answer = resolve; });
    renderWithSession(<App />, {
      role: 'owner', path: '/payments', accessibleArtistIds: [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID],
      rpcHandlers: { upsert_monzo_payment_destination: () => { sent = true; return pending; } },
    });
    const amount = () => screen.getByLabelText(/Amount/, { selector: '.payments-setup input[type="number"]' });
    const add = () => screen.getByRole('button', { name: 'Add payment link', hidden: true });
    // Once an artist is chosen, the header selector is the way to change it.
    const scope = (id: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Artist' }), { target: { value: id } });
    await waitFor(() => expect(add()).toBeEnabled());
    fireEvent.change(amount(), { target: { value: '120' } });
    fireEvent.change(add().closest('form')!.querySelector('input[type="url"]')!, { target: { value: 'https://monzo.com/pay/r/test' } });
    fireEvent.submit(add().closest('form')!);
    await waitFor(() => expect(sent).toBe(true));
    scope(KRISTINA_ARTIST_ID);
    scope(VLADIMIR_ARTIST_ID);
    // Wait for the page, not the button: the defect also leaves it saying "Saving".
    await waitFor(() => expect(screen.queryByText('—', { selector: '.payments-stat strong' })).not.toBeInTheDocument());
    fireEvent.change(amount(), { target: { value: '175' } });
    answer({ data: null, error: { code: 'PGRST000', message: 'late failure' } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(amount()).toHaveValue(175);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('pauses every write when the page cannot be re-read after a save', async () => {
    let fail = false;
    renderWithSession(<App />, {
      role: 'owner', path: '/payments',
      rpcHandlers: { list_monzo_reconciliation_candidates: () => (fail
        ? { data: null, error: { code: 'PGRST000', message: 'boom' } } : { data: [], error: null }) },
    });
    const save = () => screen.getByRole('button', { name: 'Save deposit policy', hidden: true });
    await waitFor(() => expect(save()).toBeEnabled());
    fail = true;
    fireEvent.click(save());
    expect(await screen.findByText(/Changes are paused/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add payment link', hidden: true })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save settings', hidden: true })).toBeDisabled();
  });

  it('leaves no dead retry buttons or open sheet behind a failed re-read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-01T09:00:00Z'));
    let fail = false;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    renderWithSession(<App />, {
      role: 'owner', path: '/payments',
      rpcBarrier: { configure_project_deposit_policy: barrier },
      rpcHandlers: { list_monzo_reconciliation_candidates: () => (fail
        ? { data: null, error: { code: 'PGRST000', message: 'boom' } } : { data: [], error: null }) },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Save deposit policy', hidden: true }));
    fireEvent.click((await screen.findAllByRole('button', { name: /^\+ Create/ }))[0]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fail = true;
    release();
    expect(await screen.findByText(/Changes are paused/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Try again', hidden: true })).toHaveLength(1);
    vi.useRealTimers();
  });

  it('offers no policy form over a policy it could not read', async () => {
    open({ failRpc: 'get_project_deposit_policy' });
    expect(await screen.findByText(unread)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save deposit policy', hidden: true })).not.toBeInTheDocument();
  });

  it('says the lists are unread when the page read fails', async () => {
    open({ failRpc: 'list_monzo_reconciliation_candidates' });
    await waitFor(() => expect(screen.getAllByText(unread).length).toBeGreaterThanOrEqual(3));
    const overview = screen.getByRole('region', { name: 'Deposit summary' });
    expect(within(overview).getAllByText('—')).toHaveLength(3);
    expect(screen.queryByText(/Deposit requests are disabled/)).not.toBeInTheDocument();
    expect(screen.queryByText('No reusable payment links yet.')).not.toBeInTheDocument();
  });
});
