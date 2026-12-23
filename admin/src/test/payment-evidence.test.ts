// Synthetic fixtures only. Ids are invented UUIDs (the schema type is uuid). Logic tests build a read from
// the single-statement contract payload so they test the proof rules; per-table reads are tested separately.
import { beforeAll, describe, expect, it } from 'vitest';
import { createPaymentApi } from '../lib/payment-api';
import { paymentEvidence, perTableRead } from '../lib/payment-evidence';
import { singleStatementRead } from './evidence-reader-helper';

const GBP = '11111111-1111-4111-8111-111111111111';
const EUR = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const REQ2 = '44444444-4444-4444-8444-444444444444';
let seq = 0;
const nextId = () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++seq).padStart(12, '0')}`;

const GBP_REQ = { id: GBP, purpose: 'deposit', amount: 150, currency: 'GBP', status: 'paid' };
const EUR_REQ = { id: EUR, purpose: 'deposit', amount: 150, currency: 'EUR', status: 'pending' };
const row = (o: Record<string, any> = {}) => ({
  id: nextId(), payment_request_id: GBP, transaction_type: 'payment', direction: 'credit', amount: 150,
  currency: 'GBP', status: 'succeeded', ...o,
});
// Contract payload as one SQL statement returns it (see sql/read_model_single_statement.sql).
const payloadOf = (requests: any[], ledger: any[], requestCount = requests.length, ledgerCount = ledger.length) => ({
  snapshot: '1073:1073:', requests, request_count: requestCount, ledger, ledger_count: ledgerCount,
});
const input = async (requests: any[], ledger: any[], snapshot: 'single_statement' | 'per_table' = 'single_statement') =>
  snapshot === 'single_statement'
    ? singleStatementRead(payloadOf(requests, ledger))
    : perTableRead({ requests, requestCount: requests.length, ledger, ledgerCount: ledger.length });
const claimOf = async (requests: any[], ledger: any[], id = GBP) =>
  paymentEvidence(await input(requests, ledger)).requests.find((r) => r.requestId === id)?.claim;

// Fake client: returns only the selected columns and the count in the same response, as PostgREST does.
// Honours a per-table row cap on the data while the count still reports the full number.
function fakeClient(tables: Record<string, any[]>, opts: { maxRows?: Record<string, number>; noCountHeader?: boolean } = {}): any {
  const from = (table: string) => {
    let rows = [...tables[table]];
    let cols: string[] | null = null;
    let count = false;
    const api: any = {
      select(s: string, o?: { count?: string; head?: boolean }) { cols = s.split(',').map((c) => c.trim()); count = o?.count === 'exact'; return api; },
      eq(col: string, v: any) { rows = rows.filter((r) => r[col] === v); return api; },
      in(col: string, vs: any[]) { rows = rows.filter((r) => vs.includes(r[col])); return api; },
      order() { return api; },
      limit() { return api; },
      then(resolve: (v: any) => void) {
        const cap = opts.maxRows?.[table] ?? Infinity;
        const data = rows.slice(0, cap).map((r) => Object.fromEntries((cols ?? Object.keys(r)).map((c) => [c, r[c]])));
        resolve({ data, error: null, count: count && !opts.noCountHeader ? rows.length : null });
      },
    };
    return api;
  };
  return { from };
}

describe('F: claims on synthetic ledgers under a declared single-statement snapshot', () => {
  it('F1 only a full refund of all settled money is proven', async () => {
    expect(await claimOf([GBP_REQ], [row(), row({ transaction_type: 'refund', direction: 'debit' })])).toBe('proven_full_refund');
  });
  it('F1b the same ledger on a per-table read is not proven', async () => {
    const r = paymentEvidence(await input([GBP_REQ], [row(), row({ transaction_type: 'refund', direction: 'debit' })], 'per_table'));
    expect(r.requests[0].claim).toBe('full_refund_unproven_snapshot');
  });
  it('F2 a partial refund is a fact, not a refund claim', async () => {
    const r = paymentEvidence(await input([GBP_REQ], [row(), row({ transaction_type: 'partial_refund', direction: 'debit', amount: 50 })])).requests[0];
    expect(r).toMatchObject({ claim: 'partial_refund_fact', netSettled: 100, partialRefundTotal: 50, refundTotal: 0 });
  });
  it('F3 a manual adjustment that moves money is not a refund', async () => {
    expect(await claimOf([GBP_REQ], [row(), row({ transaction_type: 'adjustment', direction: 'debit' })])).toBe('no_evidence');
  });
  it('F4 a manual adjustment next to a full refund leaves the net unknown, so no refund is proven', async () => {
    expect(await claimOf([GBP_REQ], [row(), row({ transaction_type: 'refund', direction: 'debit' }), row({ transaction_type: 'adjustment', direction: 'debit', amount: 0.01 })])).toBe('no_evidence');
  });
  it('F4b a manual adjustment alone, with no refund row, is no_evidence', async () => {
    expect(await claimOf([GBP_REQ], [row(), row({ transaction_type: 'adjustment', direction: 'debit', amount: 0.01 })])).toBe('no_evidence');
  });
  it('F5 a failed refund row is ignored, the money is still settled', async () => {
    const r = paymentEvidence(await input([GBP_REQ], [row(), row({ transaction_type: 'refund', direction: 'debit', status: 'failed' })])).requests[0];
    expect(r).toMatchObject({ claim: 'no_evidence', netSettled: 150, ignoredRows: 1 });
  });
  it('F6 partial and full mixed: partial rows present, so no refund proof', async () => {
    expect(await claimOf([GBP_REQ], [row(), row({ transaction_type: 'partial_refund', direction: 'debit', amount: 50 }), row({ transaction_type: 'refund', direction: 'debit', amount: 100 })])).toBe('no_evidence');
  });
  it('F7 a negative settled amount from known movements is inconsistent even with a refund row', async () => {
    expect(await claimOf([GBP_REQ], [row({ amount: 100 }), row({ transaction_type: 'refund', direction: 'debit', amount: 150 })])).toBe('inconsistent');
  });
  it('F8 a row in another currency than its request is inconsistent', async () => {
    expect(await claimOf([GBP_REQ], [row({ currency: 'EUR' }), row({ transaction_type: 'refund', direction: 'debit' })])).toBe('inconsistent');
  });
  it('F9 a direction that does not match the type is inconsistent', async () => {
    expect(await claimOf([GBP_REQ], [row({ direction: 'debit' }), row({ transaction_type: 'refund', direction: 'debit' })])).toBe('inconsistent');
  });
  it('F10 a transaction type outside the schema enum makes the read invalid', async () => {
    expect(paymentEvidence(await input([GBP_REQ], [row(), row({ transaction_type: 'chargeback', direction: 'debit' })]))).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
  it('F11 no ledger at all is no evidence, never a zero refund', async () => {
    expect(paymentEvidence(await input([GBP_REQ], [])).requests[0]).toMatchObject({ claim: 'no_evidence', creditTotal: 0, refundTotal: 0, netSettled: 0 });
  });
});

describe('F: several currencies never combine into one claim', () => {
  let result: ReturnType<typeof paymentEvidence>;
  beforeAll(async () => {
    result = paymentEvidence(await input([GBP_REQ, EUR_REQ], [row(), row({ transaction_type: 'refund', direction: 'debit' }), row({ payment_request_id: EUR, currency: 'EUR', amount: 100 })]));
  });
  it('F12 the GBP refund is proven, the EUR request stays no_evidence', async () => {
    expect(result.requests.find((r) => r.requestId === GBP)?.claim).toBe('proven_full_refund');
    expect(result.requests.find((r) => r.requestId === EUR)?.claim).toBe('no_evidence');
  });
  it('F13 facts are kept per currency and not added across currencies', async () => {
    expect(result.currencies).toEqual({
      GBP: { creditTotal: 150, refundTotal: 150, partialRefundTotal: 0, netSettled: 0, unknownMovementRows: 0 },
      EUR: { creditTotal: 100, refundTotal: 0, partialRefundTotal: 0, netSettled: 100, unknownMovementRows: 0 },
    });
  });
  it('F14 the project-level status is never asserted by this model', async () => {
    expect(result.projectStatusClaim).toBe('not_asserted');
  });
});

describe('F: completeness; an unproven read is reported as incomplete, never as zero', () => {
  it('F15 a request list shorter than its exact count is incomplete', async () => {
    expect(paymentEvidence(await singleStatementRead(payloadOf([GBP_REQ], [], 2, 0))))
      .toMatchObject({ complete: false, incompleteReason: 'requests_incomplete', requests: [] });
  });
  it('F16 a ledger shorter than its exact count is incomplete even with a full refund row', async () => {
    expect(paymentEvidence(await singleStatementRead(payloadOf([GBP_REQ], [row(), row({ transaction_type: 'refund', direction: 'debit' })], 1, 201))))
      .toMatchObject({ complete: false, incompleteReason: 'ledger_incomplete' });
  });
  it('F17 a missing count is incomplete', async () => {
    expect(paymentEvidence(await singleStatementRead(payloadOf([GBP_REQ], [], null as any, 0))).incompleteReason).toBe('requests_incomplete');
  });
  it('F18 a ledger row for a request outside the read is incomplete', async () => {
    expect(paymentEvidence(await input([GBP_REQ], [row({ payment_request_id: OTHER })]))).toMatchObject({ complete: false, incompleteReason: 'unattributed_row' });
  });
  it('F19 an empty project is complete with no claims', async () => {
    expect(paymentEvidence(await input([], []))).toMatchObject({ complete: true, requests: [], currencies: {} });
  });
});

describe('E: read through the HEAD payment API (fake client, one request per table)', () => {
  it('E1 a full refund read from two tables is reported as unproven, not proven', async () => {
    const client = fakeClient({ payment_requests: [{ ...GBP_REQ, project_id: 'proj-1' }], payment_transactions: [{ ...row(), id: nextId() }, { ...row({ transaction_type: 'refund', direction: 'debit' }), id: nextId() }] });
    const read = await createPaymentApi(client).listProjectPaymentEvidence('proj-1');
    expect(paymentEvidence(read).snapshot).toBe('per_table');
    expect(paymentEvidence(read).requests[0].claim).toBe('full_refund_unproven_snapshot');
  });
  it('E2 a server row cap on the request list makes the read incomplete', async () => {
    const client = fakeClient({ payment_requests: [{ ...GBP_REQ, project_id: 'proj-1' }, { ...GBP_REQ, id: REQ2, project_id: 'proj-1' }], payment_transactions: [] }, { maxRows: { payment_requests: 1 } });
    const read = await createPaymentApi(client).listProjectPaymentEvidence('proj-1');
    expect(paymentEvidence(read)).toMatchObject({ complete: false, incompleteReason: 'requests_incomplete' });
  });
  it('E3 a server row cap on the ledger makes the read incomplete, even with a refund row visible', async () => {
    const ledger = [{ ...row({ amount: 0.01 }), id: nextId() }, ...Array.from({ length: 200 }, () => ({ ...row({ transaction_type: 'refund', direction: 'debit', amount: 0.01 }), id: nextId() }))];
    const client = fakeClient({ payment_requests: [{ ...GBP_REQ, project_id: 'proj-1' }], payment_transactions: ledger }, { maxRows: { payment_transactions: 200 } });
    const read = await createPaymentApi(client).listProjectPaymentEvidence('proj-1');
    expect(read.ledger?.length).toBe(200);
    expect(read.ledgerCount).toBe(201);
    expect(paymentEvidence(read)).toMatchObject({ complete: false, incompleteReason: 'ledger_incomplete' });
  });
  it('E4 a missing count is incomplete, not zero', async () => {
    const client = fakeClient({ payment_requests: [{ ...GBP_REQ, project_id: 'proj-1' }], payment_transactions: [] }, { noCountHeader: true });
    expect(paymentEvidence(await createPaymentApi(client).listProjectPaymentEvidence('proj-1')).complete).toBe(false);
  });
  it('E5 an empty project reads as complete with no requests', async () => {
    const read = await createPaymentApi(fakeClient({ payment_requests: [], payment_transactions: [] })).listProjectPaymentEvidence('proj-1');
    expect(paymentEvidence(read)).toMatchObject({ complete: true, requests: [] });
  });
});

describe('R: the existing listProjectPaymentRequests is unchanged (baseline from the r18 probe)', () => {
  const REQ_ROW = { id: GBP, session_id: null, purpose: 'deposit', amount: 150, currency: 'GBP', status: 'paid', created_at: '2026-12-01T10:00:00Z', project_id: 'proj-1' };
  const TX = (o: Record<string, any>) => ({ payment_request_id: GBP, transaction_type: 'payment', direction: 'credit', amount: 150, currency: 'GBP', status: 'succeeded', recorded_by_kind: 'webhook', provider: 'monzo', ...o });
  const scenario = (txs: any[]) => createPaymentApi(fakeClient({ payment_requests: [REQ_ROW], payment_transactions: txs }))
    .listProjectPaymentRequests('proj-1').then((rows) => rows[0]);
  it('R1 S-A full refund: net 0, outstanding 150', async () => {
    expect(await scenario([TX({}), TX({ transaction_type: 'refund', direction: 'debit' })])).toMatchObject({ net_paid: 0, outstanding_amount: 150 });
  });
  it('R2 S-B adjustment debit: same view as S-A (the existing view cannot tell them apart)', async () => {
    expect(await scenario([TX({}), TX({ transaction_type: 'adjustment', direction: 'debit' })])).toMatchObject({ net_paid: 0, outstanding_amount: 150 });
  });
  it('R3 S-C partial 50: net 100, outstanding 50', async () => {
    expect(await scenario([TX({}), TX({ transaction_type: 'partial_refund', direction: 'debit', amount: 50 })])).toMatchObject({ net_paid: 100, outstanding_amount: 50 });
  });
  it('R4 S-D negative net: net 0, outstanding 200', async () => {
    expect(await scenario([TX({ amount: 100 }), TX({ transaction_type: 'adjustment', direction: 'debit' })])).toMatchObject({ net_paid: 0, outstanding_amount: 200 });
  });
  it('R5 S-E failed refund: net 150, outstanding 0', async () => {
    expect(await scenario([TX({}), TX({ transaction_type: 'refund', direction: 'debit', status: 'failed' })])).toMatchObject({ net_paid: 150, outstanding_amount: 0 });
  });
});
