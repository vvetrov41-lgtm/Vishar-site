// Jump anywhere: Ctrl/⌘ K or the search button in the top bar.
//
// Opening a client took three steps from any screen: Clients, the search
// field, the row. This is one field that lists the screens this person may
// open and, from two characters, the clients the Clients screen would find
// with the same query. It reads through the existing API and only navigates;
// what a person may open is still decided by the routes and the database.

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useLanguage } from '../lib/i18n';
import { formatPhoneForDisplay } from '../lib/phone';
import { can } from '../lib/permissions';
import { useRouter } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { useDebouncedValue } from '../lib/use-debounced-value';
import type { Client } from '../lib/types';
import './QuickSwitcher.css';

const COPY = {
  en: {
    open: 'Quick find: client, phone or section',
    dialog: 'Search and jump',
    placeholder: 'Client, phone or section',
    clients: 'Clients',
    sections: 'Sections',
    searching: 'Searching clients…',
    failed: 'Client search is unavailable. Sections still work.',
    nothing: 'Nothing found',
    close: 'Close search',
    hint: '↑ ↓ to choose, Enter to open, Esc to close',
  },
  ru: {
    open: 'Быстрый поиск: клиент, телефон или раздел',
    dialog: 'Поиск и переход',
    placeholder: 'Клиент, телефон или раздел',
    clients: 'Клиенты',
    sections: 'Разделы',
    searching: 'Ищем клиентов…',
    failed: 'Поиск клиентов недоступен. Разделы открываются.',
    nothing: 'Ничего не найдено',
    close: 'Закрыть поиск',
    hint: '↑ ↓ выбрать, Enter открыть, Esc закрыть',
  },
} as const;

const MAX_CLIENTS = 7;

export interface QuickDestination { path: string; label: string }

interface Option { id: string; path: string; title: string; detail: string | null }

type ClientSearch = { term: string; rows: Client[]; failed: boolean };

export function QuickSwitcher({ destinations }: { destinations: QuickDestination[] }) {
  const { language } = useLanguage();
  const copy = COPY[language];
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      // `code`, so the shortcut also works on a Russian keyboard layout.
      if ((event.metaKey || event.ctrlKey) && (event.code === 'KeyK' || event.key.toLowerCase() === 'k')) {
        // Another modal owns the screen: do not stack a second one on top.
        if (document.querySelector('[aria-modal="true"]:not(.quick-dialog)')) return;
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="quick-trigger"
        aria-label={copy.open}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setOpen(true)}
      >
        <SearchGlyph />
        <span className="quick-trigger-label" aria-hidden="true">{copy.placeholder}</span>
        <kbd className="quick-trigger-key" aria-hidden="true">{shortcutLabel()}</kbd>
      </button>
      {open ? (
        <QuickDialog
          destinations={destinations}
          onClose={(restoreFocus) => {
            setOpen(false);
            if (restoreFocus) triggerRef.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

function QuickDialog({ destinations, onClose }: {
  destinations: QuickDestination[];
  onClose: (restoreFocus: boolean) => void;
}) {
  const api = useApi();
  const { profile } = useSession();
  const { navigate } = useRouter();
  const { language } = useLanguage();
  const copy = COPY[language];
  const listId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const term = text.trim();
  const debounced = useDebouncedValue(term, 200);
  const mayFindClients = can(profile?.role, 'viewClients');
  const [found, setFound] = useState<ClientSearch | null>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  useEffect(() => {
    if (!mayFindClients || debounced.length < 2) return undefined;
    let cancelled = false;
    api.listClients(debounced)
      .then((rows) => { if (!cancelled) setFound({ term: debounced, rows: rows.slice(0, MAX_CLIENTS), failed: false }); })
      .catch(() => { if (!cancelled) setFound({ term: debounced, rows: [], failed: true }); });
    return () => { cancelled = true; };
  }, [api, debounced, mayFindClients]);

  const wantsClients = mayFindClients && term.length >= 2;
  // Only an answer to what is typed now: Enter must never open the first
  // match of the previous word.
  const answer = wantsClients && found?.term === term ? found : null;
  const searching = wantsClients && !answer;

  const clients: Option[] = (answer?.rows ?? []).map((client) => ({
    id: `client-${client.id}`,
    path: `/clients/${client.id}`,
    title: client.full_name,
    detail: client.phone ? formatPhoneForDisplay(client.phone) : client.email ?? client.instagram ?? null,
  }));
  const sections: Option[] = useMemo(() => {
    const needle = term.toLocaleLowerCase();
    return destinations
      .filter((item) => !needle || item.label.toLocaleLowerCase().includes(needle))
      .map((item) => ({ id: `section-${item.path}`, path: item.path, title: item.label, detail: null }));
  }, [destinations, term]);
  const options = [...clients, ...sections];
  const activeIndex = Math.min(active, Math.max(options.length - 1, 0));
  const activeId = options.length ? `${listId}-${activeIndex}` : undefined;

  useEffect(() => { setActive(0); }, [term, answer]);
  useEffect(() => {
    const node = listRef.current?.querySelector('[aria-selected="true"]');
    if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  function go(option: Option) {
    onClose(false);
    navigate(option.path);
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!options.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((activeIndex + step + options.length) % options.length);
    } else if (event.key === 'Enter' && event.target === inputRef.current) {
      event.preventDefault();
      // While the client search is still out, Enter would pick a section the
      // person did not mean.
      if (!searching && options[activeIndex]) go(options[activeIndex]);
    } else if (event.key === 'Tab') {
      // Two stops: the field and the close button. Options are reached with
      // the arrows, as in any combobox.
      event.preventDefault();
      const close = event.currentTarget.querySelector<HTMLElement>('.quick-close');
      if (document.activeElement === inputRef.current) close?.focus();
      else inputRef.current?.focus();
    }
  }

  const renderGroup = (title: string, items: Option[], offset: number) => (items.length ? (
    <div role="group" aria-label={title} className="quick-group">
      <div className="quick-group-title" aria-hidden="true">{title}</div>
      {items.map((option, index) => {
        const position = offset + index;
        return (
          <div
            key={option.id}
            id={`${listId}-${position}`}
            role="option"
            aria-selected={position === activeIndex}
            className="quick-option"
            onPointerMove={() => { if (position !== activeIndex) setActive(position); }}
            onClick={() => go(option)}
          >
            <span className="quick-option-title">{option.title}</span>
            {option.detail ? <span className="quick-option-detail">{option.detail}</span> : null}
          </div>
        );
      })}
    </div>
  ) : null);

  return (
    <div className="quick-layer">
      <div className="quick-backdrop" aria-hidden="true" onClick={() => onClose(true)} />
      <div className="quick-dialog" role="dialog" aria-modal="true" aria-label={copy.dialog} onKeyDown={onKeyDown}>
        <div className="quick-field">
          <SearchGlyph />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label={copy.placeholder}
            aria-expanded={options.length > 0}
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            placeholder={copy.placeholder}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="button" className="quick-close" aria-label={copy.close} onClick={() => onClose(true)}>×</button>
        </div>
        <div className="quick-results" id={listId} role="listbox" aria-label={copy.dialog} ref={listRef}>
          {renderGroup(copy.clients, clients, 0)}
          {renderGroup(copy.sections, sections, clients.length)}
        </div>
        <p className="quick-status" role="status">
          {searching ? copy.searching
            : answer?.failed ? copy.failed
              : options.length === 0 ? copy.nothing : ''}
        </p>
        <p className="quick-hint" aria-hidden="true">{copy.hint}</p>
      </div>
    </div>
  );
}

function shortcutLabel(): string {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
}

function SearchGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" aria-hidden="true" focusable="false">
      <circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" />
    </svg>
  );
}
