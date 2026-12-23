// Candidate read model: proof of money movement per payment request (offline, not wired to UI).
//
// It takes rows read by the candidate query and reports facts per request and per currency.
// It is the validation boundary: raw values are checked against the schema contract (0018) before
// any aggregate is computed. Invalid, duplicate, unknown or unattributed data makes the whole read
// incomplete, or the net unknown, never zero and never a partial figure.
//
// Snapshot authority (r22). A read is 'single_statement' only when it was sealed inside
// readProjectEvidenceSingleStatement, which (1) calls one pinned RPC through a caller-supplied
// transport, (2) requires the response to attest the reader definition (name, md5 of the function
// body, SECURITY INVOKER, STABLE, search_path) and match the pinned values, and (3) requires the
// response to echo the requested project. The sealing function is not exported. A plain object, a
// copy of a read, or a payload from any other source is 'per_table' or yields no evidence at all.
//
// What this proves: the bytes carry the attestation of the pinned definition and the requested
// project. The payload also carries access.finance_view, computed by the reader in the same statement:
// false (no right, a project the caller cannot see, or no such project: indistinguishable) gives the
// status 'no_access' and no rows; true with empty arrays is a real "no payment requests".
//
// It does not prove who produced the bytes: code that can fabricate a transport can fabricate an
// attestation. The root of trust is the reviewed migration plus RLS in the database, and the single
// production call site in payment-api.ts (guarded by a test). It is also not a defence against a
// database whose function was replaced by a body that forges the attestation.

export const EVIDENCE_READER_RPC = 'payment_evidence_snapshot_v1' as const;
export const EVIDENCE_CONTRACT = 'r23-evidence-reader-v1';

/**
 * Definition the production reader must have. body_md5 is md5(pg_proc.prosrc) of the migration's
 * function body between the dollar quotes, exactly as stored. Any edit to that text, including
 * whitespace, needs this pin re-computed in the same change.
 */
export const PINNED_READER = Object.freeze({
  name: EVIDENCE_READER_RPC,
  bodyMd5: 'f6782dc1e9e43337382dd05a751ddab9',
  securityDefiner: false,
  volatility: 's',
  config: Object.freeze(['search_path=pg_catalog, public']),
});

export type EvidenceClaim =
  | 'proven_full_refund'
  | 'full_refund_unproven_snapshot'
  | 'partial_refund_fact'
  | 'no_evidence'
  | 'inconsistent'
  | 'incomplete';

export type SnapshotKind = 'per_table' | 'single_statement';

/** A read made only by perTableRead or singleStatementRead. Immutable. */
export interface EvidenceRead {
  readonly requests: readonly unknown[] | null;
  /** Exact count from the same response or statement as the rows. Null when not returned. */
  readonly requestCount: number | null;
  readonly ledger: readonly unknown[] | null;
  readonly ledgerCount: number | null;
}

/** Kept as an alias for the tests and the API signature. */
export type EvidenceReadInput = EvidenceRead;

export type IncompleteReason =
  | 'requests_incomplete'
  | 'ledger_incomplete'
  | 'invalid_row'
  | 'duplicate_row'
  | 'unattributed_row';

export interface RequestEvidence {
  requestId: string;
  currency: string;
  amount: number;
  creditTotal: number;
  refundTotal: number;
  partialRefundTotal: number;
  /** Null when the net is unknown: an unknown movement, an inconsistent row, or a negative net. */
  netSettled: number | null;
  unknownMovementRows: number;
  ignoredRows: number;
  claim: EvidenceClaim;
}

export interface CurrencyFacts {
  creditTotal: number;
  refundTotal: number;
  partialRefundTotal: number;
  /** Null when any request in this currency has no settled net. */
  netSettled: number | null;
  unknownMovementRows: number;
}

export interface PaymentEvidence {
  complete: boolean;
  snapshot: SnapshotKind;
  /** True only for a single-statement read. A per-table net is arithmetic over two reads, not a snapshot fact. */
  netSnapshotProven: boolean;
  incompleteReason: IncompleteReason | null;
  requests: RequestEvidence[];
  currencies: Record<string, CurrencyFacts>;
  projectStatusClaim: 'not_asserted';
}

interface ParsedRequest { id: string; amountCents: number; currency: string }
interface ParsedRow {
  id: string;
  requestId: string;
  type: 'payment' | 'manual_payment' | 'refund' | 'partial_refund' | 'adjustment';
  direction: 'credit' | 'debit';
  cents: number;
  currency: string;
  status: 'succeeded' | 'failed';
}

const REQUEST_STATUS = ['pending', 'partially_paid', 'paid', 'cancelled', 'expired'];
const ROW_TYPES = ['payment', 'manual_payment', 'refund', 'partial_refund', 'adjustment'];
const ID_PATTERN = /^[0-9a-fA-F-]{36}$/;
const CURRENCY = /^[A-Z]{3}$/;
// numeric(12,2): up to 10 whole digits and at most two decimals, strictly positive.
const MONEY_TEXT = /^\d{1,10}(\.\d{1,2})?$/;
// Output of pg_current_snapshot()::text, for example "1073:1073:".
const SNAPSHOT_ID = /^\d+:\d+:/;

const MARKS = new WeakMap<object, SnapshotKind>();

function seal(parts: EvidenceReadParts, mark: SnapshotKind): EvidenceRead {
  const read = Object.freeze({ ...parts }) as EvidenceRead;
  MARKS.set(read, mark);
  return read;
}

interface EvidenceReadParts {
  requests: readonly unknown[] | null;
  requestCount: number | null;
  ledger: readonly unknown[] | null;
  ledgerCount: number | null;
}

/** Read made by the per-table client (two requests, one per table). Snapshot is always per_table. */
export function perTableRead(parts: EvidenceReadParts): EvidenceRead {
  return seal(parts, 'per_table');
}

/** What a caller supplies. In production the only implementation is the Supabase client in payment-api.ts. */
export type EvidenceTransport = (
  rpc: typeof EVIDENCE_READER_RPC,
  args: { p_project_id: string },
) => Promise<{ data: unknown; error: unknown }>;

export type ReaderFailure =
  | 'invalid_project_id'
  | 'reader_unavailable'
  | 'reader_error'
  | 'reader_payload_invalid'
  | 'reader_unattested'
  | 'reader_definition_mismatch'
  | 'reader_not_invoker'
  | 'project_mismatch'
  | 'no_access';

export type EvidenceOutcome =
  | { status: 'ok'; read: EvidenceRead; evidence: PaymentEvidence }
  | { status: ReaderFailure; read: null; evidence: null; errorCode: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function errorCodeOf(error: unknown): string | null {
  return isRecord(error) && typeof error.code === 'string' ? error.code : null;
}

function configMatches(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === PINNED_READER.config.length &&
    value.every((item, i) => item === PINNED_READER.config[i])
  );
}

/**
 * The only door to a single_statement read. Calls the pinned reader through `transport`, checks the
 * attestation and the project echo, and returns the evidence. Any other outcome carries no amounts.
 */
export async function readProjectEvidenceSingleStatement(
  transport: EvidenceTransport,
  projectId: string,
): Promise<EvidenceOutcome> {
  const fail = (status: ReaderFailure, errorCode: string | null = null): EvidenceOutcome => ({
    status,
    read: null,
    evidence: null,
    errorCode,
  });

  const wanted = typeof projectId === 'string' ? projectId.toLowerCase() : '';
  if (!UUID.test(wanted)) return fail('invalid_project_id');

  let response: { data: unknown; error: unknown };
  try {
    response = await transport(EVIDENCE_READER_RPC, { p_project_id: wanted });
  } catch {
    return fail('reader_error');
  }
  if (!isRecord(response)) return fail('reader_error');

  if (response.error !== null && response.error !== undefined) {
    const code = errorCodeOf(response.error);
    // PostgREST answers PGRST202 (HTTP 404) for an unknown function; PostgreSQL itself says 42883.
    return fail(code === 'PGRST202' || code === '42883' ? 'reader_unavailable' : 'reader_error', code);
  }

  const payload = response.data;
  if (!isRecord(payload)) return fail('reader_payload_invalid');
  // A payload from an earlier contract, or without an attestation block, proves nothing about its source.
  if (payload.contract !== EVIDENCE_CONTRACT || !isRecord(payload.reader)) return fail('reader_unattested');

  const reader = payload.reader;
  if (
    typeof reader.name !== 'string' ||
    typeof reader.body_md5 !== 'string' ||
    typeof reader.security_definer !== 'boolean' ||
    typeof reader.volatility !== 'string'
  ) {
    return fail('reader_payload_invalid');
  }
  // A definer function runs as its owner and bypasses RLS, so it can return other artists' rows.
  if (reader.security_definer !== PINNED_READER.securityDefiner) return fail('reader_not_invoker');
  if (
    reader.name !== PINNED_READER.name ||
    reader.body_md5 !== PINNED_READER.bodyMd5 ||
    reader.volatility !== PINNED_READER.volatility ||
    !configMatches(reader.config)
  ) {
    return fail('reader_definition_mismatch');
  }

  if (!isRecord(payload.access) || typeof payload.access.finance_view !== 'boolean') {
    return fail('reader_payload_invalid');
  }
  if (payload.access.finance_view === false) {
    // Without the right the reader returns no rows. Rows next to a denial mean the payload cannot be trusted.
    const empty =
      Array.isArray(payload.requests) && payload.requests.length === 0 && payload.request_count === 0 &&
      Array.isArray(payload.ledger) && payload.ledger.length === 0 && payload.ledger_count === 0;
    return fail(empty ? 'no_access' : 'reader_payload_invalid');
  }

  if (typeof payload.project_id !== 'string' || payload.project_id.toLowerCase() !== wanted) {
    return fail('project_mismatch');
  }
  if (typeof payload.snapshot !== 'string' || !SNAPSHOT_ID.test(payload.snapshot)) {
    return fail('reader_payload_invalid');
  }
  const read = seal(
    {
      requests: Array.isArray(payload.requests) ? payload.requests : null,
      requestCount: typeof payload.request_count === 'number' ? payload.request_count : null,
      ledger: Array.isArray(payload.ledger) ? payload.ledger : null,
      ledgerCount: typeof payload.ledger_count === 'number' ? payload.ledger_count : null,
    },
    'single_statement',
  );
  return { status: 'ok', read, evidence: paymentEvidence(read) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCents(value: unknown): number | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
    if (/e/i.test(text)) return null;
  } else if (typeof value === 'string') {
    text = value;
  } else {
    return null;
  }
  if (!MONEY_TEXT.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return cents > 0 ? cents : null;
}

function parseRequest(raw: unknown): ParsedRequest | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) return null;
  if (typeof raw.purpose !== 'string' || raw.purpose.length === 0) return null;
  if (typeof raw.status !== 'string' || !REQUEST_STATUS.includes(raw.status)) return null;
  if (typeof raw.currency !== 'string' || !CURRENCY.test(raw.currency)) return null;
  const amountCents = parseCents(raw.amount);
  if (amountCents === null) return null;
  return { id: raw.id, amountCents, currency: raw.currency };
}

function parseRow(raw: unknown): ParsedRow | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) return null;
  if (typeof raw.payment_request_id !== 'string' || !ID_PATTERN.test(raw.payment_request_id)) return null;
  if (typeof raw.transaction_type !== 'string' || !ROW_TYPES.includes(raw.transaction_type)) return null;
  if (raw.direction !== 'credit' && raw.direction !== 'debit') return null;
  if (raw.status !== 'succeeded' && raw.status !== 'failed') return null;
  if (typeof raw.currency !== 'string' || !CURRENCY.test(raw.currency)) return null;
  const cents = parseCents(raw.amount);
  if (cents === null) return null;
  return {
    id: raw.id,
    requestId: raw.payment_request_id,
    type: raw.transaction_type as ParsedRow['type'],
    direction: raw.direction,
    cents,
    currency: raw.currency,
    status: raw.status,
  };
}

const pounds = (cents: number) => cents / 100;

function emptyCurrency(): { credit: number; refund: number; partial: number; net: number; unknown: number; netOk: boolean } {
  return { credit: 0, refund: 0, partial: 0, net: 0, unknown: 0, netOk: true };
}

export function paymentEvidence(input: EvidenceRead): PaymentEvidence {
  // A read that was not made by the constructors above has no mark, so it is per-table.
  const snapshot: SnapshotKind = MARKS.get(input) === 'single_statement' ? 'single_statement' : 'per_table';

  const fail = (reason: IncompleteReason): PaymentEvidence => ({
    complete: false,
    snapshot,
    netSnapshotProven: snapshot === 'single_statement',
    incompleteReason: reason,
    requests: [],
    currencies: {},
    projectStatusClaim: 'not_asserted',
  });

  if (input.requests === null || input.requestCount === null || input.requests.length !== input.requestCount) {
    return fail('requests_incomplete');
  }
  if (input.ledger === null || input.ledgerCount === null || input.ledger.length !== input.ledgerCount) {
    return fail('ledger_incomplete');
  }

  const requests: ParsedRequest[] = [];
  for (const raw of input.requests) {
    const parsed = parseRequest(raw);
    if (!parsed) return fail('invalid_row');
    requests.push(parsed);
  }
  const rows: ParsedRow[] = [];
  for (const raw of input.ledger) {
    const parsed = parseRow(raw);
    if (!parsed) return fail('invalid_row');
    rows.push(parsed);
  }

  const requestIds = new Set<string>();
  for (const request of requests) {
    if (requestIds.has(request.id)) return fail('duplicate_row');
    requestIds.add(request.id);
  }
  const rowIds = new Set<string>();
  for (const row of rows) {
    if (rowIds.has(row.id)) return fail('duplicate_row');
    rowIds.add(row.id);
    if (!requestIds.has(row.requestId)) return fail('unattributed_row');
  }

  const currencies = new Map<string, ReturnType<typeof emptyCurrency>>();
  const out: RequestEvidence[] = requests.map((request) => {
    const own = rows.filter((row) => row.requestId === request.id);
    const t = emptyCurrency();
    let inconsistent = false;
    let ignored = 0;

    for (const row of own) {
      if (row.status === 'failed') {
        ignored += 1;
        continue;
      }
      if (row.currency !== request.currency) {
        inconsistent = true;
        continue;
      }
      if (row.type === 'payment' || row.type === 'manual_payment') {
        if (row.direction === 'credit') t.credit += row.cents; else inconsistent = true;
      } else if (row.type === 'refund') {
        if (row.direction === 'debit') t.refund += row.cents; else inconsistent = true;
      } else if (row.type === 'partial_refund') {
        if (row.direction === 'debit') t.partial += row.cents; else inconsistent = true;
      } else {
        // adjustment: its meaning is not in the approved contract, so it is an unknown movement.
        t.unknown += 1;
        t.netOk = false;
      }
    }

    if (t.netOk) t.net = t.credit - t.refund - t.partial;
    // A net is reported only when every row is known, consistent, and the result is not negative.
    const netOk = t.netOk && !inconsistent && t.net >= 0;

    let claim: EvidenceClaim;
    if (inconsistent || (t.netOk && t.net < 0)) {
      claim = 'inconsistent';
    } else if (!t.netOk) {
      claim = 'no_evidence';
    } else if (t.refund > 0 && t.net === 0 && t.refund === t.credit && t.partial === 0) {
      claim = snapshot === 'single_statement' ? 'proven_full_refund' : 'full_refund_unproven_snapshot';
    } else if (t.partial > 0 && t.net > 0) {
      claim = 'partial_refund_fact';
    } else {
      claim = 'no_evidence';
    }

    const facts = currencies.get(request.currency) ?? emptyCurrency();
    facts.credit += t.credit;
    facts.refund += t.refund;
    facts.partial += t.partial;
    facts.unknown += t.unknown;
    facts.netOk = facts.netOk && netOk;
    facts.net += t.net;
    currencies.set(request.currency, facts);

    return {
      requestId: request.id,
      currency: request.currency,
      amount: pounds(request.amountCents),
      creditTotal: pounds(t.credit),
      refundTotal: pounds(t.refund),
      partialRefundTotal: pounds(t.partial),
      netSettled: netOk ? pounds(t.net) : null,
      unknownMovementRows: t.unknown,
      ignoredRows: ignored,
      claim,
    };
  });

  const currencyFacts: Record<string, CurrencyFacts> = {};
  for (const [code, facts] of currencies) {
    currencyFacts[code] = {
      creditTotal: pounds(facts.credit),
      refundTotal: pounds(facts.refund),
      partialRefundTotal: pounds(facts.partial),
      netSettled: facts.netOk ? pounds(facts.net) : null,
      unknownMovementRows: facts.unknown,
    };
  }

  return {
    complete: true,
    snapshot,
    netSnapshotProven: snapshot === 'single_statement',
    incompleteReason: null,
    requests: out,
    currencies: currencyFacts,
    projectStatusClaim: 'not_asserted',
  };
}
