import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { formatMoney } from '../lib/format';
import { cancelLabelFor, confirmDialog } from '../lib/confirm-dialog';
import { useLanguage } from '../lib/i18n';
import { Link } from '../lib/router';
import {
  clearMoneyIntent,
  moneyIntentSlot,
  readMoneyIntent,
  refusedByDatabase,
  sendMoneyIntent,
  wasSentOnce,
} from '../lib/money-intent';
import { useApi, useSession } from '../lib/session';
import { evidenceNotice, evidenceReceivedTotals } from '../lib/payment-evidence-view';
import type { EvidenceOutcome } from '../lib/payment-evidence';
import type { Appointment } from '../lib/appointment-api';
import type {
  ProjectDepositPreview,
  ProjectDepositRequestResult,
  ProjectPaymentRequest,
} from '../lib/payment-api';
import type { Project, ProjectFinance } from '../lib/types';

/** The database's refusal of a key that already stands for another payment. */
function keyAlreadyUsed(cause: unknown): boolean {
  if (!(cause instanceof ApiError) || !cause.cause || typeof cause.cause !== 'object') return false;
  const { code, message } = cause.cause as { code?: unknown; message?: unknown };
  return code === '22023' && message === 'payment transaction idempotency key was reused with different terms';
}

export function ProjectDepositPanel({
  project,
  finance,
  refreshKey = 0,
  onChanged,
}: {
  project: Project;
  finance: ProjectFinance | null;
  appointments: Appointment[];
  refreshKey?: number;
  onChanged: () => void;
}) {
  const api = useApi();
  const { profile } = useSession();
  const { language, label } = useLanguage();
  const copy = COPY[language];
  const [requests, setRequests] = useState<ProjectPaymentRequest[]>([]);
  const [preview, setPreview] = useState<ProjectDepositPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [created, setCreated] = useState<ProjectDepositRequestResult | null>(null);
  // The ledger answer is kept together with the project it was read for, so it can never be shown for another one.
  const [evidenceState, setEvidenceState] = useState<{ scope: string; outcome: EvidenceOutcome } | null>(null);
  const [manualAmounts, setManualAmounts] = useState<Record<string, string>>({});
  const [overrideInput, setOverrideInput] = useState('');
  const [reusableUrl, setReusableUrl] = useState('');
  const [oneOffUrl, setOneOffUrl] = useState('');
  const loadSequence = useRef(0);
  const loadedProject = useRef<string | null>(null);
  const lastOverride = useRef('');
  // Unanswered manual payments found again on opening, by request. null: the
  // server has no record of that attempt.
  const [recovered, setRecovered] = useState<Record<string, number | null>>({});
  // Requests paid from this panel since it opened: that answer decides, so a
  // read-back must not retire the key under them.
  const sentHere = useRef(new Set<string>());

  const depositRequests = useMemo(
    () => requests.filter((request) => request.purpose === 'deposit'),
    [requests]
  );
  const receivedDeposits = useMemo(() => {
    // The request API returns at most 100 rows. Only show a project total when
    // the read covers the whole history, and never add amounts across currencies.
    if (requests.length >= 100) return [];
    const totals = new Map<string, number>();
    for (const request of depositRequests) {
      totals.set(request.currency, (totals.get(request.currency) ?? 0) + request.net_paid);
    }
    return [...totals].filter(([, total]) => total !== 0);
  }, [depositRequests, requests.length]);
  const openDepositRequest = useMemo(
    () => depositRequests.find(
      (request) =>
        request.outstanding_amount > 0
        && ['pending', 'partially_paid'].includes(request.status)
    ) ?? null,
    [depositRequests]
  );
  // Off by default. Turn on only after the reader migration is applied and stand-verified (see the r23 package).
  const evidenceEnabled = import.meta.env.VITE_PAYMENT_EVIDENCE_READER_ENABLED === 'true';
  const evidenceScope = JSON.stringify([profile?.id ?? null, project.artist_id, project.id]);
  const evidenceOutcome = evidenceEnabled && evidenceState?.scope === evidenceScope ? evidenceState.outcome : null;
  const ledgerNotice = useMemo(
    () => evidenceNotice(evidenceOutcome, requests),
    [evidenceOutcome, requests]
  );
  const confirmedReceived = useMemo(() => evidenceReceivedTotals(evidenceOutcome, requests), [evidenceOutcome, requests]);
  const legacyPaid = project.deposit_status === 'paid' && (finance?.deposit_amount ?? 0) > 0;
  const currency = preview?.currency ?? project.currency;
  const calculatedAmount = preview?.calculable ? preview.amount ?? null : null;
  const destinationReady = preview?.reusable_destination_configured === true;
  const hasOpenRequest = Boolean(preview?.open_payment_request_id);
  const amountLocked = hasOpenRequest || legacyPaid;
  const openRequestId = created?.payment_request_id ?? preview?.open_payment_request_id ?? null;
  const formattedAmount =
    calculatedAmount == null ? null : formatMoney(calculatedAmount, currency, language);
  const suggestedAmount =
    preview?.suggested_amount == null
      ? null
      : formatMoney(preview.suggested_amount, currency, language);
  const manualProjectAmount = openDepositRequest?.outstanding_amount ?? calculatedAmount;
  const manualProjectCurrency = openDepositRequest?.currency ?? currency;
  const formattedManualProjectAmount = manualProjectAmount == null
    ? null
    : formatMoney(manualProjectAmount, manualProjectCurrency, language);

  // Never blocks or fails the panel: any problem leaves the existing request list exactly as it was.
  async function loadEvidence(sequence: number) {
    const projectId = project.id;
    const scope = evidenceScope;
    let outcome: EvidenceOutcome;
    try {
      outcome = await api.readProjectEvidence(projectId);
    } catch {
      outcome = { status: 'reader_error', read: null, evidence: null, errorCode: null };
    }
    if (sequence === loadSequence.current) setEvidenceState({ scope, outcome });
  }

  async function reload(background = false) {
    const sequence = ++loadSequence.current;
    if (evidenceEnabled) setEvidenceState(null);
    if (!background) setLoading(true);
    try {
      const [nextRequests, nextPreview] = await Promise.all([
        api.listProjectPaymentRequests(project.id),
        api.previewProjectDeposit(project.id).catch(() => null),
      ]);
      if (sequence !== loadSequence.current) return;
      setRequests(nextRequests);
      setPreview(nextPreview);
      if (evidenceEnabled) void loadEvidence(sequence);
      const nextOverride = nextPreview?.override_amount == null ? '' : String(nextPreview.override_amount);
      const previousOverride = lastOverride.current;
      lastOverride.current = nextOverride;
      setOverrideInput((current) => !background || current === previousOverride ? nextOverride : current);
      setManualAmounts((current) => {
        const updated = { ...current };
        for (const request of nextRequests) {
          if (updated[request.id] === undefined && request.outstanding_amount > 0) {
            updated[request.id] = String(request.outstanding_amount);
          }
        }
        return updated;
      });
    } catch (cause) {
      if (sequence === loadSequence.current) {
        setError(cause instanceof Error ? cause.message : copy.loadFailed);
        if (evidenceEnabled) setEvidenceState({ scope: evidenceScope, outcome: { status: 'reader_error', read: null, evidence: null, errorCode: null } });
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    const background = loadedProject.current === project.id;
    loadedProject.current = project.id;
    void reload(background);
    return () => { loadSequence.current += 1; };
  }, [project.id, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const intentSlot = (requestId: string) =>
    moneyIntentSlot(profile?.id ?? '', project.artist_id, requestId, 'deposit');

  useEffect(() => {
    let cancelled = false;
    for (const request of depositRequests) {
      const slot = intentSlot(request.id);
      const intent = sentHere.current.has(slot) ? null : readMoneyIntent(slot);
      if (!intent) continue;
      api.findManualPayment(request.id, intent.split(' ')[0])
        .then((found) => {
          if (cancelled || sentHere.current.has(slot)) return;
          setRecovered((all) => ({ ...all, [request.id]: found?.amount ?? null }));
          if (!found) return;
          clearMoneyIntent(slot, intent);
          void reload(true);
        })
        // Unread stays unresolved: the key is still there for the next attempt.
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [depositRequests, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(key: string, action: () => Promise<unknown>, failure: string) {
    setBusy(key);
    setError(null);
    try {
      await action();
      await reload();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : failure);
    } finally {
      setBusy(null);
    }
  }

  async function createDepositRequest() {
    setBusy('request');
    setError(null);
    setNotice(null);
    try {
      const result = await api.requestProjectDeposit({
        projectId: project.id,
        deliveryChannel: 'copy_link',
      });
      setCreated(result);
      setNotice(result.destination_ready ? copy.requestReady : copy.requestNeedsDestination);
      await reload();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.requestFailed);
    } finally {
      setBusy(null);
    }
  }

  async function confirmProjectDepositManually() {
    if (!formattedManualProjectAmount) return;
    const approved = await confirmDialog({
      title: copy.manualProjectConfirmTitle,
      message: copy.manualProjectConfirm(formattedManualProjectAmount),
      confirmLabel: copy.manualProjectConfirmAction,
      cancelLabel: cancelLabelFor(language),
    });
    if (!approved) return;

    setBusy('manual-project');
    setError(null);
    setNotice(null);
    try {
      const result = await api.confirmProjectDepositManually({ projectId: project.id });
      setCreated(null);
      setNotice(
        result.already_paid && result.manually_recorded === 0
          ? copy.manualProjectAlreadyPaid
          : copy.manualProjectConfirmed(
              formatMoney(result.manually_recorded, result.currency, language)
            )
      );
      await reload();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.manualProjectFailed);
    } finally {
      setBusy(null);
    }
  }

  async function recordManual(request: ProjectPaymentRequest) {
    const amount = Number(manualAmounts[request.id]);
    if (!Number.isFinite(amount) || amount <= 0 || amount > request.outstanding_amount) {
      setError(copy.invalidManual);
      return;
    }
    const approved = await confirmDialog({
      title: copy.manualConfirmTitle,
      message: copy.manualConfirm(formatMoney(amount, request.currency, language)),
      confirmLabel: copy.manualConfirmAction,
      cancelLabel: cancelLabelFor(language),
    });
    if (!approved) return;
    // The database tells a retry from a second payment by the key, and compares
    // the time as well, so both are stored until it answers.
    const slot = intentSlot(request.id);
    const intent = sendMoneyIntent(slot, () => `${crypto.randomUUID()} ${new Date().toISOString()}`);
    const [idempotencyKey, occurredAt] = intent.split(' ');
    sentHere.current.add(slot);
    setRecovered(({ [request.id]: _, ...others }) => others);
    setBusy(`manual:${request.id}`);
    setError(null);
    setNotice(null);
    try {
      const result = await api.recordManualPayment({
        paymentRequestId: request.id, amount, idempotencyKey, occurredAt,
      });
      clearMoneyIntent(slot, intent);
      if (result.replayed) setNotice(copy.manualAlreadyRecorded);
      await reload();
      onChanged();
    } catch (cause) {
      // A changed amount under the same key is refused only if the first landed.
      const landed = keyAlreadyUsed(cause);
      // A key sent once and refused by the database wrote nothing and never will.
      if (landed || (refusedByDatabase(cause) && wasSentOnce(intent))) clearMoneyIntent(slot, intent);
      // The answer may be all that was lost: show what is owed now.
      await reload(true);
      setError(landed ? copy.manualEarlierRecorded : cause instanceof Error ? cause.message : copy.manualFailed);
      if (landed) onChanged();
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <details>
        <summary className="meta" style={{ cursor: 'pointer' }}>{copy.workflowHelp}</summary>
        <p className="notice" style={{ marginTop: 8 }}>{copy.workflowSteps}</p>
      </details>

      {loading ? <p className="notice">{copy.loading}</p> : null}
      {!evidenceEnabled && receivedDeposits.length > 0 && !loading ? (
        <dl className="definition">
          {receivedDeposits.map(([depositCurrency, total]) => (
            <Fragment key={depositCurrency}>
              <dt>{copy.depositsReceived}</dt>
              <dd>{formatMoney(total, depositCurrency, language)}</dd>
            </Fragment>
          ))}
        </dl>
      ) : legacyPaid && !evidenceEnabled ? <p className="notice ok">{copy.legacyPaidNotice}</p> : null}

      {evidenceEnabled && !loading && confirmedReceived.length > 0 ? (
        <dl className="definition">
          {confirmedReceived.map(([ledgerCurrency, total]) => (
            <Fragment key={ledgerCurrency}>
              <dt>{copy.evidenceReceived}</dt>
              <dd>{formatMoney(total, ledgerCurrency, language)}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {evidenceEnabled && !loading && ledgerNotice.kind === 'hidden' ? (
        <p className="notice" role="status">{copy.evidenceLoading}</p>
      ) : null}
      {!loading && ledgerNotice.kind === 'refunds' ? (
        <dl className="definition" data-testid="payment-evidence-notice" data-kind="refunds">
          {ledgerNotice.totals.map(([ledgerCurrency, total]) => (
            <Fragment key={ledgerCurrency}>
              <dt>{copy.evidenceRefunded}</dt>
              <dd>{formatMoney(total, ledgerCurrency, language)}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {!loading && (ledgerNotice.kind === 'no_requests' || ledgerNotice.kind === 'no_access' || ledgerNotice.kind === 'unavailable' || ledgerNotice.kind === 'unconfirmed') ? (
        <p
          className={ledgerNotice.kind === 'no_access' ? 'notice warn' : 'notice'}
          role="status"
          data-testid="payment-evidence-notice"
          data-kind={ledgerNotice.kind}
        >
          {ledgerNotice.kind === 'no_requests'
            ? copy.evidenceNoRequests
            : ledgerNotice.kind === 'no_access' ? copy.evidenceNoAccess
              : ledgerNotice.kind === 'unconfirmed' ? copy.evidenceUnconfirmed : copy.evidenceUnavailable}
        </p>
      ) : null}

      {!loading && preview && !preview.policy_configured ? (
        <div className="notice warn">
          <div>{copy.noPolicy}</div>
          <div className="actions" style={{ marginTop: 8 }}>
            <Link to="/payments" className="badge">{copy.configurePayments}</Link>
          </div>
        </div>
      ) : null}
      {!loading && preview?.policy_configured && !preview.calculable ? (
        <p className="notice warn">{copy.notCalculable}</p>
      ) : null}

      {!loading && preview?.policy_configured && preview.calculable ? (
        <div style={{ marginTop: 14 }}>
          <h3 style={{ fontSize: '1rem', marginBottom: 6 }}>{copy.stepAmount}</h3>
          <div className="card" style={{ marginBottom: 10 }}>
            <div style={{ color: 'var(--muted)', fontSize: '0.82rem' }}>{copy.currentAmount}</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 700, marginTop: 3 }}>
              {formattedAmount ?? '—'}
            </div>
            <div style={{ color: 'var(--muted)', fontSize: '0.82rem', marginTop: 5 }}>
              {preview.override_amount == null
                ? copy.usingRecommended(suggestedAmount ?? formattedAmount ?? '—')
                : copy.usingOverride}
            </div>
          </div>

          {amountLocked ? (
            <p className="notice warn">{hasOpenRequest ? copy.amountLocked : copy.amountLockedPaid}</p>
          ) : (
            // Most projects keep the recommended amount, so changing it is one
            // closed line rather than a form, two buttons and a paragraph.
            <details className="booking-disclosure">
              <summary>{copy.changeAmount}</summary>
              <label htmlFor={`deposit-override-${project.id}`} className="visually-hidden">{copy.changeAmount}</label>
              <input
                id={`deposit-override-${project.id}`}
                type="number"
                min="0.01"
                step="0.01"
                inputMode="decimal"
                placeholder={preview.suggested_amount != null ? String(preview.suggested_amount) : ''}
                value={overrideInput}
                onChange={(event) => setOverrideInput(event.target.value)}
              />
              <p className="notice">{copy.amountHelp}</p>
              <div className="actions">
                <button
                  type="button"
                  disabled={busy !== null || overrideInput.trim() === ''}
                  onClick={() => {
                    const amount = Number(overrideInput);
                    if (!Number.isFinite(amount) || amount <= 0) {
                      setError(copy.invalidOverride);
                      return;
                    }
                    void run(
                      'override',
                      () => api.setProjectDepositOverride({ projectId: project.id, amount }),
                      copy.overrideFailed
                    );
                  }}
                >
                  {busy === 'override' ? copy.saving : copy.saveAmount}
                </button>
                <button
                  type="button"
                  disabled={busy !== null || preview.override_amount == null}
                  onClick={() => {
                    void run(
                      'override-clear',
                      () => api.setProjectDepositOverride({ projectId: project.id, amount: null }),
                      copy.overrideFailed
                    );
                  }}
                >
                  {copy.useRecommended}
                </button>
              </div>
            </details>
          )}

          {!legacyPaid ? (
            <div style={{ marginTop: 18 }}>
              <h3 style={{ fontSize: '1rem', marginBottom: 6 }}>{copy.stepLink}</h3>
              {hasOpenRequest ? (
                <p className="notice">{copy.alreadyOpen}</p>
              ) : (
                <>
                  <p className="notice">{copy.linkHelp(formattedAmount ?? '—')}</p>
                  <div className="actions" style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy !== null || calculatedAmount == null}
                      onClick={() => { void createDepositRequest(); }}
                    >
                      {busy === 'request'
                        ? copy.saving
                        : copy.createRequest(formattedAmount ?? '—')}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {!loading
        && project.deposit_status !== 'paid'
        && formattedManualProjectAmount ? (
          <details style={{ marginTop: 18 }}>
            <summary>{copy.manualProjectTitle}</summary>
            <p className="notice">{copy.manualProjectHelp}</p>
            <div className="actions" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="primary"
                disabled={busy !== null}
                onClick={() => { void confirmProjectDepositManually(); }}
              >
                {busy === 'manual-project'
                  ? copy.saving
                  : copy.manualProjectAction(formattedManualProjectAmount)}
              </button>
            </div>
          </details>
        ) : null}

      {created ? (
        <div className="notice ok" role="status" style={{ marginTop: 12 }}>
          <div>{copy.requestCreated(formatMoney(created.amount, created.currency, language))}</div>
          <code style={{ wordBreak: 'break-all' }}>{created.public_path}</code>
        </div>
      ) : null}
      {notice ? <div className="notice" role="status">{notice}</div> : null}
      {depositRequests.map((request) => {
        const amount = recovered[request.id];
        if (amount === undefined || (amount === null && request.outstanding_amount <= 0)) return null;
        return (
          <div key={request.id} className={amount === null ? 'notice warn' : 'notice'} role="status">
            {amount === null
              ? copy.manualUnconfirmed
              : copy.manualRecovered.replace('{amount}', formatMoney(amount, request.currency, language))}
          </div>
        );
      })}

      {!loading && depositRequests.length > 0 ? (
        <div style={{ marginTop: 18 }}>
          <h3 style={{ fontSize: '1rem', marginBottom: 8 }}>{copy.requestsTitle}</h3>
          <div className="list">
            {depositRequests.map((request) => (
              <div className="row" key={request.id}>
                <div className="title">
                  {formatMoney(request.amount, request.currency, language)} · {requestStatus(request.status, language)}
                </div>
                <div className="meta">
                  {evidenceEnabled ? (
                    // Request balances are operational state, not cash evidence. In particular
                    // net_paid can contain adjustments; never relabel it as received money.
                    !['cancelled', 'expired'].includes(request.status) && request.outstanding_amount > 0
                      ? <>{copy.requestOutstanding}: {formatMoney(request.outstanding_amount, request.currency, language)}</>
                      : null
                  ) : (
                    <>
                      {copy.received}: {formatMoney(request.net_paid, request.currency, language)}
                      {!['cancelled', 'expired'].includes(request.status) ? (
                        <> · {copy.outstanding}: {formatMoney(request.outstanding_amount, request.currency, language)}</>
                      ) : null}
                    </>
                  )}
                </div>

                {request.outstanding_amount > 0 && ['pending', 'partially_paid'].includes(request.status) ? (
                  <>
                    {request.net_paid === 0 ? (
                      <div className="actions">
                        <button
                          type="button"
                          className="danger"
                          disabled={busy !== null}
                          onClick={async () => {
                            const approvedCancel = await confirmDialog({
                              title: copy.cancelConfirmTitle,
                              message: copy.cancelConfirm,
                              confirmLabel: copy.cancelConfirmAction,
                              cancelLabel: cancelLabelFor(language),
                            });
                            if (!approvedCancel) return;
                            setCreated(null);
                            void run(
                              `cancel:${request.id}`,
                              () => api.cancelPaymentRequest(request.id),
                              copy.cancelFailed
                            );
                          }}
                        >
                          {busy === `cancel:${request.id}` ? copy.saving : copy.cancelRequest}
                        </button>
                      </div>
                    ) : null}

                    <details style={{ marginTop: 10 }}>
                      <summary>{copy.manualTitle}</summary>
                      <p className="notice">{copy.manualHelp}</p>
                      <label htmlFor={`manual-payment-${request.id}`}>{copy.manualAmount}</label>
                      <input
                        id={`manual-payment-${request.id}`}
                        type="number"
                        min="0.01"
                        max={request.outstanding_amount}
                        step="0.01"
                        inputMode="decimal"
                        value={manualAmounts[request.id] ?? ''}
                        onChange={(event) => setManualAmounts((current) => ({
                          ...current,
                          [request.id]: event.target.value,
                        }))}
                      />
                      <div className="actions">
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => { void recordManual(request); }}
                        >
                          {busy === `manual:${request.id}` ? copy.saving : copy.recordManual}
                        </button>
                      </div>
                    </details>
                  </>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {!loading && calculatedAmount != null && !destinationReady ? (
        <details style={{ marginTop: 18 }}>
          <summary>{copy.destinationAdvanced}</summary>
          <p className="notice warn">
            {copy.destinationMissing(formatMoney(calculatedAmount, currency, language))}
          </p>
          <p className="notice">{copy.destinationHelp}</p>

          <label htmlFor={`reusable-url-${project.id}`}>{copy.reusableLink}</label>
          <input
            id={`reusable-url-${project.id}`}
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://monzo.com/pay/r/…"
            value={reusableUrl}
            onChange={(event) => setReusableUrl(event.target.value)}
          />
          <div className="actions">
            <button
              type="button"
              disabled={busy !== null || !reusableUrl.trim() || !preview?.artist_id}
              onClick={() => {
                const artistId = preview?.artist_id;
                if (!artistId) return;
                void run(
                  'reusable',
                  async () => {
                    await api.upsertMonzoPaymentDestination({
                      artistId,
                      amount: calculatedAmount,
                      paymentUrl: reusableUrl.trim(),
                    });
                    setReusableUrl('');
                  },
                  copy.reusableFailed
                );
              }}
            >
              {busy === 'reusable'
                ? copy.saving
                : copy.addReusable(formatMoney(calculatedAmount, currency, language))}
            </button>
          </div>

          {openRequestId ? (
            <>
              <label htmlFor={`one-off-url-${project.id}`} style={{ marginTop: 12 }}>
                {copy.oneOffLink}
              </label>
              <input
                id={`one-off-url-${project.id}`}
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder="https://monzo.com/pay/r/…"
                value={oneOffUrl}
                onChange={(event) => setOneOffUrl(event.target.value)}
              />
              <div className="actions">
                <button
                  type="button"
                  disabled={busy !== null || !oneOffUrl.trim()}
                  onClick={() => {
                    void run(
                      'one-off',
                      async () => {
                        await api.attachMonzoOneOffPaymentDestination({
                          paymentRequestId: openRequestId,
                          paymentUrl: oneOffUrl.trim(),
                        });
                        setOneOffUrl('');
                      },
                      copy.oneOffFailed
                    );
                  }}
                >
                  {busy === 'one-off' ? copy.saving : copy.useOneOff}
                </button>
              </div>
            </>
          ) : null}
        </details>
      ) : null}

      {!loading ? (
        <details style={{ marginTop: 18 }}>
          <summary>{copy.technicalDetails}</summary>
          <dl className="definition">
            <dt>{copy.projectEstimate}</dt>
            <dd>{formatMoney(preview?.estimate_total ?? finance?.estimate_total ?? null, currency, language)}</dd>
            <dt>{copy.depositPolicy}</dt>
            <dd>{policyLabel(preview, currency, language, copy)}</dd>
            <dt>{copy.projectDepositStatus}</dt>
            <dd>{label('depositStatus', project.deposit_status)}</dd>
            <dt>{copy.paymentDestination}</dt>
            <dd>
              {calculatedAmount == null
                ? '—'
                : destinationReady
                  ? copy.destinationConfigured(formatMoney(calculatedAmount, currency, language))
                  : copy.destinationMissing(formatMoney(calculatedAmount, currency, language))}
            </dd>
          </dl>
          <p className="notice">{copy.authoritativeNotice}</p>
        </details>
      ) : null}

      {error ? <div className="notice warn" role="alert">{error}</div> : null}
    </>
  );
}

type PanelCopy = (typeof COPY)[keyof typeof COPY];

function policyLabel(
  preview: ProjectDepositPreview | null,
  currency: string,
  language: 'en' | 'ru',
  copy: PanelCopy
): string {
  if (!preview || !preview.policy_configured) return copy.noPolicyShort;
  if (preview.mode === 'fixed') {
    return copy.policyFixed(formatMoney(preview.fixed_amount ?? null, currency, language));
  }
  return copy.policyPercentage(preview.percentage ?? 0);
}

function requestStatus(status: ProjectPaymentRequest['status'], language: 'en' | 'ru'): string {
  const labels = {
    en: {
      pending: 'waiting for payment',
      partially_paid: 'part paid',
      paid: 'paid',
      cancelled: 'cancelled',
      expired: 'expired',
    },
    ru: {
      pending: 'ожидает оплаты',
      partially_paid: 'частично оплачен',
      paid: 'оплачен',
      cancelled: 'отменён',
      expired: 'истёк',
    },
  } as const;
  return labels[language][status];
}

const COPY = {
  en: {
    workflowHelp: 'How deposits work',
    workflowSteps: '1. Check the amount. 2. Create the payment link. 3. Send it to the client. When Monzo reports the payment, CRM reconciles it against that request.',
    configurePayments: 'Configure in Payments',
    stepAmount: '1. Deposit amount',
    currentAmount: 'Configured deposit request amount',
    depositsReceived: 'Deposits received for this project',
    usingRecommended: (amount: string) => `Using the recommended amount: ${amount}.`,
    usingOverride: 'Using a manual amount for this project.',
    changeAmount: 'Use a different amount',
    amountHelp: 'Enter a value only when this project needs a different deposit. Otherwise keep the recommended amount.',
    amountLocked: 'An open request fixes this amount. If the request is unpaid, you can cancel it before setting a new amount.',
    amountLockedPaid: 'This project deposit has already been confirmed.',
    saveAmount: 'Use this amount',
    useRecommended: 'Use recommended amount',
    stepLink: '2. Payment link',
    linkHelp: (amount: string) => `The next button creates a payment request for exactly ${amount}. After that, the amount is locked for this request.`,
    createRequest: (amount: string) => `Create deposit link for ${amount}`,
    manualProjectTitle: 'Confirm deposit manually',
    manualProjectHelp: 'Use this only after you have independently verified that the deposit was received. CRM records a human manual settlement and does not create or match a bank transaction.',
    manualProjectAction: (amount: string) => `Confirm ${amount} deposit manually`,
    manualProjectConfirm: (amount: string) => `Confirm that ${amount} has already been received? No bank transaction will be created or matched.`,
    manualProjectConfirmTitle: 'Confirm deposit manually?',
    manualProjectConfirmAction: 'Confirm deposit',
    manualProjectConfirmed: (amount: string) => `Deposit confirmed manually. ${amount} was recorded as received.`,
    manualProjectAlreadyPaid: 'The deposit was already fully paid.',
    manualProjectFailed: 'Could not confirm the project deposit manually.',
    projectEstimate: 'Project estimate',
    depositPolicy: 'Deposit policy',
    paymentDestination: 'Payment destination',
    projectDepositStatus: 'Project deposit status',
    noPolicyShort: 'not configured',
    policyFixed: (amount: string) => `fixed ${amount}`,
    policyPercentage: (percentage: number) => `${percentage}% of project estimate`,
    destinationConfigured: (amount: string) => `Reusable ${amount} link configured`,
    destinationMissing: (amount: string) => `No Monzo payment link is configured for ${amount}.`,
    authoritativeNotice: 'The server recalculates and validates the amount when the payment request is created. An issued request keeps its original amount.',
    noPolicy: 'This artist has no project deposit policy yet. Configure one before requesting a project deposit.',
    notCalculable: 'This project deposit cannot be calculated yet. A percentage policy needs a positive project estimate.',
    loading: 'Loading deposit…',
    loadFailed: 'Could not load project payment requests.',
    legacyPaidNotice: 'The deposit is marked as received on this project.',
    alreadyOpen: 'A payment request already exists. Use it as-is, or cancel it below before changing the deposit amount.',
    requestCreated: (amount: string) => `Payment request for ${amount} created. Send this path to the client:`,
    requestReady: 'The payment path is ready to send.',
    requestNeedsDestination: 'The request was created, but there is no Monzo destination for this amount yet. Open “Payment link setup” below before sending it.',
    requestFailed: 'Could not create the deposit request.',
    requestsTitle: 'Existing deposit requests',
    received: 'Received',
    outstanding: 'Outstanding',
    requestOutstanding: 'Outstanding per payment request',
    cancelRequest: 'Cancel this request',
    cancelConfirm: 'Cancel this unpaid payment request? You can then set a different deposit amount and create a new link.',
    cancelConfirmTitle: 'Cancel payment request?',
    cancelConfirmAction: 'Cancel request',
    cancelFailed: 'Could not cancel the payment request.',
    manualTitle: 'Payment received outside automatic matching',
    manualHelp: 'Use this only when you have independently verified the money. Normal Monzo payments should be reconciled automatically.',
    manualAmount: 'Amount received',
    recordManual: 'Record manual payment',
    invalidManual: 'Enter a positive amount no greater than the outstanding balance.',
    manualConfirm: (amount: string) => `Record ${amount} as money already received outside automatic reconciliation?`,
    manualConfirmTitle: 'Record money received?',
    manualConfirmAction: 'Record payment',
    manualFailed: 'Could not record the manual payment.',
    manualAlreadyRecorded: 'This was already recorded by the earlier attempt. Nothing was added twice.',
    manualRecovered: 'Your earlier attempt was recorded: {amount}. Do not enter it again.',
    manualUnconfirmed: 'Your earlier attempt to record a payment was not confirmed. Enter it again: it will not be recorded twice.',
    manualEarlierRecorded: 'The earlier attempt was already recorded with a different amount. Nothing new was added. Check what is still owed before entering it again.',
    destinationAdvanced: 'Payment link setup',
    destinationHelp: 'Normally this is configured once for an amount. A reusable link serves future requests for the same amount; a one-off link applies only to the current request.',
    reusableLink: 'Reusable Monzo payment link for this amount',
    addReusable: (amount: string) => `Save reusable ${amount} link`,
    reusableFailed: 'Could not save that reusable payment link.',
    oneOffLink: 'One-off Monzo payment link for this request',
    useOneOff: 'Use one-off link',
    oneOffFailed: 'Could not attach that one-off payment link.',
    technicalDetails: 'Calculation details',
    invalidOverride: 'Enter a positive deposit amount.',
    overrideFailed: 'Could not save the project deposit amount.',
    saving: 'Saving…',
    evidenceReceived: 'Received according to the payment ledger',
    evidenceRefunded: 'Refunded according to the payment ledger',
    evidenceLoading: 'Checking the payment ledger…',
    evidenceNoRequests: 'There are no payment requests for this project.',
    evidenceNoAccess: 'The payment ledger is not available to you.',
    evidenceUnavailable: 'Could not read the payment ledger. Payment request information is shown separately.',
    evidenceUnconfirmed: 'Received and refunded amounts cannot be confirmed: the ledger contains an adjustment.',
  },
  ru: {
    workflowHelp: 'Как работает депозит',
    workflowSteps: '1. Проверь сумму. 2. Создай ссылку на оплату. 3. Отправь её клиенту. Когда Monzo сообщит об оплате, CRM сопоставит деньги именно с этим запросом.',
    configurePayments: 'Настроить в «Платежах»',
    stepAmount: '1. Сумма депозита',
    currentAmount: 'Настроенная сумма запроса на депозит',
    depositsReceived: 'Получено депозитов по проекту',
    usingRecommended: (amount: string) => `Используется рекомендованная сумма: ${amount}.`,
    usingOverride: 'Для этого проекта установлена своя сумма.',
    changeAmount: 'Другая сумма депозита',
    amountHelp: 'Вводи сумму только если для этого проекта нужен другой депозит. Иначе оставь рекомендованную сумму.',
    amountLocked: 'Сумма закреплена открытым запросом. Если запрос ещё не оплачен, его можно отменить и указать новую сумму.',
    amountLockedPaid: 'Депозит проекта уже подтверждён.',
    saveAmount: 'Использовать эту сумму',
    useRecommended: 'Вернуть рекомендованную сумму',
    stepLink: '2. Ссылка на оплату',
    linkHelp: (amount: string) => `Следующая кнопка создаст запрос ровно на ${amount}. После создания сумма этого запроса уже не меняется.`,
    createRequest: (amount: string) => `Создать ссылку на депозит ${amount}`,
    manualProjectTitle: 'Подтвердить депозит вручную',
    manualProjectHelp: 'Используй только если ты сам проверил, что депозит получен. CRM запишет ручное подтверждение сотрудником и не будет создавать или сопоставлять банковский платёж.',
    manualProjectAction: (amount: string) => `Подтвердить депозит ${amount} вручную`,
    manualProjectConfirm: (amount: string) => `Подтвердить, что ${amount} уже получены? Банковский платёж не будет создан или сопоставлен.`,
    manualProjectConfirmTitle: 'Подтвердить депозит вручную?',
    manualProjectConfirmAction: 'Подтвердить депозит',
    manualProjectConfirmed: (amount: string) => `Депозит подтверждён вручную. Зафиксировано получение ${amount}.`,
    manualProjectAlreadyPaid: 'Депозит уже полностью оплачен.',
    manualProjectFailed: 'Не удалось подтвердить депозит вручную.',
    projectEstimate: 'Смета проекта',
    depositPolicy: 'Правило депозита',
    paymentDestination: 'Платёжная ссылка',
    projectDepositStatus: 'Статус депозита проекта',
    noPolicyShort: 'не настроено',
    policyFixed: (amount: string) => `фиксированный ${amount}`,
    policyPercentage: (percentage: number) => `${percentage}% от сметы проекта`,
    destinationConfigured: (amount: string) => `Ссылка на ${amount} настроена`,
    destinationMissing: (amount: string) => `Для ${amount} ещё не настроена ссылка Monzo.`,
    authoritativeNotice: 'При создании платёжного запроса сервер повторно рассчитывает и проверяет сумму. Уже созданный запрос всегда сохраняет исходную сумму.',
    noPolicy: 'Для этого мастера ещё не настроено правило депозита проекта. Настрой его перед запросом депозита.',
    notCalculable: 'Депозит проекта пока нельзя рассчитать. Для процентного правила нужна положительная смета проекта.',
    loading: 'Загружаем депозит…',
    loadFailed: 'Не удалось загрузить платёжные запросы проекта.',
    legacyPaidNotice: 'Депозит проекта отмечен как полученный.',
    alreadyOpen: 'Платёжный запрос уже создан. Используй его как есть или отмени ниже, если нужно поменять сумму депозита.',
    requestCreated: (amount: string) => `Запрос на ${amount} создан. Отправь клиенту эту ссылку:`,
    requestReady: 'Ссылка готова к отправке клиенту.',
    requestNeedsDestination: 'Запрос создан, но для этой суммы ещё нет ссылки Monzo. Открой ниже «Настройка платёжной ссылки» перед отправкой клиенту.',
    requestFailed: 'Не удалось создать запрос депозита.',
    requestsTitle: 'Запросы на депозит',
    received: 'Получено',
    outstanding: 'Осталось',
    requestOutstanding: 'Осталось по запросу на оплату',
    cancelRequest: 'Отменить этот запрос',
    cancelConfirm: 'Отменить этот неоплаченный запрос? После этого можно поставить другую сумму и создать новую ссылку.',
    cancelConfirmTitle: 'Отменить запрос на оплату?',
    cancelConfirmAction: 'Отменить запрос',
    cancelFailed: 'Не удалось отменить платёжный запрос.',
    manualTitle: 'Деньги получены вне автоматического сопоставления',
    manualHelp: 'Используй это только если ты сам проверил поступление денег. Обычные платежи Monzo CRM должна сопоставлять автоматически.',
    manualAmount: 'Полученная сумма',
    recordManual: 'Зафиксировать ручную оплату',
    invalidManual: 'Введи положительную сумму не больше оставшегося баланса.',
    manualConfirm: (amount: string) => `Зафиксировать ${amount} как деньги, уже полученные вне автоматической сверки?`,
    manualConfirmTitle: 'Зафиксировать поступление?',
    manualConfirmAction: 'Зафиксировать',
    manualFailed: 'Не удалось зафиксировать ручную оплату.',
    manualAlreadyRecorded: 'Это уже записано предыдущей попыткой. Дубля нет.',
    manualRecovered: 'Предыдущая попытка записана: {amount}. Повторно не вводи.',
    manualUnconfirmed: 'Предыдущая попытка записать оплату не подтверждена. Введи её ещё раз: дважды она не запишется.',
    manualEarlierRecorded: 'Предыдущая попытка уже записана с другой суммой. Ничего нового не добавлено. Проверь остаток, прежде чем вводить снова.',
    destinationAdvanced: 'Настройка платёжной ссылки',
    destinationHelp: 'Обычно это настраивается один раз для конкретной суммы. Многоразовая ссылка работает для будущих запросов на ту же сумму, одноразовая только для текущего запроса.',
    reusableLink: 'Многоразовая ссылка Monzo для этой суммы',
    addReusable: (amount: string) => `Сохранить ссылку на ${amount}`,
    reusableFailed: 'Не удалось сохранить многоразовую ссылку.',
    oneOffLink: 'Одноразовая ссылка Monzo для этого запроса',
    useOneOff: 'Использовать одноразовую ссылку',
    oneOffFailed: 'Не удалось привязать одноразовую ссылку.',
    technicalDetails: 'Как рассчитана сумма',
    invalidOverride: 'Введи положительную сумму депозита.',
    overrideFailed: 'Не удалось сохранить сумму депозита проекта.',
    saving: 'Сохраняем…',
    evidenceReceived: 'Получено по журналу платежей',
    evidenceRefunded: 'Возвращено по журналу платежей',
    evidenceLoading: 'Проверяем журнал платежей…',
    evidenceNoRequests: 'Запросов на оплату по этому проекту нет.',
    evidenceNoAccess: 'Нет доступа к журналу платежей.',
    evidenceUnavailable: 'Не удалось прочитать журнал платежей. Показаны данные из списка запросов.',
    evidenceUnconfirmed: 'Суммы получения и возврата нельзя подтвердить: в журнале есть корректировка.',
  },
} as const;