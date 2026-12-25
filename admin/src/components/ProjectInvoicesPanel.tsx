// The invoices raised on one project, and the button that raises another.
//
// Deliberately thin: it lists and it creates a draft. Everything an invoice can
// then become - line items, issue, payments, credit notes - happens on the
// invoice's own screen, so there is one place those rules are written down.

import { useState } from 'react';
import { useAsync } from './AsyncData';
import { EmptyState } from './StateViews';
import { useLanguage, type Language } from '../lib/i18n';
import type { InvoiceSummary } from '../lib/invoice-api';
import { InvoiceListRow } from '../pages/InvoicesPage';
import { useRouter } from '../lib/router';
import { useApi } from '../lib/session';
import '../pages/InvoicesPage.css';

export function ProjectInvoicesPanel({
  projectId,
  currency,
  mayManage,
  refreshKey = 0,
}: {
  projectId: string;
  currency: string;
  mayManage: boolean;
  refreshKey?: number;
}) {
  const api = useApi();
  const { navigate } = useRouter();
  const { language } = useLanguage();
  const copy = COPY[language];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, loading, error: unread, reload } = useAsync<InvoiceSummary[]>(
    () => api.listInvoices({ projectId }),
    [api, projectId, refreshKey]
  );

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.createInvoice({ projectId });
      reload();
      navigate(`/invoices/${result.invoice_id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.createFailed);
    } finally {
      setBusy(false);
    }
  }

  const invoices = data ?? [];

  return (
    <>
      {error ? <p className="notice warn" role="alert">{error}</p> : null}
      {loading ? <p className="meta">{copy.loading}</p> : null}
      {/* An unread list is not an empty one: a second invoice could be raised for the same money. */}
      {!loading && unread ? (
        <div className="notice warn" role="alert">
          <p>{copy.unread}</p>
          <button type="button" onClick={reload}>{copy.retry}</button>
        </div>
      ) : null}
      {!loading && !unread && invoices.length === 0 ? <EmptyState compact title={copy.none} /> : null}
      {invoices.length > 0 ? (
        <div className="invoice-list">
          {invoices.map((invoice) => (
            <InvoiceListRow key={invoice.id} invoice={invoice} clientName={null} language={language} />
          ))}
        </div>
      ) : null}

      {mayManage ? (
        <div className="actions">
          <button type="button" disabled={busy || loading || Boolean(unread)} onClick={() => { void create(); }}>
            {busy ? copy.creating : copy.create}
          </button>
          <span className="meta">{copy.currencyNote.replace('{currency}', currency)}</span>
        </div>
      ) : null}
    </>
  );
}

const COPY: Record<Language, Record<string, string>> = {
  en: {
    loading: 'Loading invoices…',
    none: 'No invoices on this project',
    unread: 'The invoices of this project could not be read. Read them before raising another.',
    retry: 'Try again',
    create: 'New invoice',
    creating: 'Creating…',
    createFailed: 'Could not create that invoice.',
    total: 'Total',
    outstanding: 'Outstanding',
    issued: 'Issued',
    draft: 'Draft',
    currencyNote: 'Raised in {currency}.',
  },
  ru: {
    loading: 'Загрузка счетов…',
    none: 'По этому проекту счетов нет',
    unread: 'Не удалось прочитать счета проекта. Прочитайте их, прежде чем создавать новый.',
    retry: 'Повторить',
    create: 'Новый счёт',
    creating: 'Создаём…',
    createFailed: 'Не удалось создать счёт.',
    total: 'Итого',
    outstanding: 'К оплате',
    issued: 'Выставлен',
    draft: 'Черновик',
    currencyNote: 'Валюта: {currency}.',
  },
};
