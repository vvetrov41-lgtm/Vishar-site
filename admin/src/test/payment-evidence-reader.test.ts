// The reader binding: real bytes are sealed as a single_statement read only when they come through the
// pinned RPC and carry the pinned attestation. Synthetic data only. The Q_* captures are what the draft
// function public.payment_evidence_snapshot_v1(uuid) returned in the local PostgreSQL 16.15 cluster, or the
// SQLSTATE and message psql reported (see r22-engine/run_engine.py). The scratch function is NOT a migration.
import { describe, expect, it, vi } from 'vitest';
import { createPaymentApi } from '../lib/payment-api';
import {
  EVIDENCE_CONTRACT,
  EVIDENCE_READER_RPC,
  PINNED_READER,
  paymentEvidence,
  readProjectEvidenceSingleStatement,
} from '../lib/payment-evidence';
import { ENGINE_CAPTURES as E } from './payment-evidence-engine-fixture';
import { READER_CAPTURES as C } from './payment-evidence-reader-fixture';
import { TEST_PROJECT, readerPayload, transportReturning } from './evidence-reader-helper';

const P1 = 'd0000000-0000-4000-8000-0000000000a1';
const P2 = 'd0000000-0000-4000-8000-0000000000a2';
const cap = (name: keyof typeof C) => JSON.parse(JSON.stringify(C[name])) as any;
const errOf = (name: keyof typeof C) => ({ code: cap(name).error.sqlstate, message: cap(name).error.message });
const reqSuffix = (ev: { requests: { requestId: string }[] }) => ev.requests.map((r) => r.requestId.slice(-12));
const R1 = '000000000001';
const R2 = '000000000002';
const R3 = '000000000003';

describe('R: real reader bytes through the pinned door', () => {
  it('R1 project P1 for its artist: sealed as single_statement with the engine claims', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_OK_P1_viewerA')), P1);
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(out.evidence).toMatchObject({ complete: true, snapshot: 'single_statement', netSnapshotProven: true });
    const r1 = out.evidence.requests.find((r) => r.requestId.endsWith(R1));
    const r2 = out.evidence.requests.find((r) => r.requestId.endsWith(R2));
    expect(r1).toMatchObject({ claim: 'partial_refund_fact', netSettled: 150, partialRefundTotal: 50 });
    expect(r2).toMatchObject({ claim: 'proven_full_refund', netSettled: 0, refundTotal: 100 });
  });

  it('R2 the reader returns the same rows as the r21 statement for the same project and viewer', () => {
    const a = cap('Q_OK_P1_viewerA');
    const b = JSON.parse(JSON.stringify(E.S0_candidate_P1_viewerA)) as any;
    expect(a.requests).toEqual(b.requests);
    expect(a.ledger).toEqual(b.ledger);
    expect([a.request_count, a.ledger_count]).toEqual([b.request_count, b.ledger_count]);
  });

  it('R3 project isolation: P2 carries only its own request', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_OK_P2_viewerA')), P2);
    expect(out.status).toBe('ok');
    expect(out.evidence && reqSuffix(out.evidence)).toEqual([R3]);
    expect(JSON.stringify(cap('Q_OK_P2_viewerA'))).not.toMatch(/000000000001|000000000002/);
  });

  it('R4 another artist: finance_view is false and the outcome is no_access, not an empty read', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_DENIED_P1_viewerB_project_invisible')), P1);
    expect(out).toEqual({ status: 'no_access', read: null, evidence: null, errorCode: null });
  });

  it('R5 the pinned RPC is called once, with the lower-cased project id and nothing else', async () => {
    const transport = vi.fn(async () => ({ data: cap('Q_OK_P1_viewerA'), error: null }));
    await readProjectEvidenceSingleStatement(transport, P1.toUpperCase());
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(EVIDENCE_READER_RPC, { p_project_id: P1 });
    expect(EVIDENCE_READER_RPC).toBe('payment_evidence_snapshot_v1');
  });

  it('R6 an invalid project id never reaches the transport', async () => {
    const transport = vi.fn(async () => ({ data: cap('Q_OK_P1_viewerA'), error: null }));
    for (const bad of ['', 'x', "d0000000-0000-4000-8000-0000000000a1'; select 1", ' ' + P1, null as any, 42 as any]) {
      expect(await readProjectEvidenceSingleStatement(transport, bad)).toEqual({ status: 'invalid_project_id', read: null, evidence: null, errorCode: null });
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it('R7 the pinned definition equals the attestation the healthy reader reported', () => {
    const r = cap('Q_OK_P1_viewerA').reader;
    expect({ name: r.name, bodyMd5: r.body_md5, securityDefiner: r.security_definer, volatility: r.volatility, config: r.config }).toEqual({
      name: PINNED_READER.name, bodyMd5: PINNED_READER.bodyMd5, securityDefiner: PINNED_READER.securityDefiner,
      volatility: PINNED_READER.volatility, config: [...PINNED_READER.config],
    });
    expect(Object.isFrozen(PINNED_READER)).toBe(true);
    expect(cap('Q_OK_P1_viewerA').contract).toBe(EVIDENCE_CONTRACT);
  });
});

describe('X: an unverifiable or wrong source gives a status and no amounts', () => {
  const noAmounts = (out: unknown) => {
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/amount|Total|netSettled|e0000000/);
  };

  it('X1 a replaced function body (project filter removed) is rejected by its hash', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_TAMPER_no_project_filter_P1_viewerA')), P1);
    expect(out).toEqual({ status: 'reader_definition_mismatch', read: null, evidence: null, errorCode: null });
    expect(cap('Q_TAMPER_no_project_filter_P1_viewerA').request_count).toBe(3);
    noAmounts(out);
  });

  it('X2 a SECURITY DEFINER copy without the access guard returns rows next to finance_view=false; the door refuses it by attribute', async () => {
    const bytes = cap('Q_DEFINER_without_guard_P1_viewerB');
    expect(bytes.access.finance_view).toBe(false);
    expect(bytes.request_count).toBeGreaterThan(0); // viewer B received artist A's rows
    const out = await readProjectEvidenceSingleStatement(transportReturning(bytes), P1);
    expect(out).toEqual({ status: 'reader_not_invoker', read: null, evidence: null, errorCode: null });
    noAmounts(out);
  });

  it('X3 a different search_path with the same text is rejected', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_CONFIG_search_path_P1_viewerA')), P1);
    expect(out.status).toBe('reader_definition_mismatch');
    noAmounts(out);
  });

  it('X4 a VOLATILE copy of the same text is rejected', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_VOLATILE_P1_viewerA')), P1);
    expect(out.status).toBe('reader_definition_mismatch');
    noAmounts(out);
  });

  it('X5 bytes from the r21 statement carry no attestation and are refused, even for the right project', async () => {
    const r21 = JSON.parse(JSON.stringify(E.S0_candidate_P1_viewerA));
    expect(r21.contract).toBe('r21-single-statement-v1');
    const out = await readProjectEvidenceSingleStatement(transportReturning(r21), P1);
    expect(out).toEqual({ status: 'reader_unattested', read: null, evidence: null, errorCode: null });
    noAmounts(out);
  });

  it('X6 a payload for another project than the one asked for is refused', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_OK_P1_viewerA')), P2);
    expect(out).toEqual({ status: 'project_mismatch', read: null, evidence: null, errorCode: null });
    noAmounts(out);
  });

  it('X7 the function is missing (real 42883, and the same after the function is dropped again): reader_unavailable', async () => {
    for (const name of ['Q_MISSING_before_create', 'Q_ROLLBACK_after_drop'] as const) {
      const out = await readProjectEvidenceSingleStatement(transportReturning(null, errOf(name)), P1);
      expect(out).toEqual({ status: 'reader_unavailable', read: null, evidence: null, errorCode: '42883' });
    }
  });

  it('X8 PostgREST reports an unknown function as PGRST202 (HTTP 404): reader_unavailable', async () => {
    // Wire shape taken from the PostgREST documentation, not captured here: no PostgREST ran in this scratch run.
    const out = await readProjectEvidenceSingleStatement(
      transportReturning(null, { code: 'PGRST202', message: 'Could not find the function public.payment_evidence_snapshot_v1(p_project_id) in the schema cache' }), P1);
    expect(out).toEqual({ status: 'reader_unavailable', read: null, evidence: null, errorCode: 'PGRST202' });
  });

  it('X9 permission denied for anon (real 42501) and any other error: reader_error, error text not returned', async () => {
    const denied = await readProjectEvidenceSingleStatement(transportReturning(null, errOf('Q_ANON_denied')), P1);
    expect(denied).toEqual({ status: 'reader_error', read: null, evidence: null, errorCode: '42501' });
    const other = await readProjectEvidenceSingleStatement(transportReturning(null, { message: 'boom with secrets' }), P1);
    expect(other).toEqual({ status: 'reader_error', read: null, evidence: null, errorCode: null });
    expect(JSON.stringify(other)).not.toMatch(/secrets/);
  });

  it('X10 an error beside data wins: data is not used', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_OK_P1_viewerA'), { code: '57014', message: 'timeout' }), P1);
    expect(out).toMatchObject({ status: 'reader_error', evidence: null, errorCode: '57014' });
  });

  it('X11 a transport that throws or answers with a non-object is reader_error', async () => {
    expect(await readProjectEvidenceSingleStatement(async () => { throw new Error('network'); }, P1)).toMatchObject({ status: 'reader_error', evidence: null });
    expect(await readProjectEvidenceSingleStatement((async () => null) as any, P1)).toMatchObject({ status: 'reader_error', evidence: null });
  });

  it('X12 a payload that is not an object is reader_payload_invalid', async () => {
    for (const data of [null, undefined, 'x', 7, [cap('Q_OK_P1_viewerA')]]) {
      expect(await readProjectEvidenceSingleStatement(transportReturning(data), P1)).toMatchObject({ status: 'reader_payload_invalid', evidence: null });
    }
  });

  it('X13 a malformed attestation block is reader_payload_invalid, not accepted by coercion', async () => {
    for (const reader of [{ ...cap('Q_OK_P1_viewerA').reader, security_definer: 'false' }, { ...cap('Q_OK_P1_viewerA').reader, body_md5: 7 }, { name: PINNED_READER.name }]) {
      const out = await readProjectEvidenceSingleStatement(transportReturning({ ...cap('Q_OK_P1_viewerA'), reader }), P1);
      expect(out).toMatchObject({ status: 'reader_payload_invalid', evidence: null });
    }
  });

  it('X14 a reader field cannot be borrowed from the body: an attested payload with the wrong contract name is unattested', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning({ ...cap('Q_OK_P1_viewerA'), contract: 'r21-single-statement-v1' }), P1);
    expect(out.status).toBe('reader_unattested');
  });

  it('X15 attested bytes with a missing count give incomplete evidence without amounts', async () => {
    const payload = readerPayload({ snapshot: '1073:1073:', requests: cap('Q_OK_P1_viewerA').requests, ledger: [], ledger_count: 0 }, { project_id: P1 });
    const out = await readProjectEvidenceSingleStatement(transportReturning(payload), P1);
    expect(out).toMatchObject({ status: 'ok', evidence: { complete: false, incompleteReason: 'requests_incomplete', requests: [] } });
  });

  it('X16 a read copied out of a sealed outcome is per_table', async () => {
    const out = await readProjectEvidenceSingleStatement(transportReturning(cap('Q_OK_P1_viewerA')), P1);
    if (out.status !== 'ok') throw new Error('unexpected');
    expect(paymentEvidence({ ...out.read }).snapshot).toBe('per_table');
    expect(paymentEvidence(out.read).snapshot).toBe('single_statement');
  });
});

describe('A: "no access" and "no payments" are different outcomes and the difference leaks nothing', () => {
  it('A1 granted and no requests: ok, complete, empty; this is the only empty result that means "no payments"', async () => {
    const bytes = cap('Q_OK_P4_no_payments_viewerA');
    expect(bytes).toMatchObject({ access: { finance_view: true }, request_count: 0, ledger_count: 0 });
    const out = await readProjectEvidenceSingleStatement(transportReturning(bytes), 'd0000000-0000-4000-8000-0000000000a4');
    expect(out).toMatchObject({ status: 'ok', evidence: { complete: true, requests: [], currencies: {} } });
  });

  it('A2 three different reasons for no access give byte-identical payloads apart from the snapshot and the echoed id', () => {
    const names = ['Q_DENIED_P1_viewerB_project_invisible', 'Q_DENIED_P1_viewerA_finance_denied', 'Q_DENIED_unknown_project_viewerA'] as const;
    const norm = (n: keyof typeof C) => { const d = cap(n); delete d.snapshot; delete d.project_id; return d; };
    expect(norm(names[0])).toEqual(norm(names[1]));
    expect(norm(names[0])).toEqual(norm(names[2]));
    expect(C.NONLEAK_denied_cases_identical.identical).toBe(true);
  });

  it('A3 each of the three denied payloads is no_access, with no rows and no amounts', async () => {
    const asks: [keyof typeof C, string][] = [
      ['Q_DENIED_P1_viewerB_project_invisible', P1],
      ['Q_DENIED_P1_viewerA_finance_denied', P1],
      ['Q_DENIED_unknown_project_viewerA', 'd0000000-0000-4000-8000-0000000000ff'],
    ];
    for (const [name, project] of asks) {
      expect(await readProjectEvidenceSingleStatement(transportReturning(cap(name)), project)).toEqual({ status: 'no_access', read: null, evidence: null, errorCode: null });
    }
  });

  it('A4 a reader whose access guard was replaced by a constant true is refused by its hash, even though its bytes say "no payments"', async () => {
    const bytes = cap('Q_TAMPER_access_always_true_P1_viewerB');
    expect(bytes.access.finance_view).toBe(true);
    expect(bytes.request_count).toBe(0);
    expect(await readProjectEvidenceSingleStatement(transportReturning(bytes), P1)).toEqual({ status: 'reader_definition_mismatch', read: null, evidence: null, errorCode: null });
  });

  it('A5 finance_view=false next to rows is a contradiction: reader_payload_invalid, not no_access', async () => {
    const bytes = { ...cap('Q_OK_P1_viewerA'), access: { finance_view: false } };
    expect(await readProjectEvidenceSingleStatement(transportReturning(bytes), P1)).toMatchObject({ status: 'reader_payload_invalid', evidence: null });
  });

  it('A6 a missing or non-boolean access block is reader_payload_invalid', async () => {
    const { access, ...without } = cap('Q_OK_P1_viewerA');
    for (const bytes of [without, { ...without, access: {} }, { ...without, access: { finance_view: 'true' } }, { ...without, access: null }]) {
      expect(await readProjectEvidenceSingleStatement(transportReturning(bytes), P1)).toMatchObject({ status: 'reader_payload_invalid', evidence: null });
    }
  });

  it('A7 bytes of the previous contract (r22 reader) are unattested under this one', async () => {
    expect(JSON.parse(JSON.stringify(C.PREV_r22_R_OK_P1_viewerA)).contract).toBe('r22-evidence-reader-v1');
    expect(await readProjectEvidenceSingleStatement(transportReturning(cap('PREV_r22_R_OK_P1_viewerA')), P1)).toEqual({ status: 'reader_unattested', read: null, evidence: null, errorCode: null });
  });
});

describe('C: the only call site is the payment API, bound to the pinned RPC', () => {
  const SOURCES = import.meta.glob('../**/*.{ts,tsx}', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
  const production = Object.entries(SOURCES).filter(([path]) => !path.startsWith('./') && !path.startsWith('../test/') && !/\.test\.tsx?$/.test(path));

  it('C1 production code outside the module and the payment API never names the door, the RPC or the contract', () => {
    const offenders = production
      .filter(([, text]) => /readProjectEvidenceSingleStatement|payment_evidence_snapshot_v1|r23-evidence-reader-v1/.test(text))
      .map(([path]) => path)
      .sort();
    expect(offenders).toEqual(['../lib/payment-api.ts', '../lib/payment-evidence.ts']);
  });

  it('C2 the door is called exactly once in production, from payment-api.ts', () => {
    const calls = production.flatMap(([path, text]) =>
      path === '../lib/payment-evidence.ts' ? [] : (text.match(/readProjectEvidenceSingleStatement\(/g) ?? []).map(() => path));
    expect(calls).toEqual(['../lib/payment-api.ts']);
  });

  it('C3 the module exports no way to seal a read other than perTableRead and the door', () => {
    const text = SOURCES['../lib/payment-evidence.ts'];
    const exported = [...text.matchAll(/^export (?:async )?(?:function|const|type|interface) (\w+)/gm)].map((m) => m[1]).sort();
    expect(exported).toEqual([
      'CurrencyFacts', 'EVIDENCE_CONTRACT', 'EVIDENCE_READER_RPC', 'EvidenceClaim', 'EvidenceOutcome', 'EvidenceRead',
      'EvidenceReadInput', 'EvidenceTransport', 'IncompleteReason', 'PINNED_READER', 'PaymentEvidence', 'ReaderFailure',
      'RequestEvidence', 'SnapshotKind', 'paymentEvidence', 'perTableRead', 'readProjectEvidenceSingleStatement',
    ]);
  });

  it('C4 readProjectEvidence binds the Supabase client to the pinned RPC and returns evidence', async () => {
    const rpc = vi.fn(async () => ({ data: cap('Q_OK_P1_viewerA'), error: null }));
    const api = createPaymentApi({ rpc } as any);
    const out = await api.readProjectEvidence(P1);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('payment_evidence_snapshot_v1', { p_project_id: P1 });
    expect(out.status).toBe('ok');
  });

  it('C5 before the migration exists the client call gives reader_unavailable and no amounts', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { code: 'PGRST202', message: 'not found' } }));
    const out = await createPaymentApi({ rpc } as any).readProjectEvidence(TEST_PROJECT);
    expect(out).toMatchObject({ status: 'reader_unavailable', read: null, evidence: null });
  });

  it('C6 the only UI consumer is ProjectDepositPanel, through the view helper and readProjectEvidence', () => {
    const users = production.filter(([, text]) => /payment-evidence|readProjectEvidence|listProjectPaymentEvidence/.test(text)).map(([path]) => path).sort();
    expect(users).toEqual(['../components/ProjectDepositPanel.tsx', '../lib/payment-api.ts', '../lib/payment-evidence-view.ts', '../lib/payment-evidence.ts']);
    const callers = production.filter(([, text]) => /\.readProjectEvidence\(/.test(text)).map(([path]) => path);
    expect(callers).toEqual(['../components/ProjectDepositPanel.tsx']);
  });
});
