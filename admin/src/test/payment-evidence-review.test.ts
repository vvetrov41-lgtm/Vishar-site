// Reproduction of the review findings on the r19 candidate, plus the target contract.
// Synthetic data only. Each Rep test fails on r19 for the stated reason; Keep tests describe what must still hold.
import { describe, expect, it } from 'vitest';
import { createPaymentApi } from '../lib/payment-api';
import { paymentEvidence, perTableRead } from '../lib/payment-evidence';
import { singleStatementRead } from './evidence-reader-helper';

const GBP = '11111111-1111-4111-8111-111111111111';
const DUP = '55555555-5555-4555-8555-555555555555';
const REQ = { id: GBP, purpose: 'deposit', amount: 150, currency: 'GBP', status: 'paid' };
let seq = 0;
const nextId = () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++seq).padStart(12, '0')}`;
const row = (o: Record<string, any>) => ({ id: nextId(), payment_request_id: GBP, transaction_type: 'payment', direction: 'credit', amount: 150, currency: 'GBP', status: 'succeeded', ...o });
// Single-statement read from the contract payload (the only way to get a single_statement read).
const payloadOf = (requests: any[], ledger: any[], requestCount = requests.length, ledgerCount = ledger.length) => ({
  snapshot: '1073:1073:', requests, request_count: requestCount, ledger, ledger_count: ledgerCount,
});
const ledgerOf = (rows: any[]) => singleStatementRead(payloadOf([REQ], rows));

// Fake client that records each HTTP-like call; a count is returned in the same response as the rows.
function fakeDb(tables: Record<string, any[]>, opts: { maxRows?: Record<string, number>; noCountHeader?: boolean } = {}) {
  const calls: { table: string; head: boolean; count: string | null }[] = [];
  const from = (table: string) => {
    let rows = [...tables[table]];
    let cols: string[] | null = null;
    const call = { table, head: false, count: null as string | null };
    calls.push(call);
    const api: any = {
      select(s: string, o?: { count?: string; head?: boolean }) { cols = s.split(',').map((c) => c.trim()); call.count = o?.count ?? null; call.head = !!o?.head; return api; },
      eq(c: string, v: any) { rows = rows.filter((r) => r[c] === v); return api; },
      in(c: string, vs: any[]) { rows = rows.filter((r) => vs.includes(r[c])); return api; },
      order() { return api; },
      limit() { return api; },
      then(resolve: (v: any) => void) {
        const cap = opts.maxRows?.[table] ?? Infinity;
        const data = call.head ? null : rows.slice(0, cap).map((r) => Object.fromEntries((cols ?? Object.keys(r)).map((c) => [c, r[c]])));
        const count = call.count && !opts.noCountHeader ? rows.length : null;
        resolve({ data, error: null, count });
      },
    };
    return api;
  };
  return { client: { from }, calls };
}

const TX = (o: Record<string, any>) => ({ id: nextId(), payment_request_id: GBP, transaction_type: 'payment', direction: 'credit', amount: 150, currency: 'GBP', status: 'succeeded', ...o });
const REQ_ROW = { id: GBP, purpose: 'deposit', amount: 150, currency: 'GBP', status: 'paid', project_id: 'proj-1' };

describe('Rep1: rows and exact count come from one request per table', () => {
  it('payment_requests is read by one call with the count in the same response', async () => {
    const db = fakeDb({ payment_requests: [REQ_ROW], payment_transactions: [TX({})] });
    await createPaymentApi(db.client as any).listProjectPaymentEvidence('proj-1');
    expect(db.calls.filter((c) => c.table === 'payment_requests')).toEqual([{ table: 'payment_requests', head: false, count: 'exact' }]);
  });
  it('payment_transactions is read by one call with the count in the same response', async () => {
    const db = fakeDb({ payment_requests: [REQ_ROW], payment_transactions: [TX({})] });
    await createPaymentApi(db.client as any).listProjectPaymentEvidence('proj-1');
    expect(db.calls.filter((c) => c.table === 'payment_transactions')).toEqual([{ table: 'payment_transactions', head: false, count: 'exact' }]);
  });
});

describe('Rep2: two table reads are not one snapshot, so no full refund is asserted', () => {
  it('the read declares a per-table snapshot', async () => {
    const db = fakeDb({ payment_requests: [REQ_ROW], payment_transactions: [TX({}), TX({ transaction_type: 'refund', direction: 'debit' })] });
    const read = await createPaymentApi(db.client as any).listProjectPaymentEvidence('proj-1');
    expect(paymentEvidence(read).snapshot).toBe('per_table');
  });
  it('a full refund read from two tables is not claimed as proven', async () => {
    const db = fakeDb({ payment_requests: [REQ_ROW], payment_transactions: [TX({}), TX({ transaction_type: 'refund', direction: 'debit' })] });
    const read = await createPaymentApi(db.client as any).listProjectPaymentEvidence('proj-1');
    expect(paymentEvidence(read).requests[0].claim).toBe('full_refund_unproven_snapshot');
  });
});

describe('Rep3: unknown adjustments never change the net', () => {
  it('an unknown credit adjustment is not subtracted as a debit (net stays unknown)', async () => {
    const r = paymentEvidence(await ledgerOf([row({}), row({ id: nextId(), transaction_type: 'adjustment', direction: 'credit', amount: 10 })]));
    expect(r.requests[0]).toMatchObject({ netSettled: null, claim: 'no_evidence' });
  });
  it('an unknown debit adjustment yields no net, not a false one', async () => {
    const r = paymentEvidence(await ledgerOf([row({}), row({ id: nextId(), transaction_type: 'adjustment', direction: 'debit', amount: 150 })]));
    expect(r.requests[0]).toMatchObject({ netSettled: null, claim: 'no_evidence' });
  });
  it('a refund next to an unknown credit adjustment is not a proven full refund', async () => {
    const r = paymentEvidence(await ledgerOf([row({}), row({ id: nextId(), transaction_type: 'refund', direction: 'debit' }), row({ id: nextId(), transaction_type: 'adjustment', direction: 'credit', amount: 10 })]));
    expect(r.requests[0].claim).not.toBe('proven_full_refund');
    expect(r.requests[0].claim).not.toBe('full_refund_unproven_snapshot');
  });
});

describe('Rep4: invalid values are rejected before any aggregate, not coerced to zero', () => {
  it('a null ledger amount is invalid, not zero', async () => {
    const db = fakeDb({ payment_requests: [REQ_ROW], payment_transactions: [TX({ amount: null })] });
    const read = await createPaymentApi(db.client as any).listProjectPaymentEvidence('proj-1');
    expect(paymentEvidence(read)).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
  it('a null request amount is invalid, not zero', async () => {
    const db = fakeDb({ payment_requests: [{ ...REQ_ROW, amount: null }], payment_transactions: [] });
    const read = await createPaymentApi(db.client as any).listProjectPaymentEvidence('proj-1');
    expect(paymentEvidence(read)).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
  it('a negative amount is invalid', async () => {
    expect(paymentEvidence(await ledgerOf([row({ amount: -5 })]))).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
  it('a non-numeric amount is invalid', async () => {
    expect(paymentEvidence(await ledgerOf([row({ amount: 'abc' })]))).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
  it('an amount with three decimals is invalid for numeric(12,2)', async () => {
    expect(paymentEvidence(await ledgerOf([row({ amount: 150.005 })]))).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
  it('a lower-case currency is invalid', async () => {
    expect(paymentEvidence(await ledgerOf([row({ currency: 'gbp' })]))).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
  it('a transaction type outside the enum is invalid, not treated as a movement', async () => {
    expect(paymentEvidence(await ledgerOf([row({}), row({ id: nextId(), transaction_type: 'chargeback', direction: 'debit' })]))).toMatchObject({ complete: false, incompleteReason: 'invalid_row' });
  });
});

describe('Rep5: duplicates are rejected before aggregation', () => {
  it('a duplicate ledger id is incomplete', async () => {
    const r = paymentEvidence(await ledgerOf([row({ id: DUP }), row({ id: DUP })]));
    expect(r).toMatchObject({ complete: false, incompleteReason: 'duplicate_row' });
  });
  it('a duplicate request id is incomplete', async () => {
    const r = paymentEvidence(await singleStatementRead(payloadOf([REQ, REQ], [], 2, 0)));
    expect(r).toMatchObject({ complete: false, incompleteReason: 'duplicate_row' });
  });
});

describe('Keep: the proof logic still holds on a declared single-statement snapshot (future SQL contract)', () => {
  it('a full refund of all settled money is proven when the snapshot is single-statement', async () => {
    expect(paymentEvidence(await ledgerOf([row({}), row({ id: nextId(), transaction_type: 'refund', direction: 'debit' })])).requests[0].claim).toBe('proven_full_refund');
  });
  it('a partial refund stays a fact on either snapshot', async () => {
    const rows = [row({}), row({ id: nextId(), transaction_type: 'partial_refund', direction: 'debit', amount: 50 })];
    const r = paymentEvidence(perTableRead({ requests: [REQ], requestCount: 1, ledger: rows, ledgerCount: rows.length }));
    expect(r.requests[0]).toMatchObject({ claim: 'partial_refund_fact', netSettled: 100 });
  });
});
