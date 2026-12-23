import {
  perTableRead,
  readProjectEvidenceSingleStatement,
  type EvidenceOutcome,
  type EvidenceRead,
} from './payment-evidence';
import type { PaymentMethod } from './visit-outcome-api';
import { ApiError, friendlyMessage, type CrmClient, type ApiOperation } from './api';

export interface DepositTier {
  max_minutes: number | null;
  amount: number;
  currency: string;
}

export interface MonzoDepositSettings {
  configured: boolean;
  enabled: boolean;
  payment_url: string | null;
  deposit_amount: number;
  deposit_policy: 'duration_tiered_v1';
  deposit_tiers: DepositTier[];
  currency: string;
  default_delivery_channel: 'email';
  email_status: 'provider_not_connected';
  sms_status: 'not_configured';
  monzo_api_status: 'not_connected';
}

export interface DepositRequestResult {
  payment_request_id: string;
  payment_link_id: string;
  public_path: string;
  amount: number;
  currency: string;
  duration_minutes?: number;
  tier_max_minutes?: number | null;
  delivery_channel: 'email' | 'copy_link';
  delivery_status: 'queued_provider_not_connected' | 'link_created';
  replayed: boolean;
}

export interface GroupedDepositRequestResult extends DepositRequestResult {
  deposit_group_id: string;
  session_count: number;
  sessions?: Array<{
    session_id: string;
    amount: number;
    currency: string;
    duration_minutes: number;
    tier_max_minutes: number | null;
  }>;
}

/**
 * One reusable destination catalogue entry. The provider URL is deliberately
 * absent: the server returns only a non-reversible fingerprint so the CRM can
 * show that an entry exists and has or has not changed.
 */
export interface MonzoPaymentDestination {
  destination_id: string;
  amount: number;
  currency: string;
  configured: true;
  fingerprint: string;
  created_at: string;
  updated_at: string;
  issued_request_count: number;
}

export interface MonzoPaymentDestinationCatalogue {
  artist_id: string;
  currency: string;
  destinations: MonzoPaymentDestination[];
}

export interface UpsertMonzoPaymentDestinationResult {
  destination_id: string;
  artist_id: string;
  amount: number;
  currency: string;
  fingerprint: string;
  replaced: boolean;
  unchanged: boolean;
  confirmed: false;
}

export interface ArchiveMonzoPaymentDestinationResult {
  destination_id: string;
  artist_id: string;
  amount: number;
  currency: string;
  archived: boolean;
  unchanged: boolean;
}

export type ProjectDepositMode = 'fixed' | 'percentage_of_estimate';

export interface ProjectDepositPolicy {
  artist_id: string;
  configured: boolean;
  policy_id?: string;
  version?: number;
  mode?: ProjectDepositMode;
  fixed_amount?: number | null;
  percentage?: number | null;
  minimum_amount?: number | null;
  rounding_step?: number;
  currency: string;
}

/**
 * Server-calculated preview. It is explicitly non-authoritative for display
 * only; the amount a request is actually created with is recalculated by the
 * server inside `request_project_deposit`.
 */
export interface ProjectDepositPreview {
  project_id: string;
  artist_id?: string;
  currency: string;
  estimate_total: number | null;
  estimated_hours: number | null;
  estimated_sessions: number | null;
  policy_configured: boolean;
  calculable: boolean;
  reason?: string;
  policy_id?: string;
  policy_version?: number;
  mode?: ProjectDepositMode;
  fixed_amount?: number | null;
  percentage?: number | null;
  minimum_amount?: number | null;
  rounding_step?: number;
  suggested_amount?: number;
  override_amount: number | null;
  amount?: number;
  reusable_destination_configured?: boolean;
  open_payment_request_id: string | null;
  open_payment_request_status: string | null;
}

export interface ProjectDepositRequestResult {
  payment_request_id: string;
  payment_link_id: string;
  public_path: string;
  amount: number;
  currency: string;
  suggested_amount: number;
  override_amount: number | null;
  destination_source: 'reusable' | 'one_off' | 'legacy_integration' | null;
  destination_ready: boolean;
  delivery_channel: 'email' | 'copy_link';
  delivery_status: 'queued_provider_not_connected' | 'link_created';
  replayed: boolean;
}

export interface ManualProjectDepositResult {
  payment_request_id: string;
  payment_transaction_id: string | null;
  amount: number;
  manually_recorded: number;
  currency: string;
  request_created: boolean;
  already_paid: boolean;
  replayed: boolean;
}

export interface OneOffPaymentDestinationResult {
  payment_request_id: string;
  public_path: string;
  amount: number;
  currency: string;
  replaced: boolean;
  confirmed: false;
}

export interface ProjectPaymentRequest {
  id: string;
  session_id: string | null;
  purpose: string;
  amount: number;
  currency: string;
  status: 'pending' | 'partially_paid' | 'paid' | 'cancelled' | 'expired';
  created_at: string;
  net_paid: number;
  outstanding_amount: number;
}

export interface SessionReceiptResult {
  payment_request_id: string;
  payment_transaction_id: string;
  amount: number;
  currency: string;
  confirmed: boolean;
  payment_status: string;
  balance_needs_review?: boolean;
  replayed: boolean;
}

export interface GroupedSessionDepositReceiptResult {
  deposit_group_id: string;
  payment_request_id: string;
  payment_transaction_id: string;
  amount: number;
  currency: string;
  session_count: number;
  confirmed: boolean;
  replayed: boolean;
}

export interface ManualPaymentResult {
  payment_transaction_id: string;
  payment_request_id: string;
  replayed: boolean;
}

export interface MonzoReconciliationRequestSummary {
  payment_request_id: string;
  client_name: string;
  purpose: string;
  request_status: string;
  amount: number;
  outstanding_amount: number;
  currency: string;
  session_start_at: string | null;
  session_end_at: string | null;
  is_suggested?: boolean;
  is_matched?: boolean;
}

export interface RecordedMonzoReceiptOption {
  payment_transaction_id: string;
  payment_request_id: string;
  client_name: string;
  invoice_number: string | null;
  purpose?: string;
  session_start_at?: string | null;
  occurred_at: string;
  amount: number;
  currency: string;
}

export interface LegacyPaidDepositOption {
  project_id: string;
  session_id: string;
  client_name: string;
  project_title: string;
  session_start_at: string;
  amount: number;
  currency: string;
}

export interface MonzoReconciliationCandidate {
  id: string;
  amount: number;
  currency: string;
  occurred_at: string;
  status: 'unmatched' | 'candidate' | 'ambiguous' | 'matched' | 'ignored';
  confirmed: boolean;
  suggested_payment_request: MonzoReconciliationRequestSummary | null;
  matched_payment_request: MonzoReconciliationRequestSummary | null;
  match_options: MonzoReconciliationRequestSummary[];
  recorded_receipt_options?: RecordedMonzoReceiptOption[];
  legacy_paid_deposit_options?: LegacyPaidDepositOption[];
  linked_existing_receipt?: boolean;
}

export interface MonzoReconciliationActionResult {
  candidate_id: string;
  status?: 'matched' | 'ignored';
  payment_request_id?: string;
  payment_transaction_id?: string;
  payment_request_status?: string;
  confirmed: boolean;
  changed?: boolean;
  replayed?: boolean;
}

function unwrap<T>(result: { data: T | null; error: any }, what: ApiOperation): T {
  if (result.error) throw new ApiError(friendlyMessage(result.error, what), result.error);
  return result.data as T;
}

/** Exact count from a count=exact response, or null when the server did not return one. */
function countOf(result: { count?: unknown; error?: unknown }): number | null {
  return !result.error && typeof result.count === 'number' ? result.count : null;
}

export function createPaymentApi(client: CrmClient) {
  return {
    async getMonzoDepositSettings(artistId: string): Promise<MonzoDepositSettings> {
      return unwrap<MonzoDepositSettings>(
        await client.rpc('get_monzo_easy_bank_transfer_settings', { p_artist_id: artistId }),
        'load Monzo deposit settings'
      );
    },

    async configureMonzoDeposit(input: { artistId: string; paymentUrl: string; enabled: boolean }) {
      return unwrap<Record<string, unknown>>(
        await client.rpc('configure_monzo_easy_bank_transfer', {
          p_artist_id: input.artistId,
          p_payment_url: input.paymentUrl,
          p_is_enabled: input.enabled,
        }),
        'save Monzo deposit settings'
      );
    },

    async listMonzoPaymentDestinations(artistId: string): Promise<MonzoPaymentDestinationCatalogue> {
      return unwrap<MonzoPaymentDestinationCatalogue>(
        await client.rpc('list_monzo_payment_destinations', { p_artist_id: artistId }),
        'load reusable payment links'
      );
    },

    /**
     * Configures one reusable catalogue entry. The amount here is catalogue
     * configuration only: it never becomes the amount of a client payment
     * request, which the server derives from the deposit policy.
     */
    async upsertMonzoPaymentDestination(input: {
      artistId: string;
      amount: number;
      paymentUrl: string;
    }): Promise<UpsertMonzoPaymentDestinationResult> {
      return unwrap<UpsertMonzoPaymentDestinationResult>(
        await client.rpc('upsert_monzo_payment_destination', {
          p_artist_id: input.artistId,
          p_amount: input.amount,
          p_payment_url: input.paymentUrl,
        }),
        'save that reusable payment link'
      );
    },

    async archiveMonzoPaymentDestination(destinationId: string): Promise<ArchiveMonzoPaymentDestinationResult> {
      return unwrap<ArchiveMonzoPaymentDestinationResult>(
        await client.rpc('archive_monzo_payment_destination', {
          p_destination_id: destinationId,
        }),
        'remove that reusable payment link'
      );
    },

    async getProjectDepositPolicy(artistId: string): Promise<ProjectDepositPolicy> {
      return unwrap<ProjectDepositPolicy>(
        await client.rpc('get_project_deposit_policy', { p_artist_id: artistId }),
        'load the project deposit policy'
      );
    },

    async configureProjectDepositPolicy(input: {
      artistId: string;
      mode: ProjectDepositMode;
      fixedAmount?: number | null;
      percentage?: number | null;
      minimumAmount?: number | null;
      roundingStep?: number;
    }) {
      return unwrap<Record<string, unknown>>(
        await client.rpc('configure_project_deposit_policy', {
          p_artist_id: input.artistId,
          p_mode: input.mode,
          p_fixed_amount: input.fixedAmount ?? null,
          p_percentage: input.percentage ?? null,
          p_minimum_amount: input.minimumAmount ?? null,
          p_rounding_step: input.roundingStep ?? 1,
        }),
        'save the project deposit policy'
      );
    },

    async previewProjectDeposit(projectId: string): Promise<ProjectDepositPreview> {
      return unwrap<ProjectDepositPreview>(
        await client.rpc('preview_project_deposit', { p_project_id: projectId }),
        'calculate the project deposit'
      );
    },

    async setProjectDepositOverride(input: { projectId: string; amount: number | null }) {
      return unwrap<Record<string, unknown>>(
        await client.rpc('set_project_deposit_override', {
          p_project_id: input.projectId,
          p_amount: input.amount,
        }),
        'save the project deposit override'
      );
    },

    /**
     * The browser deliberately sends no amount. The server recalculates the
     * authoritative deposit from project facts, the artist policy and any
     * authorised override before creating the immutable request.
     */
    async requestProjectDeposit(input: {
      projectId: string;
      deliveryChannel: 'email' | 'copy_link';
      idempotencyKey?: string;
    }): Promise<ProjectDepositRequestResult> {
      const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
      return unwrap<ProjectDepositRequestResult>(
        await client.rpc('request_project_deposit', {
          p_project_id: input.projectId,
          p_idempotency_key: idempotencyKey,
          p_delivery_channel: input.deliveryChannel,
        }),
        'create that project deposit request'
      );
    },

    /**
     * Manual confirmation is deliberately project-scoped and amount-free in
     * the browser. The server either settles the outstanding project deposit
     * request or creates provider-neutral immutable request evidence first.
     */
    async confirmProjectDepositManually(input: {
      projectId: string;
      occurredAt?: string;
      idempotencyKey?: string;
    }): Promise<ManualProjectDepositResult> {
      return unwrap<ManualProjectDepositResult>(
        await client.rpc('confirm_project_deposit_manually', {
          p_project_id: input.projectId,
          p_idempotency_key: input.idempotencyKey ?? crypto.randomUUID(),
          p_occurred_at: input.occurredAt ?? new Date().toISOString(),
        }),
        'confirm that project deposit manually'
      );
    },

    async requestSessionDeposit(input: {
      sessionId: string;
      deliveryChannel: 'email' | 'copy_link';
      idempotencyKey?: string;
    }): Promise<DepositRequestResult> {
      const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
      return unwrap<DepositRequestResult>(
        await client.rpc('request_session_deposit', {
          p_session_id: input.sessionId,
          p_idempotency_key: idempotencyKey,
          p_delivery_channel: input.deliveryChannel,
        }),
        'request that deposit'
      );
    },

    async requestGroupedSessionDeposit(input: {
      sessionIds: string[];
      deliveryChannel: 'email' | 'copy_link';
      idempotencyKey?: string;
    }): Promise<GroupedDepositRequestResult> {
      const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
      return unwrap<GroupedDepositRequestResult>(
        await client.rpc('request_grouped_session_deposit', {
          p_session_ids: input.sessionIds,
          p_idempotency_key: idempotencyKey,
          p_delivery_channel: input.deliveryChannel,
        }),
        'request that multiple-session deposit'
      );
    },

    async attachMonzoOneOffPaymentDestination(input: {
      paymentRequestId: string;
      paymentUrl: string;
    }): Promise<OneOffPaymentDestinationResult> {
      return unwrap<OneOffPaymentDestinationResult>(
        await client.rpc('attach_monzo_one_off_payment_destination', {
          p_payment_request_id: input.paymentRequestId,
          p_payment_url: input.paymentUrl,
        }),
        'attach that one-off Monzo payment link'
      );
    },

    async listProjectPaymentRequests(projectId: string): Promise<ProjectPaymentRequest[]> {
      const requests = unwrap<any[]>(
        await client
          .from('payment_requests')
          .select('id, session_id, purpose, amount, currency, status, created_at')
          .eq('project_id', projectId)
          .order('created_at', { ascending: false })
          .limit(100),
        'load project payment requests'
      );
      if (requests.length === 0) return [];

      const ids = requests.map((request) => request.id);
      const transactions = unwrap<any[]>(
        await client
          .from('payment_transactions')
          .select('payment_request_id, direction, amount, status')
          .in('payment_request_id', ids),
        'load project payment history'
      );

      return requests.map((request) => {
        const netPaid = transactions
          .filter((entry) => entry.payment_request_id === request.id && entry.status === 'succeeded')
          .reduce((sum, entry) => sum + (entry.direction === 'credit' ? Number(entry.amount) : -Number(entry.amount)), 0);
        const amount = Number(request.amount);
        return {
          id: request.id,
          session_id: request.session_id ?? null,
          purpose: request.purpose,
          amount,
          currency: request.currency,
          status: request.status,
          created_at: request.created_at,
          net_paid: Math.max(0, netPaid),
          outstanding_amount: Math.max(0, amount - netPaid),
        } as ProjectPaymentRequest;
      });
    },

    /** What an unanswered manual payment left behind, found by its own key. */
    async findManualPayment(paymentRequestId: string, idempotencyKey: string): Promise<{ amount: number } | null> {
      const row = unwrap<{ amount: number | string } | null>(
        await client
          .from('payment_transactions')
          .select('amount')
          .eq('payment_request_id', paymentRequestId)
          .eq('idempotency_key', idempotencyKey)
          .maybeSingle(),
        'load project payment history'
      );
      return row ? { amount: Number(row.amount) } : null;
    },

    /**
     * The receipt an unanswered request id left behind, only where the rows show
     * what `record_session_receipt` itself accepts as that receipt: this artist,
     * session and purpose with a succeeded manual credit. Anything less is null.
     */
    async findSessionReceipt(requestId: string, expected: {
      artistId: string;
      projectId: string;
      sessionId: string;
      purpose: 'deposit' | 'session_balance';
    }): Promise<{ amount: number } | null> {
      const what = 'load project payment history';
      // A plain receipt puts the id on the transaction.
      const own = unwrap<any>(
        await client.from('payment_transactions')
          .select('amount, payment_request_id, transaction_type, direction, status')
          .eq('idempotency_key', requestId).maybeSingle(),
        what
      );
      if (own) {
        if (own.transaction_type !== 'manual_payment' || own.direction !== 'credit' || own.status !== 'succeeded') {
          return null;
        }
        const request = unwrap<any>(
          await client.from('payment_requests').select('artist_id, session_id, purpose')
            .eq('id', own.payment_request_id).maybeSingle(),
          what
        );
        const matches = request?.artist_id === expected.artistId
          && request.session_id === expected.sessionId && request.purpose === expected.purpose;
        return matches ? { amount: Number(own.amount) } : null;
      }

      // A receipt taken against an invoice puts it on the payment request.
      if (expected.purpose !== 'session_balance') return null;
      const request = unwrap<any>(
        await client.from('payment_requests').select('id, artist_id, project_id, invoice_id')
          .eq('idempotency_key', requestId).maybeSingle(),
        what
      );
      if (!request?.invoice_id || request.artist_id !== expected.artistId
        || request.project_id !== expected.projectId) return null;
      const credit = unwrap<any>(
        await client.from('payment_transactions').select('amount')
          .eq('payment_request_id', request.id).eq('transaction_type', 'manual_payment')
          .eq('direction', 'credit').eq('status', 'succeeded')
          .eq('safe_note_code', 'crm_invoice_payment').maybeSingle(),
        what
      );
      if (!credit) return null;
      const lines = unwrap<any[]>(
        await client.from('invoice_line_items').select('session_id').eq('invoice_id', request.invoice_id),
        what
      );
      const onlyThisSession = lines.length > 0 && lines.every((line) => line.session_id === expected.sessionId);
      return onlyThisSession ? { amount: Number(credit.amount) } : null;
    },

    /**
     * Candidate read for the evidence model (see payment-evidence.ts). Additive: it does not
     * replace listProjectPaymentRequests. Each table is read by one request that returns the rows
     * and the exact count together (the count is parsed from the same Content-Range header), so a
     * server row cap shows up as a count larger than the rows. The two tables are still two
     * requests, so the read is sealed as 'per_table' by perTableRead; the caller cannot choose a
     * single-statement snapshot. Rows are returned unconverted, so the evidence model can reject
     * null or malformed values instead of coercing them to zero.
     */
    async listProjectPaymentEvidence(projectId: string): Promise<EvidenceRead> {
      const requestResult = await client
        .from('payment_requests')
        .select('id, purpose, amount, currency, status', { count: 'exact' })
        .eq('project_id', projectId);
      const requestCount = countOf(requestResult);
      if (requestResult.error || !Array.isArray(requestResult.data)) {
        return perTableRead({ requests: null, requestCount, ledger: null, ledgerCount: null });
      }
      const requests: unknown[] = requestResult.data;
      const ids = requests
        .map((request) => (request !== null && typeof request === 'object' ? (request as { id?: unknown }).id : undefined))
        .filter((id): id is string => typeof id === 'string');
      if (ids.length === 0) {
        return perTableRead({ requests, requestCount, ledger: [], ledgerCount: 0 });
      }

      const ledgerResult = await client
        .from('payment_transactions')
        .select('id, payment_request_id, transaction_type, direction, amount, currency, status', { count: 'exact' })
        .in('payment_request_id', ids);
      const ledgerCount = countOf(ledgerResult);
      if (ledgerResult.error || !Array.isArray(ledgerResult.data)) {
        return perTableRead({ requests, requestCount, ledger: null, ledgerCount });
      }
      return perTableRead({ requests, requestCount, ledger: ledgerResult.data, ledgerCount });
    },

    /**
     * Candidate single-statement read (see payment-evidence.ts). The ONLY call site of
     * readProjectEvidenceSingleStatement: it binds the transport to this client and to the pinned RPC.
     * Until the migration that creates payment_evidence_snapshot_v1 is applied, the RPC does not exist
     * and the outcome is 'reader_unavailable' with no amounts. The panel calls only under its default-off flag.
     */
    async readProjectEvidence(projectId: string): Promise<EvidenceOutcome> {
      return readProjectEvidenceSingleStatement(async (rpc, args) => {
        const { data, error } = await client.rpc(rpc, args);
        return { data, error };
      }, projectId);
    },

    async recordSessionReceipt(input: {
      sessionId: string;
      requestId: string;
      purpose: 'deposit' | 'session_balance';
      amount: number;
      method: PaymentMethod;
      occurredAt?: string;
    }): Promise<SessionReceiptResult> {
      return unwrap<SessionReceiptResult>(
        await client.rpc('record_session_receipt', {
          p_session_id: input.sessionId,
          p_request_id: input.requestId,
          p_purpose: input.purpose,
          p_amount: input.amount,
          p_method: input.method,
          p_occurred_at: input.occurredAt ?? null,
        }),
        'record that manual payment'
      );
    },

    async recordGroupedSessionDepositReceipt(input: {
      requestId: string;
      allocations: { sessionId: string; amount: number }[];
      amount: number;
      method: PaymentMethod;
      occurredAt?: string;
    }): Promise<GroupedSessionDepositReceiptResult> {
      return unwrap<GroupedSessionDepositReceiptResult>(
        await client.rpc('record_grouped_session_deposit_receipt', {
          p_request_id: input.requestId,
          p_allocations: input.allocations.map(({ sessionId, amount }) => ({
            session_id: sessionId, amount,
          })),
          p_amount: input.amount,
          p_method: input.method,
          p_occurred_at: input.occurredAt ?? null,
        }),
        'record that manual payment'
      );
    },

    async recordManualPayment(input: {
      paymentRequestId: string;
      amount: number;
      occurredAt?: string;
      idempotencyKey?: string;
    }): Promise<ManualPaymentResult> {
      return unwrap<ManualPaymentResult>(
        await client.rpc('record_manual_payment', {
          p_payment_request_id: input.paymentRequestId,
          p_idempotency_key: input.idempotencyKey ?? crypto.randomUUID(),
          p_amount: input.amount,
          p_occurred_at: input.occurredAt ?? new Date().toISOString(),
          p_safe_note_code: 'crm_manual_payment',
        }),
        'record that manual payment'
      );
    },

    async cancelPaymentRequest(paymentRequestId: string) {
      return unwrap<Record<string, unknown>>(
        await client.rpc('cancel_payment_request', { p_payment_request_id: paymentRequestId }),
        'cancel that payment request'
      );
    },

    async listMonzoReconciliationCandidates(artistId: string): Promise<MonzoReconciliationCandidate[]> {
      return unwrap<MonzoReconciliationCandidate[]>(
        await client.rpc('list_monzo_reconciliation_candidates', { p_artist_id: artistId }),
        'load Monzo reconciliation candidates'
      );
    },

    async matchMonzoReconciliationCandidate(input: {
      candidateId: string;
      paymentRequestId: string;
    }): Promise<MonzoReconciliationActionResult> {
      return unwrap<MonzoReconciliationActionResult>(
        await client.rpc('match_monzo_reconciliation_candidate', {
          p_candidate_id: input.candidateId,
          p_payment_request_id: input.paymentRequestId,
        }),
        'match that Monzo payment'
      );
    },

    /**
     * Associates verified bank evidence with a human-recorded invoice payment.
     * The RPC never posts a second credit to the immutable payment ledger.
     */
    async linkMonzoRecordedReceipt(input: {
      candidateId: string;
      paymentTransactionId: string;
    }): Promise<MonzoReconciliationActionResult> {
      return unwrap<MonzoReconciliationActionResult>(
        await client.rpc('link_monzo_recorded_receipt', {
          p_candidate_id: input.candidateId,
          p_payment_transaction_id: input.paymentTransactionId,
        }),
        'link the bank transfer to an already recorded payment'
      );
    },

    /** Attach a verified bank transfer to a previously marked-paid project,
     * creating its missing immutable ledger receipt exactly once. */
    async reconcileMonzoLegacyPaidDeposit(input: {
      candidateId: string;
      sessionId: string;
    }): Promise<MonzoReconciliationActionResult> {
      return unwrap<MonzoReconciliationActionResult>(
        await client.rpc('reconcile_monzo_legacy_paid_deposit', {
          p_candidate_id: input.candidateId,
          p_session_id: input.sessionId,
        }),
        'match that Monzo payment'
      );
    },

    async confirmMonzoSessionReceipt(input: {
      candidateId: string;
      sessionId: string;
      purpose: 'deposit' | 'session_balance';
    }): Promise<SessionReceiptResult> {
      return unwrap<SessionReceiptResult>(
        await client.rpc('confirm_monzo_session_receipt', {
          p_candidate_id: input.candidateId,
          p_session_id: input.sessionId,
          p_purpose: input.purpose,
        }),
        'match that Monzo payment'
      );
    },

    async ignoreMonzoReconciliationCandidate(candidateId: string): Promise<MonzoReconciliationActionResult> {
      return unwrap<MonzoReconciliationActionResult>(
        await client.rpc('ignore_monzo_reconciliation_candidate', { p_candidate_id: candidateId }),
        'ignore that Monzo payment'
      );
    },

    async confirmMonzoReconciliationCandidate(candidateId: string): Promise<MonzoReconciliationActionResult> {
      return unwrap<MonzoReconciliationActionResult>(
        await client.rpc('confirm_monzo_reconciliation_candidate', { p_candidate_id: candidateId }),
        'confirm that Monzo payment'
      );
    },
  };
}

export type PaymentApi = ReturnType<typeof createPaymentApi>;
