// Pure view model for the deposit panel's ledger line (see ProjectDepositPanel). It turns the outcome of
// readProjectEvidence into one of a few notices and never shows an amount it cannot stand behind:
// a refund total is shown only when the list read and the evidence read name exactly the same requests,
// no deposit request is inconsistent or carries an unknown movement, and the list was not cut at 100 rows.
// 'unconfirmed' is the one case where the ledger WAS read in full and agrees with the list, but a deposit request
// carries a succeeded movement the contract does not define (adjustment). It is kept apart from 'unavailable'
// (the ledger could not be read or trusted) so the operator is not told a read failed when it did not.
import type { EvidenceOutcome } from './payment-evidence';

export type EvidenceNotice =
  | { kind: 'hidden' }
  | { kind: 'no_requests' }
  | { kind: 'no_access' }
  | { kind: 'unavailable' }
  | { kind: 'unconfirmed' }
  | { kind: 'clean' }
  | { kind: 'refunds'; totals: [currency: string, amount: number][] };

/** The request list API returns at most 100 rows; a longer history cannot be matched against the evidence. */
const LIST_LIMIT = 100;

export function evidenceNotice(
  outcome: EvidenceOutcome | null,
  listed: readonly { id: string; purpose: string }[],
): EvidenceNotice {
  if (outcome === null) return { kind: 'hidden' };
  if (outcome.status === 'no_access') return { kind: 'no_access' };
  if (outcome.status !== 'ok' || !outcome.evidence.complete) return { kind: 'unavailable' };

  const evidence = outcome.evidence;
  // The two reads come from different snapshots. Only speak when they name exactly the same requests.
  if (listed.length >= LIST_LIMIT || listed.length !== evidence.requests.length) return { kind: 'unavailable' };
  const byId = new Map(evidence.requests.map((request) => [request.requestId, request]));
  if (listed.some((request) => !byId.has(request.id))) return { kind: 'unavailable' };
  if (listed.length === 0) return { kind: 'no_requests' };

  const cents = new Map<string, number>();
  let unconfirmed = false;
  for (const { id, purpose } of listed) {
    if (purpose !== 'deposit') continue;
    const request = byId.get(id)!;
    // An inconsistent request (other currency, wrong direction, negative net) outranks an unknown movement.
    if (request.claim === 'inconsistent') return { kind: 'unavailable' };
    if (request.unknownMovementRows > 0) unconfirmed = true;
    const refunded = Math.round((request.refundTotal + request.partialRefundTotal) * 100);
    cents.set(request.currency, (cents.get(request.currency) ?? 0) + refunded);
  }
  // Never a refund figure next to a movement that is not counted, and never 'clean': the net is unknown.
  if (unconfirmed) return { kind: 'unconfirmed' };
  const totals = [...cents].filter(([, total]) => total > 0).map(([code, total]): [string, number] => [code, total / 100]);
  return totals.length > 0 ? { kind: 'refunds', totals } : { kind: 'clean' };
}

/** Received cash totals are shown only from the same complete, known ledger evidence as refunds.
 * Failed adjustments are ignored by the evidence engine; succeeded adjustments hide all totals. */
export function evidenceReceivedTotals(
  outcome: EvidenceOutcome | null,
  listed: readonly { id: string; purpose: string }[],
): [currency: string, amount: number][] {
  const notice = evidenceNotice(outcome, listed);
  if (!outcome || outcome.status !== 'ok' || (notice.kind !== 'clean' && notice.kind !== 'refunds')) return [];
  const deposits = new Set(listed.filter(row => row.purpose === 'deposit').map(row => row.id));
  const totals = new Map<string, number>();
  for (const request of outcome.evidence.requests) {
    if (!deposits.has(request.requestId)) continue;
    totals.set(request.currency, (totals.get(request.currency) ?? 0) + Math.round(request.creditTotal * 100));
  }
  return [...totals].filter(([, amount]) => amount > 0).map(([currency, cents]) => [currency, cents / 100]);
}
