// A manual deposit payment is told apart from its own retry only by the request
// key and the time it carries. If the answer is lost after the commit, both
// must be sent again, or the money is recorded twice.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProjectDepositPanel } from '../components/ProjectDepositPanel';
import { ApiError } from '../lib/api';
import { forgetMoneyIntentMemory } from '../lib/money-intent';
import { RouterProvider } from '../lib/router';
import type { Project } from '../lib/types';

const api = vi.hoisted(() => ({
  listProjectPaymentRequests: vi.fn(),
  previewProjectDeposit: vi.fn(),
  recordManualPayment: vi.fn(),
  findManualPayment: vi.fn(),
}));
vi.mock('../lib/session', () => ({ useApi: () => api, useSession: () => ({ profile: { id: 'user-1' } }) }));
vi.mock('../lib/confirm-dialog', () => ({ confirmDialog: async () => true, cancelLabelFor: () => 'Cancel' }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: 'en' as const, label: (_: string, value: string) => value }) }));

const PROJECT = { id: 'project-1', artist_id: 'artist-1', status: 'active', title: 'Synthetic', deposit_status: 'requested', currency: 'GBP' } as Project;
const REQUEST = { id: 'request-1', session_id: null, purpose: 'deposit', amount: 200, currency: 'GBP', status: 'pending', net_paid: 0, outstanding_amount: 200, created_at: '2026-09-01T09:00:00Z' };
const LOST = () => new ApiError('Could not record that.', { code: '', message: 'TypeError: Failed to fetch' });
const REUSED = () => new ApiError('Could not record that.', { code: '22023', message: 'payment transaction idempotency key was reused with different terms' });

beforeEach(() => {
  api.listProjectPaymentRequests.mockReset().mockResolvedValue([REQUEST]);
  api.previewProjectDeposit.mockReset().mockResolvedValue(null);
  api.recordManualPayment.mockReset().mockResolvedValue({ replayed: false });
  api.findManualPayment.mockReset().mockResolvedValue(null);
  forgetMoneyIntentMemory();
  window.localStorage.clear();
});

async function panel() {
  const { unmount } = render(
    <RouterProvider initialPath="/projects/project-1">
      <ProjectDepositPanel project={PROJECT} finance={null} appointments={[]} onChanged={() => {}} />
    </RouterProvider>
  );
  // Found afresh each time: a reload takes the list off the screen and back.
  const record = async (amount: string) => {
    const button = await screen.findByRole('button', { name: 'Record manual payment' });
    await waitFor(() => expect(button).toBeEnabled());
    let row = button.parentElement!;
    while (!row.querySelector('input[type="number"]')) row = row.parentElement!;
    fireEvent.change(row.querySelector('input[type="number"]')!, { target: { value: amount } });
    const before = api.recordManualPayment.mock.calls.length;
    fireEvent.click(button);
    await waitFor(() => expect(api.recordManualPayment).toHaveBeenCalledTimes(before + 1));
  };
  const sent = (call: number) => api.recordManualPayment.mock.calls[call][0];
  return { record, sent, unmount };
}

describe('a manual deposit payment whose answer was lost', () => {
  it('is retried with the same key and time, after rereading what is owed', async () => {
    api.recordManualPayment.mockRejectedValueOnce(LOST()).mockResolvedValueOnce({ replayed: true });
    const view = await panel();
    await view.record('50');
    await waitFor(() => expect(api.listProjectPaymentRequests).toHaveBeenCalledTimes(2));
    await view.record('50');
    expect(view.sent(1)).toEqual(view.sent(0));
    expect(view.sent(0).occurredAt).toEqual(expect.any(String));
    expect(await screen.findByText(/already recorded by the earlier attempt/)).toBeInTheDocument();
  });

  it('adds nothing when the amount was changed and the first one had landed', async () => {
    api.recordManualPayment.mockRejectedValueOnce(LOST()).mockRejectedValueOnce(REUSED());
    const view = await panel();
    await view.record('50');
    await view.record('80');
    expect(view.sent(1).idempotencyKey).toBe(view.sent(0).idempotencyKey);
    expect(await screen.findByText(/earlier attempt was already recorded/)).toBeInTheDocument();
  });

  it('keeps the key and time over a reload until the record is found', async () => {
    api.recordManualPayment.mockRejectedValue(LOST());
    const reload = (page: { unmount: () => void }) => { page.unmount(); forgetMoneyIntentMemory(); return panel(); };
    let view = await panel();
    await view.record('50');
    expect(Object.values({ ...window.localStorage })).toEqual([
      `${view.sent(0).idempotencyKey} ${view.sent(0).occurredAt}`,
    ]);

    view = await reload(view);
    expect(await screen.findByText(/was not confirmed/)).toBeInTheDocument();
    await view.record('50');
    expect(view.sent(1)).toEqual(view.sent(0));

    api.findManualPayment.mockResolvedValue({ amount: 50 });
    await reload(view);
    expect(await screen.findByText(/earlier attempt was recorded: £50/)).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
  });

  it('takes a new key for the next payment once one is answered', async () => {
    const view = await panel();
    await view.record('50');
    await view.record('50');
    expect(view.sent(1).idempotencyKey).not.toBe(view.sent(0).idempotencyKey);
  });
});
