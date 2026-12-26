// Boundary of snapshot authority and of unknown nets. Synthetic fixtures only (invented UUIDs).
import { describe, expect, it } from 'vitest';
import { paymentEvidence, perTableRead, readProjectEvidenceSingleStatement } from '../lib/payment-evidence';
import { readerPayload, singleStatementRead, TEST_PROJECT, transportReturning } from './evidence-reader-helper';

const GBP = '11111111-1111-4111-8111-111111111111';
const GBP2 = '44444444-4444-4444-8444-444444444444';
const REQ = { id: GBP, purpose: 'deposit', amount: 200, currency: 'GBP', status: 'partially_paid' };
const REQ2 = { id: GBP2, purpose: 'deposit', amount: 100, currency: 'GBP', status: 'pending' };
let seq = 0;
const nextId = () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++seq).padStart(12, '0')}`;
const row = (o: Record<string, any> = {}) => ({
  id: nextId(), payment_request_id: GBP, transaction_type: 'manual_payment', direction: 'credit', amount: 200,
  currency: 'GBP', status: 'succeeded', ...o,
});
const refund = (amount: number, o: Record<string, any> = {}) => row({ transaction_type: 'refund', direction: 'debit', amount, ...o });
const payload = (requests: any[], ledger: any[], over: Record<string, any> = {}) => ({
  snapshot: '1073:1073:', requests, request_count: requests.length,
  ledger, ledger_count: ledger.length, ...over,
});

describe('B: snapshot authority comes only from the contract payload', () => {
  it('B1 a caller object that says single_statement is still per_table', async () => {
    const literal = { snapshot: 'single_statement', requests: [REQ], requestCount: 1, ledger: [row(), refund(200)], ledgerCount: 2 } as any;
    const r = paymentEvidence(literal);
    expect(r.snapshot).toBe('per_table');
    expect(r.netSnapshotProven).toBe(false);
    expect(r.requests[0].claim).toBe('full_refund_unproven_snapshot');
  });
  it('B2 a copy of an authoritative read loses its mark and is per_table', async () => {
    const read = await singleStatementRead(payload([REQ], [row(), refund(200)]));
    expect(paymentEvidence(read)).toMatchObject({ snapshot: 'single_statement', netSnapshotProven: true });
    expect(paymentEvidence(read).requests[0].claim).toBe('proven_full_refund');
    const copy = { ...read };
    expect(paymentEvidence(copy).snapshot).toBe('per_table');
    expect(paymentEvidence(copy).requests[0].claim).toBe('full_refund_unproven_snapshot');
  });
  it('B3 a payload without the contract marker and attestation gets no evidence and no amounts', async () => {
    const body = payload([REQ], [row(), refund(200)]);
    const out = await readProjectEvidenceSingleStatement(transportReturning(body), TEST_PROJECT);
    expect(out).toEqual({ status: 'reader_unattested', read: null, evidence: null, errorCode: null });
    expect(JSON.stringify(out)).not.toMatch(/200/);
  });
  it('B4 a malformed snapshot id from an attested reader gets no evidence', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(readerPayload(payload([REQ], [], { snapshot: 'yes' }))), TEST_PROJECT);
    expect(out).toMatchObject({ status: 'reader_payload_invalid', read: null, evidence: null });
  });
  it('B5 a payload with fewer request rows than its count is incomplete, not partial', async () => {
    expect(paymentEvidence(await singleStatementRead(payload([REQ], [], { request_count: 2 })))).toMatchObject({ complete: false, incompleteReason: 'requests_incomplete' });
  });
  it('B6 a payload with fewer ledger rows than its count is incomplete, even when a refund is visible', async () => {
    expect(paymentEvidence(await singleStatementRead(payload([REQ], [row(), refund(200)], { ledger_count: 3 })))).toMatchObject({ complete: false, incompleteReason: 'ledger_incomplete' });
  });
});

describe('N: an unknown, inconsistent or negative movement makes the net unknown, not a partial figure', () => {
  it('N1 a row in another currency: the request net and the currency net are both unknown; a clean request in the same currency keeps its own net', async () => {
    const r = paymentEvidence(await singleStatementRead(payload([REQ, REQ2], [row(), row({ currency: 'EUR' }), row({ payment_request_id: GBP2, amount: 100 })])));
    expect(r.requests.find((x) => x.requestId === GBP)).toMatchObject({ claim: 'inconsistent', netSettled: null });
    expect(r.requests.find((x) => x.requestId === GBP2)).toMatchObject({ claim: 'no_evidence', netSettled: 100 });
    expect(r.currencies.GBP.netSettled).toBeNull();
  });
  it('N2 a refund with the credit direction: no net, and the currency net is unknown', async () => {
    const r = paymentEvidence(await singleStatementRead(payload([REQ], [row(), refund(50, { direction: 'credit' })])));
    expect(r.requests[0]).toMatchObject({ claim: 'inconsistent', netSettled: null });
    expect(r.currencies.GBP.netSettled).toBeNull();
  });
  it('N3 a negative net from known rows: no net is shown (not -50)', async () => {
    const r = paymentEvidence(await singleStatementRead(payload([REQ], [row(), row({ transaction_type: 'partial_refund', direction: 'debit', amount: 250 })])));
    expect(r.requests[0]).toMatchObject({ claim: 'inconsistent', netSettled: null });
  });
  it('N4 an unknown adjustment: that request has no net, a clean request in the same currency keeps its own, the currency net is unknown', async () => {
    const r = paymentEvidence(await singleStatementRead(payload([REQ, REQ2], [row(), row({ transaction_type: 'adjustment', direction: 'debit', amount: 10 }), row({ payment_request_id: GBP2, amount: 100 })])));
    expect(r.requests.find((x) => x.requestId === GBP)).toMatchObject({ claim: 'no_evidence', netSettled: null, unknownMovementRows: 1 });
    expect(r.requests.find((x) => x.requestId === GBP2)).toMatchObject({ netSettled: 100 });
    expect(r.currencies.GBP).toMatchObject({ netSettled: null, unknownMovementRows: 1 });
  });
  it('N5 across every inconsistent case, no request reports a net unless the net is known and not negative', async () => {
    const cases = [
      [row({ currency: 'EUR' }), refund(200)],
      [row(), refund(50, { direction: 'credit' })],
      [row(), row({ transaction_type: 'partial_refund', direction: 'debit', amount: 250 })],
      [row(), row({ transaction_type: 'adjustment', direction: 'credit', amount: 10 })],
    ];
    for (const ledger of cases) {
      const r = paymentEvidence(await singleStatementRead(payload([REQ], ledger)));
      expect(r.requests[0].claim === 'inconsistent' || r.requests[0].claim === 'no_evidence').toBe(true);
      expect(r.requests[0].netSettled).toBeNull();
      expect(r.currencies.GBP.netSettled).toBeNull();
    }
  });
  it('N6 a per-table read reports the same arithmetic but declares that the net is not a snapshot fact', async () => {
    const rows = [row(), row({ transaction_type: 'partial_refund', direction: 'debit', amount: 50 })];
    const r = paymentEvidence(perTableRead({ requests: [REQ], requestCount: 1, ledger: rows, ledgerCount: 2 }));
    expect(r).toMatchObject({ complete: true, snapshot: 'per_table', netSnapshotProven: false });
    expect(r.requests[0]).toMatchObject({ claim: 'partial_refund_fact', netSettled: 150 });
  });
});
