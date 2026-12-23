// Test-only door to a single_statement read. It builds the payload a conforming reader returns
// (attestation block, project echo) around a body and passes it through the real
// readProjectEvidenceSingleStatement, so the classification tests exercise the same sealing path
// as production. The real reader bytes live in payment-evidence-reader.test.ts.
import {
  EVIDENCE_CONTRACT,
  PINNED_READER,
  readProjectEvidenceSingleStatement,
  type EvidenceRead,
  type EvidenceTransport,
} from '../lib/payment-evidence';

export const TEST_PROJECT = 'd0000000-0000-4000-8000-0000000000a1';

type Body = Record<string, unknown>;

export const attestation = () => ({
  name: PINNED_READER.name,
  body_md5: PINNED_READER.bodyMd5,
  security_definer: PINNED_READER.securityDefiner,
  volatility: PINNED_READER.volatility,
  config: [...PINNED_READER.config],
});

/** Wrap a query body ({snapshot, requests, request_count, ledger, ledger_count}) in a conforming reader payload. */
export function readerPayload(body: Body, over: Body = {}): Body {
  return { ...body, contract: EVIDENCE_CONTRACT, reader: attestation(), project_id: TEST_PROJECT, access: { finance_view: true }, ...over };
}

export const transportReturning = (data: unknown, error: unknown = null): EvidenceTransport => async () => ({ data, error });

/** The sealed read for a body, obtained through the reader door. Throws if the door refuses it. */
export async function singleStatementRead(body: Body): Promise<EvidenceRead> {
  const out = await readProjectEvidenceSingleStatement(transportReturning(readerPayload(body)), TEST_PROJECT);
  if (out.status !== 'ok') throw new Error(`reader door refused the test payload: ${out.status}`);
  return out.read;
}
