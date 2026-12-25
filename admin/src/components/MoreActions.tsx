// The less frequent actions on a record, one tap away.
//
// Five equal buttons under every booking made each booking a page of its own.
// The usual step stays visible; the rest open from here: a sheet under the
// thumb on a phone, a small menu at the button on a wide screen.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useLanguage } from '../lib/i18n';
import { useSheetDrag } from '../lib/use-sheet-drag';
import './MoreActions.css';

export interface MoreAction {
  label: string;
  ariaLabel?: string;
  danger?: boolean;
  onSelect: () => void;
}

const COPY = {
  en: { more: 'More actions', close: 'Close actions' },
  ru: { more: 'Другие действия', close: 'Закрыть действия' },
} as const;

export function MoreActions({ label, title, detail, actions, disabled = false }: {
  /** Which record the actions belong to; read out with the button. */
  label: string;
  title: string;
  detail?: string;
  actions: MoreAction[];
  disabled?: boolean;
}) {
  const { language } = useLanguage();
  const copy = COPY[language];
  const [anchor, setAnchor] = useState<CSSProperties | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const open = anchor !== null;
  const close = () => { setAnchor(null); trigger.current?.focus(); };
  const drag = useSheetDrag(sheet, close);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    sheet.current?.querySelector('button')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      if (!['Tab', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      // The sheet's close button is not drawn in the desktop menu, and focus
      // cannot land on it there.
      const buttons = Array.from(sheet.current?.querySelectorAll('button') ?? [])
        .filter((button) => !button.disabled && button.getClientRects().length > 0);
      if (buttons.length === 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey) ? -1 : 1;
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(at + step + buttons.length) % buttons.length]!.focus();
    };
    // The menu is placed once, so a resize would leave it beside nothing.
    const onResize = () => close();
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      document.body.style.overflow = previousOverflow;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (actions.length === 0) return null;

  const show = () => {
    const box = trigger.current!.getBoundingClientRect();
    const height = actions.length * 46 + 80;
    const above = box.bottom + height > window.innerHeight && box.top > height;
    setAnchor({
      '--menu-top': above ? 'auto' : `${box.bottom + 8}px`,
      '--menu-bottom': above ? `${window.innerHeight - box.top + 8}px` : 'auto',
      '--menu-right': `${Math.max(12, document.documentElement.clientWidth - box.right)}px`,
    } as CSSProperties);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="more-actions-trigger"
        aria-label={`${copy.more}: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={show}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      {open ? createPortal(
        <div className="more-actions" style={anchor}>
          <div className="more-actions-backdrop" aria-hidden="true" onClick={close} />
          <div ref={sheet} className="more-actions-sheet" role="dialog" aria-modal="true" aria-label={`${copy.more}: ${label}`}>
            <div className="more-actions-head" {...drag}>
              <strong>{title}</strong>
              {detail ? <span>{detail}</span> : null}
            </div>
            {actions.map((action) => (
              <button
                key={action.label}
                type="button"
                className={action.danger ? 'danger' : undefined}
                aria-label={action.ariaLabel}
                onClick={() => {
                  // The sheet lets go of the page first: an action may open a
                  // dialog, which keeps and later restores the scrolling it finds.
                  flushSync(close);
                  action.onSelect();
                }}
              >
                {action.label}
              </button>
            ))}
            <button type="button" className="more-actions-close" onClick={close}>{copy.close}</button>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
