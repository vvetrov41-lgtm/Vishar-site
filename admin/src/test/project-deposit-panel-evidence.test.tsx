// Integration of the evidence reader into the deposit panel, the only UI path. Real captured reader bytes go
// through the real payment API method and the real door; only the Supabase client and the other API calls are
// fakes. Synthetic data. The flag is off unless a test turns it on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { ProjectDepositPanel } from '../components/ProjectDepositPanel';
import { createPaymentApi } from '../lib/payment-api';
import { RouterProvider } from '../lib/router';
import type { Project } from '../lib/types';
import { READER_CAPTURES as C } from './payment-evidence-reader-fixture';
import { readerPayload } from './evidence-reader-helper';

const hoisted = vi.hoisted(() => ({
  list: vi.fn(),
  preview: vi.fn(),
  evidence: vi.fn(),
}));

vi.mock('../lib/session', () => ({
  useSession: () => ({ profile: null }),
  useApi: () => ({
    listProjectPaymentRequests: hoisted.list,
    previewProjectDeposit: hoisted.preview,
    readProjectEvidence: hoisted.evidence,
  }),
}));
vi.mock('../lib/i18n', () => ({
  useLanguage: () => ({ language: 'en' as const, label: (_kind: string, value: string) => value }),
}));

const P1 = 'd0000000-0000-4000-8000-0000000000a1';
const P4 = 'd0000000-0000-4000-8000-0000000000a4';
const cap = (name: keyof typeof C) => JSON.parse(JSON.stringify(C[name]));
const project = (id: string) => ({ id, artist_id: 'a', client_id: 'c', enquiry_id: 'e', status: 'active', title: 't', description: null,
  estimated_sessions: 1, estimated_hours: 1, deposit_status: 'requested', currency: 'GBP', created_at: '', updated_at: '', archived_at: null }) as Project;
const listed = (o: Record<string, unknown>) => ({ session_id: null, status: 'partially_paid', created_at: '', net_paid: 150, outstanding_amount: 50, currency: 'GBP', ...o });
const R1 = listed({ id: 'e0000000-0000-4000-8000-000000000001', purpose: 'deposit', amount: 200 });
const R2 = listed({ id: 'e0000000-0000-4000-8000-000000000002', purpose: 'session_balance', amount: 100, status: 'pending', net_paid: 0, outstanding_amount: 100 });

/** The real API method over a fake client whose rpc answers with the given response. */
function useRpc(response: { data: unknown; error: unknown } | (() => never)) {
  const rpc = vi.fn(async () => (typeof response === 'function' ? response() : response));
  hoisted.evidence.mockImplementation((id: string) => createPaymentApi({ rpc } as any).readProjectEvidence(id));
  return rpc;
}
const mount = (id = P1) => render(
  <RouterProvider initialPath={`/projects/${id}`}>
    <ProjectDepositPanel project={project(id)} finance={null} appointments={[]} onChanged={() => {}} />
  </RouterProvider>,
);
const notice = () => screen.queryByTestId('payment-evidence-notice');

beforeEach(() => {
  hoisted.list.mockReset().mockResolvedValue([R1, R2]);
  hoisted.preview.mockReset().mockResolvedValue(null);
  hoisted.evidence.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('flag off (default)', () => {
  it('U1 the reader is never called and the panel shows exactly what it showed before', async () => {
    mount();
    expect(await screen.findByText('Deposits received for this project')).toBeInTheDocument();
    expect(screen.getByText(/Received: £150\.00/)).toBeInTheDocument();
    expect(hoisted.evidence).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
  });
});

describe('flag on', () => {
  beforeEach(() => { vi.stubEnv('VITE_PAYMENT_EVIDENCE_READER_ENABLED', 'true'); });

  it('U2 real bytes for P1: the deposit refund (50) is shown, the session balance request is not counted', async () => {
    const rpc = useRpc({ data: cap('Q_OK_P1_viewerA'), error: null });
    mount();
    await waitFor(() => expect(notice()).not.toBeNull());
    expect(notice()).toHaveAttribute('data-kind', 'refunds');
    expect(screen.getByText('Refunded according to the payment ledger').nextElementSibling).toHaveTextContent('£50.00');
    expect(screen.getByText('Received according to the payment ledger').nextElementSibling).toHaveTextContent('£200.00');
    expect(rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: P1 });
  });

  it('U3 the RPC does not exist yet (real 42883 and PostgREST PGRST202): the request list stays, one neutral notice, no amounts from the ledger', async () => {
    for (const error of [{ code: '42883', message: cap('Q_MISSING_before_create').error.message }, { code: 'PGRST202', message: 'not found' }]) {
      useRpc({ data: null, error });
      const view = mount();
      await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'unavailable'));
      expect(notice()).toHaveTextContent('Could not read the payment ledger');
      expect(screen.queryByText('Deposits received for this project')).toBeNull();
      expect(screen.queryByText('Received according to the payment ledger')).toBeNull();
      expect(screen.queryByText('Refunded according to the payment ledger')).toBeNull();
      view.unmount();
    }
  });

  it('U4 no access (finance denied): a warning that names the role, not "no payments", and no amounts', async () => {
    useRpc({ data: cap('Q_DENIED_P1_viewerA_finance_denied'), error: null });
    mount();
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'no_access'));
    expect(notice()).toHaveTextContent('not available to you');
    expect(notice()).toHaveClass('warn');
    expect(screen.queryByText(/no payment requests/i)).toBeNull();
  });

  it('U5 granted with no requests (P4): the "no payment requests" notice, different from U4', async () => {
    hoisted.list.mockResolvedValue([]);
    useRpc({ data: cap('Q_OK_P4_no_payments_viewerA'), error: null });
    mount(P4);
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'no_requests'));
    expect(notice()).toHaveTextContent('There are no payment requests for this project.');
    expect(notice()).not.toHaveClass('warn');
  });

  const DEP_ID = 'e0000000-0000-4000-8000-000000000001';
  const BAL_ID = 'e0000000-0000-4000-8000-000000000002';
  const LEDGER_ID = (n: number) => `10000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
  const withAdjustment = (status: string) => readerPayload({
    snapshot: '1:1:',
    requests: [{ id: DEP_ID, purpose: 'deposit', amount: 200, currency: 'GBP', status: 'partially_paid' }, { id: BAL_ID, purpose: 'session_balance', amount: 100, currency: 'GBP', status: 'pending' }],
    request_count: 2,
    ledger: [
      { id: LEDGER_ID(1), payment_request_id: DEP_ID, transaction_type: 'manual_payment', direction: 'credit', amount: 200, currency: 'GBP', status: 'succeeded' },
      { id: LEDGER_ID(2), payment_request_id: DEP_ID, transaction_type: 'partial_refund', direction: 'debit', amount: 50, currency: 'GBP', status: 'succeeded' },
      { id: LEDGER_ID(3), payment_request_id: DEP_ID, transaction_type: 'adjustment', direction: 'credit', amount: 10, currency: 'GBP', status },
    ],
    ledger_count: 3,
  });

  it('U10 a succeeded adjustment: "read, amount not confirmed" is its own notice, no refund figure, and it is not the read-failure text', async () => {
    useRpc({ data: withAdjustment('succeeded'), error: null });
    mount();
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'unconfirmed'));
    expect(notice()).toHaveTextContent('Received and refunded amounts cannot be confirmed: the ledger contains an adjustment.');
    expect(notice()).not.toHaveTextContent('could not be read');
    expect(screen.queryByText('Refunded according to the payment ledger')).toBeNull();
    expect(screen.queryByText('Deposits received for this project')).toBeNull();
      expect(screen.queryByText('Received according to the payment ledger')).toBeNull();
  });

  it.each(['unconfirmed', 'unavailable', 'no_access'] as const)(
    'does not show request net_paid as confirmed cash when evidence is %s', async (kind) => {
      // An adjustment can be included in request.net_paid, even for an unconfirmed ledger.
      hoisted.list.mockResolvedValue([{ ...R1, net_paid: 160, outstanding_amount: 40 }, R2]);
      useRpc(kind === 'unconfirmed'
        ? { data: withAdjustment('succeeded'), error: null }
        : kind === 'no_access'
          ? { data: cap('Q_DENIED_P1_viewerA_finance_denied'), error: null }
          : { data: null, error: { code: 'PGRST202', message: 'not found' } });
      mount();
      await waitFor(() => expect(notice()).toHaveAttribute('data-kind', kind));
      expect(screen.queryByText(/Received:/)).toBeNull();
      expect(screen.queryByText('Received according to the payment ledger')).toBeNull();
      expect(screen.queryByText('Refunded according to the payment ledger')).toBeNull();
      expect(screen.getByText(/Outstanding per payment request: £40\.00/)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain('£160.00');
    }
  );

  it('U11 a failed adjustment is not counted: the refund figure from the ledger is shown as before', async () => {
    useRpc({ data: withAdjustment('failed'), error: null });
    mount();
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'refunds'));
    expect(screen.getByText('Refunded according to the payment ledger').nextElementSibling).toHaveTextContent('£50.00');
    expect(screen.getByText('Received according to the payment ledger').nextElementSibling).toHaveTextContent('£200.00');
  });

  it('U6 a client that throws leaves the panel intact with the neutral notice', async () => {
    useRpc(() => { throw new Error('network down with secrets'); });
    mount();
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'unavailable'));
    expect(document.body.textContent).not.toMatch(/secrets/);
    expect(screen.queryByText('Deposits received for this project')).toBeNull();
    expect(screen.queryByText('Received according to the payment ledger')).toBeNull();
  });

  it('U7 the two reads disagree (a listed deposit request is missing from the ledger read): neutral notice, never a partial figure', async () => {
    hoisted.list.mockResolvedValue([R1, R2, { ...R1, id: "e0000000-0000-4000-8000-0000000000ee" }]);
    useRpc({ data: cap('Q_OK_P1_viewerA'), error: null });
    mount();
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'unavailable'));
    expect(screen.queryByText('Refunded according to the payment ledger')).toBeNull();
  });

  it('U8 a project with no requests in the list but requests in the ledger is not reported as "no payments"', async () => {
    hoisted.list.mockResolvedValue([]);
    useRpc({ data: cap('Q_OK_P1_viewerA'), error: null });
    mount();
    await waitFor(() => expect(notice()).not.toBeNull());
    expect(notice()).not.toHaveAttribute('data-kind', 'no_requests');
  });

  it('U9 a ledger hit shows nothing when the reader is slower than a project change (stale answer is ignored)', async () => {
    let release: (v: { data: unknown; error: unknown }) => void = () => {};
    const rpc = vi.fn(() => new Promise<{ data: unknown; error: unknown }>((resolve) => { release = resolve; }));
    hoisted.evidence.mockImplementation((id: string) => createPaymentApi({ rpc } as any).readProjectEvidence(id));
    const view = mount(P1);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    view.unmount(); // the panel goes away before the answer arrives
    release({ data: cap('Q_OK_P1_viewerA'), error: null });
    await Promise.resolve();
    expect(document.body.textContent).not.toMatch(/Refunded/);
  });
});
