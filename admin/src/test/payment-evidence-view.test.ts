// Rules of the panel's ledger line that the real captures do not exercise. Synthetic bytes in the reader's shape.
import { describe, expect, it } from 'vitest';
import { readProjectEvidenceSingleStatement } from '../lib/payment-evidence';
import { evidenceNotice } from '../lib/payment-evidence-view';
import { READER_CAPTURES as C } from './payment-evidence-reader-fixture';
import { TEST_PROJECT, readerPayload, transportReturning } from './evidence-reader-helper';

const A = 'e0000000-0000-4000-8000-000000000001';
const B = 'e0000000-0000-4000-8000-000000000002';
const req = (id: string, o: Record<string, unknown> = {}) => ({ id, purpose: 'deposit', amount: 10, currency: 'GBP', status: 'partially_paid', ...o });
let n = 0;
const tx = (request: string, o: Record<string, unknown>) => ({
  id: `10000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, payment_request_id: request, transaction_type: 'manual_payment',
  direction: 'credit', amount: 10, currency: 'GBP', status: 'succeeded', ...o });
async function outcome(requests: any[], ledger: any[]) {
  const body = { snapshot: '1:1:', requests, request_count: requests.length, ledger, ledger_count: ledger.length };
  return readProjectEvidenceSingleStatement(transportReturning(readerPayload(body)), TEST_PROJECT);
}
const listed = (...ids: [string, string][]) => ids.map(([id, purpose]) => ({ id, purpose }));

describe('V: the ledger line states only what both reads agree on', () => {
  it('V1 an unknown movement (adjustment) on a deposit request: unconfirmed (ledger read, amount not confirmed), not a partial refund figure', async () => {
    const o = await outcome([req(A)], [tx(A, {}), tx(A, { transaction_type: 'partial_refund', direction: 'debit', amount: 2 }), tx(A, { transaction_type: 'adjustment', amount: 1 })]);
    expect(evidenceNotice(o, listed([A, 'deposit']))).toEqual({ kind: 'unconfirmed' });
  });
  it('V2 amounts are summed in cents per currency across requests: 0.07 + 0.14 is exactly 0.21, and currencies are not mixed', async () => {
    const C3 = 'e0000000-0000-4000-8000-000000000003';
    const o = await outcome([req(A), req(B, { currency: 'EUR' }), req(C3)], [
      tx(A, {}), tx(A, { transaction_type: 'partial_refund', direction: 'debit', amount: 0.07 }),
      tx(C3, {}), tx(C3, { transaction_type: 'partial_refund', direction: 'debit', amount: 0.14 }),
      tx(B, { currency: 'EUR' }), tx(B, { currency: 'EUR', transaction_type: 'partial_refund', direction: 'debit', amount: 3 })]);
    expect(evidenceNotice(o, listed([A, 'deposit'], [B, 'deposit'], [C3, 'deposit']))).toEqual({ kind: 'refunds', totals: [['GBP', 0.21], ['EUR', 3]] });
  });
  it('V3 a request list of 100 rows may be cut: unavailable', async () => {
    const o = await outcome([req(A)], [tx(A, {})]);
    const many = Array.from({ length: 100 }, (_, i) => ({ id: i === 0 ? A : `e0000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`, purpose: 'deposit' }));
    expect(evidenceNotice(o, many)).toEqual({ kind: 'unavailable' });
  });
  it('V4 an inconsistent deposit request (ledger row in another currency): unavailable', async () => {
    const o = await outcome([req(A)], [tx(A, {}), tx(A, { currency: 'EUR' })]);
    expect(evidenceNotice(o, listed([A, 'deposit']))).toEqual({ kind: 'unavailable' });
  });
  it('V5 no outcome yet is hidden, a deposit without refunds is clean, and no_access ignores the list', async () => {
    expect(evidenceNotice(null, [])).toEqual({ kind: 'hidden' });
    expect(evidenceNotice(await outcome([req(A)], [tx(A, {})]), listed([A, 'deposit']))).toEqual({ kind: 'clean' });
    const denied = await readProjectEvidenceSingleStatement(transportReturning(JSON.parse(JSON.stringify(C.Q_DENIED_unknown_project_viewerA))), 'd0000000-0000-4000-8000-0000000000ff');
    expect(evidenceNotice(denied, listed([A, 'deposit']))).toEqual({ kind: 'no_access' });
  });
});

describe('W: "ledger read, amount not confirmed" is not "ledger could not be read"', () => {
  it('W1 a succeeded adjustment of either direction with no refund at all is unconfirmed, never clean and never a refund figure', async () => {
    for (const direction of ['credit', 'debit']) {
      const o = await outcome([req(A)], [tx(A, {}), tx(A, { transaction_type: 'adjustment', direction, amount: 3 })]);
      expect(evidenceNotice(o, listed([A, 'deposit']))).toEqual({ kind: 'unconfirmed' });
    }
  });
  it('W2 a failed adjustment is not a posted movement: with a refund the figure is shown, without one the line is clean', async () => {
    for (const direction of ['credit', 'debit']) {
      const withRefund = await outcome([req(A)], [tx(A, {}), tx(A, { transaction_type: 'partial_refund', direction: 'debit', amount: 2 }), tx(A, { transaction_type: 'adjustment', direction, amount: 3, status: 'failed' })]);
      expect(evidenceNotice(withRefund, listed([A, 'deposit']))).toEqual({ kind: 'refunds', totals: [['GBP', 2]] });
      const plain = await outcome([req(A)], [tx(A, {}), tx(A, { transaction_type: 'adjustment', direction, amount: 3, status: 'failed' })]);
      expect(evidenceNotice(plain, listed([A, 'deposit']))).toEqual({ kind: 'clean' });
    }
  });
  it('W3 an inconsistent deposit request outranks an unknown movement, whichever comes first in the list', async () => {
    const bad = [tx(A, {}), tx(A, { transaction_type: 'adjustment', amount: 1 }), tx(B, {}), tx(B, { currency: 'EUR' })];
    const o = await outcome([req(A), req(B)], bad);
    expect(evidenceNotice(o, listed([A, 'deposit'], [B, 'deposit']))).toEqual({ kind: 'unavailable' });
    expect(evidenceNotice(o, listed([B, 'deposit'], [A, 'deposit']))).toEqual({ kind: 'unavailable' });
  });
  it('W4 a read failure stays unavailable and is a different notice from unconfirmed', async () => {
    const failed = await readProjectEvidenceSingleStatement(transportReturning(null, { code: 'XX000', message: 'boom' }), TEST_PROJECT);
    expect(evidenceNotice(failed, listed([A, 'deposit']))).toEqual({ kind: 'unavailable' });
    const o = await outcome([req(A)], [tx(A, {}), tx(A, { transaction_type: 'adjustment', amount: 1 })]);
    expect(evidenceNotice(o, listed([A, 'deposit']))).not.toEqual(evidenceNotice(failed, listed([A, 'deposit'])));
  });
  it('W5 an unknown movement on a request that is not a deposit does not change the deposit line', async () => {
    const o = await outcome([req(A), req(B, { purpose: 'session_balance' })], [tx(A, {}), tx(B, {}), tx(B, { transaction_type: 'adjustment', amount: 1 })]);
    expect(evidenceNotice(o, listed([A, 'deposit'], [B, 'session_balance']))).toEqual({ kind: 'clean' });
  });
});
