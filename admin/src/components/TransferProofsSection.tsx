// Transfer proofs attached to a project's private communication-media messages.
// Finance managers can link an open deposit, unlink, or reject (audited, never marks paid).

import { useEffect, useState } from 'react';
import { useApi } from '../lib/session';
import { useLanguage } from '../lib/i18n';
import { formatMoney } from '../lib/format';
import type { OpenDepositOption, ProjectTransferProofRow } from '../lib/communications-api';
import { TransferProofBadge } from './TransferProofBadge';
import { MessagePhoto, type MessagePhotoCopy } from './MessagePhoto';

const COPY = {
  en: {
    title: 'Transfer proofs',
    note: 'Screenshots sent by the client are stored privately with the original message. Possible matches must be verified in the bank.',
    photoAlt: 'Transfer proof screenshot',
    photoOpen: 'Open transfer proof',
    photoLoading: 'Loading transfer proof',
    photoFailed: 'The transfer proof image could not be loaded.',
    photoClose: 'Close',
    selectDeposit: 'Select open deposit',
    link: 'Link',
    unlink: 'Unlink',
    reject: 'Reject',
    failed: 'Could not update transfer proof.',
  },
  ru: {
    title: 'Подтверждения переводов',
    note: 'Скриншоты от клиента хранятся приватно вместе с исходным сообщением. Возможные совпадения нужно проверять в банке.',
    photoAlt: 'Скриншот подтверждения перевода',
    photoOpen: 'Открыть подтверждение перевода',
    photoLoading: 'Загрузка подтверждения',
    photoFailed: 'Не удалось загрузить изображение подтверждения.',
    photoClose: 'Закрыть',
    selectDeposit: 'Выбрать открытый депозит',
    link: 'Привязать',
    unlink: 'Отвязать',
    reject: 'Отклонить',
    failed: 'Не удалось обновить подтверждение перевода.',
  },
} as const;

export function TransferProofsSection({
  projectId,
  conversationId,
  refreshKey = 0,
  mayManage = false,
}: {
  projectId?: string;
  conversationId?: string;
  refreshKey?: number;
  mayManage?: boolean;
}) {
  const api = useApi();
  const { language } = useLanguage();
  const copy = COPY[language] ?? COPY.en;
  const [rows, setRows] = useState<ProjectTransferProofRow[]>([]);
  const [depositsByClient, setDepositsByClient] = useState<Record<string, OpenDepositOption[]>>({});
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const loader = conversationId
      ? api.listConversationTransferProofs(conversationId)
      : projectId
        ? api.listProjectTransferProofs(projectId)
        : Promise.resolve([]);
    loader
      .then((result) => {
        if (!cancelled) setRows(result);
        if (mayManage) {
          const pairs = new Map<string, { clientId: string; artistId?: string }>();
          for (const r of result) {
            if (r.client_id) pairs.set(`${r.artist_id ?? ''}:${r.client_id}`, { clientId: r.client_id, artistId: r.artist_id });
          }
          for (const { clientId, artistId } of pairs.values()) {
            api.listOpenDepositRequestsForClient(clientId, artistId)
              .then((options) => {
                if (!cancelled) setDepositsByClient((prev) => ({ ...prev, [clientId]: options }));
              })
              .catch(() => { /* leave selector empty */ });
          }
        }
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });
    return () => { cancelled = true; };
  }, [api, projectId, conversationId, refreshKey, localRefresh, mayManage]);

  if (!rows.length) return null;

  async function runAction(proofId: string, fn: () => Promise<unknown>) {
    setBusyId(proofId);
    setError(null);
    try {
      await fn();
      setLocalRefresh((n) => n + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.failed);
    } finally {
      setBusyId(null);
    }
  }

  const photoCopy: MessagePhotoCopy = {
    photoAlt: copy.photoAlt,
    photoOpen: copy.photoOpen,
    photoLoading: copy.photoLoading,
    photoFailed: copy.photoFailed,
    photoClose: copy.photoClose,
  };

  return (
    <section className="panel" data-testid="transfer-proofs-section">
      <h3>{copy.title}</h3>
      <p className="meta">{copy.note}</p>
      {error ? <div className="notice warn" role="alert">{error}</div> : null}
      <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 12 }}>
        {rows.map((row) => {
          const options = row.client_id ? (depositsByClient[row.client_id] ?? []) : [];
          const chosen = selected[row.id] ?? '';
          const busy = busyId === row.id;
          return (
            <li key={row.id} style={{ display: 'grid', gap: 6 }}>
              <TransferProofBadge proof={row} language={language} />
              <MessagePhoto path={row.media_path} copy={photoCopy} />
              {mayManage ? (
                <div className="actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {row.match_status === 'needs_manual_match' && row.client_id && options.length > 0 ? (
                    <>
                      <select
                        aria-label={copy.selectDeposit}
                        value={chosen}
                        onChange={(e) => setSelected((prev) => ({ ...prev, [row.id]: e.target.value }))}
                      >
                        <option value="">{copy.selectDeposit}</option>
                        {options.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {formatMoney(opt.amount, opt.currency, language)}
                            {opt.project_id ? ` · ${opt.project_id.slice(0, 8)}` : ''}
                            {opt.created_at ? ` · ${opt.created_at.slice(0, 10)}` : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={busy || !chosen}
                        onClick={() => { void runAction(row.id, () => api.assignTransferProofPaymentRequest(row.id, chosen)); }}
                      >
                        {copy.link}
                      </button>
                    </>
                  ) : null}
                  {row.payment_request_id ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { void runAction(row.id, () => api.unlinkTransferProofPaymentRequest(row.id)); }}
                    >
                      {copy.unlink}
                    </button>
                  ) : null}
                  {row.evidence_status !== 'rejected' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { void runAction(row.id, () => api.rejectTransferProof(row.id)); }}
                    >
                      {copy.reject}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
