// Checks on the outputs of the local PostgreSQL 16.15 run (see payment-evidence-engine-fixture.ts).
// Synthetic data only. The captures come from one SQL statement (single-statement contract) or from
// the per-table client shape, against the real 0018 DDL with stubbed dependencies.
import { describe, expect, it } from 'vitest';
import { ENGINE_CAPTURES as E } from './payment-evidence-engine-fixture';
import { paymentEvidence, perTableRead, readProjectEvidenceSingleStatement } from '../lib/payment-evidence';
import { readerPayload, singleStatementRead, TEST_PROJECT, transportReturning } from './evidence-reader-helper';

const cap = (name: keyof typeof E) => JSON.parse(JSON.stringify(E[name])) as any;
const byId = (ev: { requests: { requestId: string }[] }, suffix: string) => ev.requests.find((r) => r.requestId.endsWith(suffix));
const R1 = '000000000001';
const R2 = '000000000002';
const R3 = '000000000003';
const R4 = '000000000004';
const R5 = '000000000005';
const contractRead = (name: keyof typeof E) => singleStatementRead(cap(name));
const perTableFrom = (a: any, b: any) => perTableRead({ requests: a.requests, requestCount: a.request_count, ledger: b.ledger, ledgerCount: b.ledger_count });

describe('G: real engine output, one statement', () => {
  it('G1 project P1 for the artist: both requests, exact counts, facts and claims from one snapshot', async () => {
    const r = paymentEvidence(await contractRead('S0_candidate_P1_viewerA'));
    expect(r).toMatchObject({ complete: true, snapshot: 'single_statement', netSnapshotProven: true, incompleteReason: null });
    expect(byId(r, R1)).toMatchObject({ claim: 'partial_refund_fact', netSettled: 150, partialRefundTotal: 50 });
    expect(byId(r, R2)).toMatchObject({ claim: 'proven_full_refund', netSettled: 0, refundTotal: 100 });
  });
  it('G2 another artist without finance rights: the r21 capture holds no rows of P1; through the door that is no_access', async () => {
    expect(JSON.stringify(cap('S0_candidate_P1_viewerB_rls_denied'))).not.toMatch(/000000000001/);
    const out = await readProjectEvidenceSingleStatement(transportReturning(readerPayload(cap('S0_candidate_P1_viewerB_rls_denied'), { access: { finance_view: false } })), TEST_PROJECT);
    expect(out).toEqual({ status: 'no_access', read: null, evidence: null, errorCode: null });
  });
  it('G3 project isolation: P2 and another artist\'s project never carry P1 rows', async () => {
    const p2 = paymentEvidence(await contractRead('S0_candidate_P2_viewerA'));
    expect(p2.requests.map((r) => r.requestId.slice(-12))).toEqual([R3]);
    expect(p2.currencies.GBP.netSettled).toBe(500);
    expect(JSON.stringify(cap('S0_candidate_P2_viewerA'))).not.toMatch(/000000000001|000000000002/);
    const p3 = paymentEvidence(await contractRead('S0_candidate_P3_viewerB'));
    expect(p3.requests.map((r) => r.requestId.slice(-12))).toEqual([R4]);
  });
  it('G4 a writer commits while the statement runs: the statement sees neither the new request nor the new refund', async () => {
    const r = paymentEvidence(await contractRead('S1_single_during_commit'));
    expect(r.complete).toBe(true);
    expect(r.requests.map((x) => x.requestId.slice(-12))).toEqual([R1, R2]);
    expect(byId(r, R1)).toMatchObject({ claim: 'partial_refund_fact', netSettled: 150 });
    expect(JSON.stringify(cap('S1_single_during_commit'))).not.toMatch(/000000000005|000000000007|000000000008/);
  });
  it('G5 the control read after the commit sees the new state; a partial plus a full refund is not claimed (conservative)', async () => {
    const r = paymentEvidence(await contractRead('S1_control_single_after_commit'));
    expect(r.requests).toHaveLength(3);
    expect(byId(r, R1)).toMatchObject({ claim: 'no_evidence', netSettled: 0 });
    expect(byId(r, R5)).toMatchObject({ claim: 'no_evidence', netSettled: 80 });
  });
});

describe('G: per-table reads of the same database', () => {
  it('G6 two statements straddling a commit: the net is shown, but it is not a snapshot fact', async () => {
    const a = cap('S2_per_table_A_requests');
    const b = cap('S2_per_table_B_ledger_keyed_by_A_ids');
    const r = paymentEvidence(perTableFrom(a, b));
    expect(r).toMatchObject({ complete: true, snapshot: 'per_table', netSnapshotProven: false });
    // The request row was read before the commit (partially_paid); the ledger after it (net 0). The two disagree.
    expect(a.requests.find((x: any) => x.id.endsWith(R1)).status).toBe('partially_paid');
    expect(byId(r, R1)).toMatchObject({ netSettled: 0, claim: 'no_evidence' });
  });
  it('G7 a ledger read by project join sees the new request the first read did not: unattributed, so incomplete', async () => {
    const a = cap('S2_per_table_A_requests');
    const b = cap('S2_per_table_B_ledger_project_scoped');
    expect(paymentEvidence(perTableFrom(a, b))).toMatchObject({ complete: false, incompleteReason: 'unattributed_row', requests: [] });
  });
  it('G8 a request list cut by a row limit (rows 1, count 2) is incomplete', async () => {
    expect(paymentEvidence(await contractRead('S3_variant_rows_limited_P1'))).toMatchObject({ complete: false, incompleteReason: 'requests_incomplete' });
  });
});

describe('G: engine rows that the validator must treat as unknown or ignored', () => {
  it('G9 an adjustment credit on R2 (the database would add 10): R2 has no net, R1 keeps its own, the currency net is unknown', async () => {
    const r = paymentEvidence(await contractRead('S4_adjustment_credit_R2'));
    expect(r.complete).toBe(true);
    expect(byId(r, R2)).toMatchObject({ claim: 'no_evidence', netSettled: null, unknownMovementRows: 1 });
    expect(byId(r, R1)).toMatchObject({ netSettled: 150 });
    expect(r.currencies.GBP).toMatchObject({ netSettled: null, unknownMovementRows: 1 });
  });
  it('G10 a failed partial refund on R1 is ignored and counted, the net is unchanged', async () => {
    const r = paymentEvidence(await contractRead('S4_failed_partial_refund_R1'));
    expect(byId(r, R1)).toMatchObject({ claim: 'partial_refund_fact', netSettled: 150, ignoredRows: 1 });
  });
});

describe('G: corruptions of a real payload that the database guards would refuse (validator still refuses them)', () => {
  const base = () => cap('S0_candidate_P1_viewerA');
  it('G11 a ledger row in another currency than its request: no net for R1, and the GBP currency net is unknown', async () => {
    const p = base();
    p.ledger.find((x: any) => x.transaction_type === 'partial_refund').currency = 'EUR';
    const r = paymentEvidence(await singleStatementRead(p));
    expect(byId(r, R1)).toMatchObject({ claim: 'inconsistent', netSettled: null });
    expect(r.currencies.GBP.netSettled).toBeNull();
  });
  it('G12 a partial refund with the credit direction: no net for R1', async () => {
    const p = base();
    p.ledger.find((x: any) => x.transaction_type === 'partial_refund').direction = 'credit';
    expect(byId(paymentEvidence(await singleStatementRead(p)), R1)).toMatchObject({ claim: 'inconsistent', netSettled: null });
  });
  it('G13 a partial refund larger than the credit: negative net, shown as unknown, not -50', async () => {
    const p = base();
    p.ledger.find((x: any) => x.transaction_type === 'partial_refund').amount = 250;
    expect(byId(paymentEvidence(await singleStatementRead(p)), R1)).toMatchObject({ claim: 'inconsistent', netSettled: null });
  });
});
