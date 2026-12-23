// A money action that fails may still have reached the database: the answer can
// be lost after the commit. The form must then keep what was typed and repeat
// the same idempotency key, or the retry records the money a second time.

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { forgetMoneyIntentMemory } from '../lib/money-intent';
import { CLIENT_ID, INVOICE_ID, PROJECT_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

const document = (status = 'issued') => ({
  invoice: {
    id: INVOICE_ID, artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, project_id: PROJECT_ID,
    invoice_number: 'INV-2026-00001', status, currency: 'GBP', issue_date: status === 'draft' ? null : '2026-09-01',
    due_date: null, notes: null, void_reason: null, created_at: '2026-09-01T09:00:00Z', updated_at: '2026-09-01T09:00:00Z',
    subtotal: 500, discount_amount: 0, total: 500, amount_paid: 0, amount_credited: 0, amount_outstanding: 500,
    is_overdue: false,
  },
  artist: { id: VLADIMIR_ARTIST_ID, display_name: 'Vladimir Vishar', legal_name: null, timezone: 'Europe/London' },
  client: { id: CLIENT_ID, full_name: 'Synthetic Client', email: null, phone: null },
  project: { id: PROJECT_ID, title: 'Synthetic project' },
  line_items: [], payments: [], credit_notes: [],
});

const LOST = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
const REUSED = (what: string) => ({
  data: null, error: { code: '22023', message: `that ${what} reference was already used for different terms` },
});
const answered = (data: unknown) => ({ data, error: null });

/** Each call of an RPC takes the next answer; the last one repeats. */
function scripted(name: string, answers: { data: unknown; error: unknown }[], status?: string) {
  const keys: string[] = [];
  let reads: { data: unknown; error: unknown }[] = [];
  const view = renderWithSession(<App />, {
    role: 'owner',
    path: `/invoices/${INVOICE_ID}`,
    rpcHandlers: {
      get_invoice: () => reads.shift() ?? answered(document(status)),
      [name]: (args) => {
        keys.push(String(args?.p_idempotency_key));
        return answers.length > 1 ? answers.shift()! : answers[0];
      },
    },
  });
  return { ...view, keys, nextReadFails: () => { reads = [LOST]; } };
}

async function payment(amount: string) {
  const form = await screen.findByRole('form', { name: 'Record payment' });
  const field = within(form).getByLabelText(/^Amount/) as HTMLInputElement;
  fireEvent.change(field, { target: { value: amount } });
  return { form, field, submit: () => fireEvent.click(within(form).getByRole('button', { name: 'Record payment' })) };
}

const settle = () => waitFor(() => expect(screen.getByRole('button', { name: 'Record payment' })).toBeInTheDocument());

beforeEach(() => {
  window.localStorage.clear();
  forgetMoneyIntentMemory();
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** The page as a reload or a later visit finds it: new tree, same browser. */
function leaveAndReturn(answers: { data: unknown; error: unknown }[], server: Record<string, Record<string, unknown>[]> = {}) {
  const keys: string[] = [];
  const view = renderWithSession(<App />, {
    role: 'owner',
    path: `/invoices/${INVOICE_ID}`,
    tableRows: server,
    rpcHandlers: {
      get_invoice: () => answered(document()),
      record_invoice_payment: (args) => {
        keys.push(String(args?.p_idempotency_key));
        return answers.length > 1 ? answers.shift()! : answers[0];
      },
    },
  });
  return { ...view, keys };
}

async function lostPayment() {
  const view = scripted('record_invoice_payment', [LOST]);
  const form = await payment('100');
  form.submit();
  await screen.findByRole('alert');
  view.unmount();
  forgetMoneyIntentMemory();
  return view.keys[0];
}

const stored = () => Object.entries({ ...window.localStorage }).filter(([name]) => name.includes('money-intent'));

describe('leaving the page before a lost answer is resolved', () => {
  it('keeps only the key, and repeats it when the server has no record', async () => {
    const key = await lostPayment();
    expect(stored()).toEqual([[
      expect.stringMatching(new RegExp(`:${VLADIMIR_ARTIST_ID}:${INVOICE_ID}:payment$`)), key,
    ]]);

    const again = leaveAndReturn([answered({ replayed: false })], { payment_requests: [] });
    expect(await screen.findByText(/is not recorded on this invoice/)).toBeInTheDocument();
    (await payment('100')).submit();
    await waitFor(() => expect(again.keys).toEqual([key]));
    await waitFor(() => expect(stored()).toEqual([]));
  });

  it('reads the record back, so a new payment of the same amount is not refused', async () => {
    const key = await lostPayment();
    const again = leaveAndReturn([answered({ replayed: false })], {
      payment_requests: [{ invoice_id: INVOICE_ID, idempotency_key: key, amount: 100 }],
    });
    expect(await screen.findByText(/earlier payment entry was recorded: £100\.00/)).toBeInTheDocument();
    expect(stored()).toEqual([]);

    (await payment('100')).submit();
    await waitFor(() => expect(again.keys).toHaveLength(1));
    expect(again.keys[0]).not.toBe(key);
  });

  it('reads a credit note back from its own table', async () => {
    const view = scripted('create_credit_note', [LOST]);
    const form = await screen.findByRole('form', { name: 'Issue credit note' });
    fireEvent.change(within(form).getByLabelText(/^Amount/), { target: { value: '40' } });
    fireEvent.change(within(form).getByLabelText(/^Reason/), { target: { value: 'synthetic correction' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Issue credit note' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Issue it' }));
    await screen.findByRole('alert');
    view.unmount();
    forgetMoneyIntentMemory();
    expect(stored().map(([name]) => name.split(':').pop())).toEqual(['credit']);

    leaveAndReturn([LOST], { credit_notes: [{ invoice_id: INVOICE_ID, idempotency_key: view.keys[0], amount: 40 }] });
    expect(await screen.findByText(/earlier credit note was issued: £40\.00/)).toBeInTheDocument();
    expect(stored()).toEqual([]);
  });

  it('forgets a first attempt the database refused outright', async () => {
    scripted('record_invoice_payment', [{ data: null, error: { code: '23514', message: 'that payment is more than the invoice still asks for' } }]);
    (await payment('100')).submit();
    await screen.findByRole('alert');
    expect(stored()).toEqual([]);
  });
});

describe('a key another reader tries to retire', () => {
  async function creditNote() {
    const form = await screen.findByRole('form', { name: 'Issue credit note' });
    fireEvent.change(within(form).getByLabelText(/^Amount/), { target: { value: '40' } });
    fireEvent.change(within(form).getByLabelText(/^Reason/), { target: { value: 'synthetic correction' } });
    return async () => {
      await waitFor(() => expect(within(form).getByRole('button', { name: 'Issue credit note' })).toBeEnabled());
      fireEvent.click(within(form).getByRole('button', { name: 'Issue credit note' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Issue it' }));
    };
  }

  it('stays with a retry sent while the read-back was still pending', async () => {
    const first = scripted('create_credit_note', [LOST]);
    await (await creditNote())();
    await screen.findByRole('alert');
    first.unmount();
    forgetMoneyIntentMemory();
    const key = first.keys[0];

    const read = deferred();
    const reply = deferred<typeof LOST>();
    const keys: string[] = [];
    renderWithSession(<App />, {
      role: 'owner',
      path: `/invoices/${INVOICE_ID}`,
      tableRows: { credit_notes: [{ invoice_id: INVOICE_ID, idempotency_key: key, amount: 40 }] },
      tableBarrier: { credit_notes: read.promise },
      rpcHandlers: {
        get_invoice: () => answered(document()),
        create_credit_note: (args) => {
          keys.push(String(args?.p_idempotency_key));
          return keys.length === 1 ? reply.promise : answered({ replayed: true });
        },
      },
    });

    const issue = await creditNote();
    await issue();
    await waitFor(() => expect(keys).toEqual([key]));
    read.resolve();
    // Let the read-back land while the retry is still out.
    await new Promise((done) => setTimeout(done, 0));
    expect(stored().map(([, value]) => value)).toEqual([key]);
    expect(screen.queryByText(/earlier credit note was issued/)).not.toBeInTheDocument();

    reply.resolve(LOST);
    await screen.findByRole('alert');
    await issue();
    await waitFor(() => expect(keys).toEqual([key, key]));
  });

  it('is still sent by this tab after another tab removed or replaced it', async () => {
    const view = scripted('record_invoice_payment', [LOST, LOST, answered({ replayed: true })]);
    const form = await payment('100');
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await settle();
      form.submit();
      await waitFor(() => expect(view.keys).toHaveLength(attempt));
      if (attempt < 3) await screen.findByRole('alert');
      if (attempt === 3) break;
      const [[slot]] = stored();
      // The other tab reads the record back, then leaves a payment of its own unanswered.
      if (attempt === 1) window.localStorage.removeItem(slot);
      else window.localStorage.setItem(slot, 'other-tab-key');
    }
    expect(new Set(view.keys).size).toBe(1);
    expect(stored().map(([, value]) => value)).toEqual(['other-tab-key']);
  });
});

describe('a payment whose answer was lost', () => {
  it('keeps the form and repeats the same key, then says it was already recorded', async () => {
    const view = scripted('record_invoice_payment', [LOST, answered({ replayed: true })]);
    const first = await payment('100');
    first.submit();
    await screen.findByRole('alert');
    expect(first.field.value).toBe('100');

    await settle();
    first.submit();
    expect(await screen.findByText(/already recorded by the earlier attempt/)).toBeInTheDocument();
    expect(view.keys).toHaveLength(2);
    expect(view.keys[1]).toBe(view.keys[0]);
    await waitFor(() => expect(first.field.value).toBe(''));
  });

  it('takes a new key only after a success', async () => {
    const view = scripted('record_invoice_payment', [answered({ replayed: false })]);
    for (const amount of ['100', '100']) {
      const form = await payment(amount);
      form.submit();
      await waitFor(() => expect(form.field.value).toBe(''));
    }
    expect(new Set(view.keys).size).toBe(2);
  });

  it('keeps the key when the page cannot reload and the form comes back empty', async () => {
    const view = scripted('record_invoice_payment', [LOST, answered({ replayed: true })]);
    const first = await payment('100');
    view.nextReadFails();
    first.submit();
    fireEvent.click(await screen.findByRole('button', { name: /try again|retry/i }));

    const again = await payment('100');
    again.submit();
    await waitFor(() => expect(view.keys).toHaveLength(2));
    expect(view.keys[1]).toBe(view.keys[0]);
  });

  it('does not add money when the amount was changed and the first one had landed', async () => {
    const view = scripted('record_invoice_payment', [LOST, REUSED('payment'), answered({ replayed: false })]);
    const first = await payment('100');
    first.submit();
    await screen.findByRole('alert');
    await settle();

    const changed = await payment('150');
    changed.submit();
    expect(await screen.findByText(/already recorded with different details/)).toBeInTheDocument();
    await waitFor(() => expect(changed.field.value).toBe(''));
    expect(view.keys).toHaveLength(2);

    const next = await payment('50');
    next.submit();
    await waitFor(() => expect(view.keys).toHaveLength(3));
    expect(view.keys[2]).not.toBe(view.keys[0]);
  });
});

describe('a credit note whose answer was lost', () => {
  it('keeps the amount and reason and repeats the same key', async () => {
    const view = scripted('create_credit_note', [LOST, answered({ replayed: true })]);
    const form = await screen.findByRole('form', { name: 'Issue credit note' });
    const amount = within(form).getByLabelText(/^Amount/) as HTMLInputElement;
    const reason = within(form).getByLabelText(/^Reason/) as HTMLInputElement;
    fireEvent.change(amount, { target: { value: '40' } });
    fireEvent.change(reason, { target: { value: 'synthetic correction' } });
    const issue = async () => {
      fireEvent.click(within(form).getByRole('button', { name: 'Issue credit note' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Issue it' }));
    };
    await issue();
    await screen.findByRole('alert');
    expect([amount.value, reason.value]).toEqual(['40', 'synthetic correction']);

    await waitFor(() => expect(within(form).getByRole('button', { name: 'Issue credit note' })).toBeEnabled());
    await issue();
    await waitFor(() => expect(view.keys).toHaveLength(2));
    expect(view.keys[1]).toBe(view.keys[0]);
  });
});

describe('other invoice forms', () => {
  it('keeps a typed line when adding it fails', async () => {
    scripted('set_invoice_line_item', [LOST], 'draft');
    const description = await screen.findByLabelText('Description') as HTMLInputElement;
    fireEvent.change(description, { target: { value: 'Synthetic line' } });
    fireEvent.change(screen.getByLabelText('Unit price'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add line' }));
    await screen.findByRole('alert');
    expect(description.value).toBe('Synthetic line');
  });
});
