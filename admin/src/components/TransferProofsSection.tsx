// Transfer proofs attached to a project's private communication-media messages.
// Read-only display in the finance section; never marks a payment request as paid.

import { useEffect, useState } from 'react';
import { useApi } from '../lib/session';
import { useLanguage } from '../lib/i18n';
import type { ProjectTransferProofRow } from '../lib/communications-api';
import { TransferProofBadge } from './TransferProofBadge';
import { MessagePhoto, type MessagePhotoCopy } from './MessagePhoto';

const COPY = {
  en: {
    title: 'Transfer proofs',
    note: 'Screenshots sent by the client are stored privately with the original message. They do not confirm receipt of funds.',
    photoAlt: 'Transfer proof screenshot',
    photoOpen: 'Open transfer proof',
    photoLoading: 'Loading transfer proof',
    photoFailed: 'The transfer proof image could not be loaded.',
    photoClose: 'Close',
  },
  ru: {
    title: 'Подтверждения переводов',
    note: 'Скриншоты от клиента хранятся приватно вместе с исходным сообщением. Они не подтверждают факт поступления средств.',
    photoAlt: 'Скриншот подтверждения перевода',
    photoOpen: 'Открыть подтверждение перевода',
    photoLoading: 'Загрузка подтверждения',
    photoFailed: 'Не удалось загрузить изображение подтверждения.',
    photoClose: 'Закрыть',
  },
} as const;

export function TransferProofsSection({
  projectId,
  refreshKey = 0,
}: {
  projectId: string;
  refreshKey?: number;
}) {
  const api = useApi();
  const { language } = useLanguage();
  const copy = COPY[language] ?? COPY.en;
  const [rows, setRows] = useState<ProjectTransferProofRow[]>([]);

  useEffect(() => {
    let cancelled = false;
    api.listProjectTransferProofs(projectId)
      .then((result) => {
        if (!cancelled) setRows(result);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });
    return () => { cancelled = true; };
  }, [api, projectId, refreshKey]);

  if (!rows.length) return null;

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
      <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 12 }}>
        {rows.map((row) => (
          <li key={row.id} style={{ display: 'grid', gap: 6 }}>
            <TransferProofBadge proof={row} language={language} />
            <MessagePhoto path={row.media_path} copy={photoCopy} />
          </li>
        ))}
      </ul>
    </section>
  );
}
