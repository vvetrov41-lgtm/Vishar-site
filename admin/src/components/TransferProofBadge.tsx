import type { TransferProofSummary } from '../lib/communications-api';
import type { Language } from '../lib/i18n';
import { formatMoney } from '../lib/format';

const COPY = {
  en: {
    receipt: 'Transfer proof',
    reference: 'Tattoo reference',
    uncertain: 'Unclassified image',
    senderSubmitted: 'Sender screenshot — not verified received',
    verifiedReceived: 'Verified received',
    rejected: 'Rejected',
    autoMatched: 'Possible match — check bank',
    manuallyMatched: 'Manually linked — check bank',
    needsManualMatch: 'Manual deposit selection required',
    awaitingBank: 'Awaiting bank check',
    recipientMatched: 'Studio account evidence recorded',
  },
  ru: {
    receipt: 'Подтверждение перевода',
    reference: 'Референс татуировки',
    uncertain: 'Неоднозначное изображение',
    senderSubmitted: 'Скриншот отправки — поступление не подтверждено',
    verifiedReceived: 'Поступление подтверждено',
    rejected: 'Отклонено',
    autoMatched: 'Возможное совпадение — проверь банк',
    manuallyMatched: 'Привязано вручную — проверь банк',
    needsManualMatch: 'Требуется ручной выбор депозита',
    awaitingBank: 'Ожидает сверки банка',
    recipientMatched: 'Счёт студии подтверждён',
  },
} as const;

export function TransferProofBadge({
  proof,
  language,
}: {
  proof: TransferProofSummary;
  language: Language;
}) {
  const c = COPY[language] ?? COPY.en;
  const label = proof.classification === 'receipt'
    ? c.receipt
    : proof.classification === 'reference'
      ? c.reference
      : c.uncertain;

  if (proof.classification !== 'receipt') {
    return (
      <div className="chat-note" data-testid="transfer-proof-badge">
        {label}
      </div>
    );
  }

  const evidenceLabel = proof.evidence_status === 'verified_received'
    ? c.verifiedReceived
    : proof.evidence_status === 'rejected'
      ? c.rejected
      : c.senderSubmitted;
  const matchLabel = proof.match_status === 'auto_matched'
    ? c.autoMatched
    : proof.match_status === 'manually_matched'
      ? c.manuallyMatched
      : c.needsManualMatch;
  const money = proof.extracted_amount !== null && proof.extracted_currency
    ? formatMoney(proof.extracted_amount, proof.extracted_currency, language)
    : null;
  const recipientLabel = proof.recipient_evidence === 'studio_account_matched'
    ? c.recipientMatched
    : c.awaitingBank;

  return (
    <div
      className={proof.match_status === 'needs_manual_match' ? 'chat-note warn' : 'chat-note'}
      data-testid="transfer-proof-badge"
    >
      <strong>{label}</strong>
      {money ? ` · ${money}` : ''}
      {proof.extracted_transfer_date ? ` · ${proof.extracted_transfer_date}` : ''}
      {' · '}{evidenceLabel}
      {' · '}{recipientLabel}
      {' · '}{matchLabel}
    </div>
  );
}
