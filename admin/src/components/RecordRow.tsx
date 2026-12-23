import type { ReactNode } from 'react';
import { Link } from '../lib/router';
import { avatarInitials } from '../lib/messenger';
import './RecordRow.css';

/**
 * Shared navigation row for CRM records. Keep secondary content non-interactive:
 * the entire row is one native link, with no nested tap targets.
 * Callers own the authorized data and localized labels; this is presentation only.
 */
export function RecordRow({
  to, title, summary, context, plain = false,
}: {
  to: string;
  title: string;
  summary?: ReactNode;
  context?: ReactNode;
  /** Neutral badges read as text; the caller separates the facts itself. */
  plain?: boolean;
}) {
  return (
    <Link to={to} className={plain ? 'row crm-record-row is-plain' : 'row crm-record-row'}>
      <span className="crm-record-row-avatar" aria-hidden="true">{avatarInitials(title)}</span>
      <div className="crm-record-row-content">
        <div className="title">{title}</div>
        {summary != null ? <div className="meta">{summary}</div> : null}
        {context != null ? <div className="meta">{context}</div> : null}
      </div>
      <svg className="crm-record-row-chevron" width="16" height="16" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="m9 18 6-6-6-6" />
      </svg>
    </Link>
  );
}
