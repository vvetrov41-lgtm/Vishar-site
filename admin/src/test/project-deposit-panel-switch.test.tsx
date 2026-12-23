// Project switch inside one mounted panel. Synthetic data, real captured reader bytes, real payment API method.
// A is shown first (refund, no access, or no payments); the same panel is then rerendered for B. B's list is
// fast and B's ledger read is slow; A's own ledger read may also arrive late. Nothing of A may show up for B.
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { ProjectDepositPanel } from '../components/ProjectDepositPanel';
import { createPaymentApi } from '../lib/payment-api';
import { RouterProvider } from '../lib/router';
import type { Project } from '../lib/types';
import { READER_CAPTURES as C } from './payment-evidence-reader-fixture';

const hoisted = vi.hoisted(() => ({ list: vi.fn(), preview: vi.fn(), evidence: vi.fn(), seen: [] as (string | null)[] }));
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

const PA = 'd0000000-0000-4000-8000-0000000000a1'; // project A
const PB = 'd0000000-0000-4000-8000-0000000000a4'; // project B
const P1 = 'd0000000-0000-4000-8000-0000000000a1';
const P4 = 'd0000000-0000-4000-8000-0000000000a4';
/** A real captured reader answer. `as` re-points the echoed project_id (the captures were taken for P1 / P4) so
 *  the door's own project check passes for the id this test mounts; every other byte stays as captured. */
const cap = (name: keyof typeof C, as?: string) =>
  JSON.parse(JSON.stringify(C[name]).split(P1).join(as ?? P1).split(P4).join(as ?? P4));
const project = (id: string) => ({ id, artist_id: 'a', client_id: 'c', enquiry_id: 'e', status: 'active', title: 't', description: null,
  estimated_sessions: 1, estimated_hours: 1, deposit_status: 'requested', currency: 'GBP', created_at: '', updated_at: '', archived_at: null }) as Project;
const listed = (o: Record<string, unknown>) => ({ session_id: null, status: 'partially_paid', created_at: '', net_paid: 150, outstanding_amount: 50, currency: 'GBP', ...o });
const A1 = listed({ id: 'e0000000-0000-4000-8000-000000000001', purpose: 'deposit', amount: 200 });
const A2 = listed({ id: 'e0000000-0000-4000-8000-000000000002', purpose: 'session_balance', amount: 100, status: 'pending', net_paid: 0, outstanding_amount: 100 });
const B1 = listed({ id: 'f0000000-0000-4000-8000-000000000001', purpose: 'deposit', amount: 400, net_paid: 0, outstanding_amount: 400, status: 'pending' });

type Reply = { data: unknown; error: unknown };
/** One controllable ledger answer per project: resolve it when the test says so. */
function ledger() {
  const gates: Record<string, (r: Reply) => void> = {};
  const rpc = vi.fn((_name: string, args: { p_project_id: string }) =>
    new Promise<Reply>((resolve) => { gates[args.p_project_id] = resolve; }));
  hoisted.evidence.mockImplementation((id: string) => createPaymentApi({ rpc } as any).readProjectEvidence(id));
  const answer = async (id: string, data: unknown) => { await act(async () => { gates[id]({ data, error: null }); }); };
  return { rpc, answer };
}
/** Parent layout effects run right after the child's DOM commit and before the child's passive effects, so this
 *  records what the notice slot shows in the very first commit after the project prop changed (no reload started yet). */
function CommitProbe({ children }: { children: React.ReactNode }) {
  useLayoutEffect(() => { hoisted.seen.push(document.querySelector('[data-testid="payment-evidence-notice"]')?.getAttribute('data-kind') ?? null); });
  return <>{children}</>;
}
const panel = (id: string) => (
  <RouterProvider initialPath={`/projects/${id}`}>
    <CommitProbe>
      <ProjectDepositPanel project={project(id)} finance={null} appointments={[]} onChanged={() => {}} />
    </CommitProbe>
  </RouterProvider>
);
const notice = () => screen.queryByTestId('payment-evidence-notice');
const NO_A_REFUND = () => expect(screen.queryByText('Refunded according to the payment ledger')).toBeNull();

beforeEach(() => {
  vi.stubEnv('VITE_PAYMENT_EVIDENCE_READER_ENABLED', 'true');
  hoisted.list.mockReset().mockImplementation(async (id: string) => (id === PA ? [A1, A2] : [B1]));
  hoisted.preview.mockReset().mockResolvedValue(null);
  hoisted.evidence.mockReset();
  hoisted.seen.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); });

/** Show A's ledger state, then move the same mounted panel to B with a fast list and a pending ledger read. */
async function showAThenSwitch(aBytes: unknown, aList?: unknown[]) {
  if (aList) hoisted.list.mockImplementation(async (id: string) => (id === PA ? aList : [B1]));
  const g = ledger();
  const view = render(panel(PA));
  await waitFor(() => expect(g.rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: PA }));
  await g.answer(PA, aBytes);
  await waitFor(() => expect(notice()).not.toBeNull());
  hoisted.seen.length = 0; // from here on, every commit belongs to B
  view.rerender(panel(PB));
  // B's list is fast: its deposit request appears, while B's ledger read is still pending.
  expect(await screen.findByText(/£400\.00 ·/)).toBeInTheDocument();
  await waitFor(() => expect(g.rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: PB }));
  return { ...g, view };
}

describe('W: switching the project in the same panel never shows the previous project\'s ledger state', () => {
  it('W1 A showed a refund (£50): B, with its list loaded and its ledger pending, shows no refund and no notice', async () => {
    const { answer } = await showAThenSwitch(cap('Q_OK_P1_viewerA', PA));
    NO_A_REFUND();
    expect(notice()).toBeNull();
    expect(hoisted.seen.length).toBeGreaterThan(0);
    expect(hoisted.seen.every((kind) => kind === null)).toBe(true); // not even the first commit after the switch shows A's notice
    await answer(PB, cap('Q_OK_P4_no_payments_viewerA', PB)); // B's own answer: its list has a request, the ledger none: they disagree
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'unavailable'));
    NO_A_REFUND();
  });

  it('W2 A showed "no access": B pending shows no warning; B\'s own answer then decides', async () => {
    const { answer } = await showAThenSwitch(cap('Q_DENIED_P1_viewerA_finance_denied', PA));
    expect(screen.queryByText(/not available to you/)).toBeNull();
    expect(notice()).toBeNull();
    expect(hoisted.seen.length).toBeGreaterThan(0);
    expect(hoisted.seen.every((kind) => kind === null)).toBe(true);
    await answer(PB, cap('Q_DENIED_P1_viewerA_finance_denied', PB));
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'no_access'));
  });

  it('W3 A showed "no payment requests": B (which has one) pending shows no such statement', async () => {
    const { answer } = await showAThenSwitch(cap('Q_OK_P4_no_payments_viewerA', PA), []);
    expect(screen.queryByText(/no payment requests/i)).toBeNull();
    expect(notice()).toBeNull();
    await answer(PB, cap('Q_OK_P4_no_payments_viewerA', PB));
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'unavailable'));
    expect(screen.queryByText(/no payment requests/i)).toBeNull();
  });

  it('W4 A\'s own ledger answer arrives late, after the switch, before B\'s: it is ignored', async () => {
    const g = ledger();
    const view = render(panel(PA));
    await waitFor(() => expect(g.rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: PA }));
    expect(await screen.findByText(/£200\.00 ·/)).toBeInTheDocument(); // A's list is in, A's ledger is pending
    view.rerender(panel(PB));
    expect(await screen.findByText(/£400\.00 ·/)).toBeInTheDocument();
    await waitFor(() => expect(g.rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: PB }));
    await g.answer(PA, cap('Q_OK_P1_viewerA', PA)); // late A: a refund of £50
    NO_A_REFUND();
    expect(notice()).toBeNull();
    await g.answer(PB, cap('Q_DENIED_P1_viewerA_finance_denied', PB));
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'no_access'));
    NO_A_REFUND();
  });

  it('W5 A\'s late answer arrives after B has already settled: B keeps its own state', async () => {
    const g = ledger();
    const view = render(panel(PA));
    await waitFor(() => expect(g.rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: PA }));
    view.rerender(panel(PB));
    await waitFor(() => expect(g.rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: PB }));
    await g.answer(PB, cap('Q_DENIED_P1_viewerA_finance_denied', PB));
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'no_access'));
    await g.answer(PA, cap('Q_OK_P1_viewerA', PA));
    expect(notice()).toHaveAttribute('data-kind', 'no_access');
    NO_A_REFUND();
  });

  it('W6 switching back to A shows A\'s state only after A\'s ledger is read again', async () => {
    const { answer, view, rpc } = await showAThenSwitch(cap('Q_OK_P1_viewerA', PA));
    await answer(PB, cap('Q_DENIED_P1_viewerA_finance_denied', PB));
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'no_access'));
    view.rerender(panel(PA));
    expect(await screen.findByText(/£200\.00 ·/)).toBeInTheDocument();
    await waitFor(() => expect(rpc.mock.calls.filter(([, a]) => a.p_project_id === PA)).toHaveLength(2));
    expect(notice()).toBeNull(); // neither B's warning nor A's old refund while A's new read is pending
    await answer(PA, cap('Q_OK_P1_viewerA', PA));
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'refunds'));
  });

  it('W7 A answered, B never answers, back to A: A\'s old answer is not reused while A is read again', async () => {
    const { view, rpc, answer } = await showAThenSwitch(cap('Q_OK_P1_viewerA', PA));
    view.rerender(panel(PA));
    expect(await screen.findByText(/£200\.00 ·/)).toBeInTheDocument();
    await waitFor(() => expect(rpc.mock.calls.filter(([, a]) => a.p_project_id === PA)).toHaveLength(2));
    expect(notice()).toBeNull();
    NO_A_REFUND();
    await answer(PA, cap('Q_OK_P1_viewerA', PA));
    await waitFor(() => expect(notice()).toHaveAttribute('data-kind', 'refunds'));
  });
});
