// A succeeded adjustment is an unknown movement; a failed one is not a movement at all. Synthetic data only.
import { describe, expect, it } from 'vitest';
import { paymentEvidence } from '../lib/payment-evidence';
import { singleStatementRead } from './evidence-reader-helper';

const REQ_ID = '11111111-1111-4111-8111-111111111111';
const REQ = { id: REQ_ID, purpose: 'deposit', amount: 200, currency: 'GBP', status: 'partially_paid' };
let seq = 0;
const row = (o: Record<string, any> = {}) => ({
  id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(++seq).padStart(12, '0')}`, payment_request_id: REQ_ID,
  transaction_type: 'manual_payment', direction: 'credit', amount: 200, currency: 'GBP', status: 'succeeded', ...o,
});
const partial = (amount: number) => row({ transaction_type: 'partial_refund', direction: 'debit', amount });
const adjustment = (direction: string, amount: number, status = 'succeeded') => row({ transaction_type: 'adjustment', direction, amount, status });
async function evidenceOf(ledger: any[]) {
  const read = await singleStatementRead({ snapshot: '1073:1073:', requests: [REQ], request_count: 1, ledger, ledger_count: ledger.length });
  const r = paymentEvidence(read);
  return { request: r.requests[0], currency: r.currencies.GBP };
}

describe('R: a succeeded adjustment stays unknown', () => {
  it('R1 either direction: the net is null (not zero), the claim is no_evidence, and nothing becomes a payment or a refund', async () => {
    for (const direction of ['credit', 'debit']) {
      const { request, currency } = await evidenceOf([row(), partial(50), adjustment(direction, 10)]);
      expect(request.netSettled).toBeNull();
      expect(currency.netSettled).toBeNull();
      expect(request).toMatchObject({ claim: 'no_evidence', unknownMovementRows: 1, ignoredRows: 0, creditTotal: 200, refundTotal: 0, partialRefundTotal: 50 });
    }
  });
});

describe('F: a failed adjustment is not counted as posted', () => {
  it('F1 either direction and any size: the net, the totals and the claim are exactly those of the ledger without it', async () => {
    const baseline = await evidenceOf([row(), partial(50)]);
    expect(baseline.request).toMatchObject({ netSettled: 150, claim: 'partial_refund_fact' });
    for (const [direction, amount] of [['credit', 10], ['debit', 10], ['debit', 1000], ['credit', 1000]] as const) {
      const { request, currency } = await evidenceOf([row(), partial(50), adjustment(direction, amount, 'failed')]);
      expect(request).toMatchObject({ netSettled: 150, claim: 'partial_refund_fact', unknownMovementRows: 0, ignoredRows: 1, creditTotal: 200, refundTotal: 0, partialRefundTotal: 50 });
      expect(currency.netSettled).toBe(150);
      expect(currency.unknownMovementRows).toBe(0);
    }
  });
  it('F2 a full refund next to a failed adjustment is still proven; next to a succeeded one it is not', async () => {
    const full = row({ transaction_type: 'refund', direction: 'debit', amount: 200 });
    expect((await evidenceOf([row(), full, adjustment('credit', 10, 'failed')])).request).toMatchObject({ claim: 'proven_full_refund', netSettled: 0 });
    expect((await evidenceOf([row(), full, adjustment('credit', 10)])).request).toMatchObject({ claim: 'no_evidence', netSettled: null });
  });
  it('F3 a failed adjustment alone adds no payment and no refund evidence', async () => {
    const { request } = await evidenceOf([adjustment('credit', 10, 'failed')]);
    expect(request).toMatchObject({ claim: 'no_evidence', unknownMovementRows: 0, ignoredRows: 1, creditTotal: 0, refundTotal: 0, partialRefundTotal: 0 });
  });
});
