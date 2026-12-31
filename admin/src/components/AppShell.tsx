// Responsive application chrome.
//
// Phone navigation is intentionally capped at five thumb-reachable actions.
// Everything else moves into the overflow sheet instead of extending the tab
// bar horizontally. Wider screens use a persistent sidebar. This is a usability
// decision only: RequireCapability and database policies remain the security
// boundary.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLanguage, type Language } from '../lib/i18n';
import { Link, useRouter } from '../lib/router';
import { navItemsFor, type NavItem } from '../lib/permissions';
import { useSession } from '../lib/session';
import { LanguageSwitcher } from './LanguageSwitcher';
import { useArtistScope } from '../lib/artist-scope';
import { useControlPlaneAccess } from '../lib/control-plane-access';
import { isPathAvailableOnSurface, useSurface } from '../lib/surface';
import { ACCOUNT_PATH } from '../lib/account-api';
import { withNextActionQueueNav } from '../lib/next-action-queue-flag';
import { useSheetDrag } from '../lib/use-sheet-drag';
import { QuickSwitcher, type QuickDestination } from './QuickSwitcher';

// Every navigation destination, so a label can never fall through to its
// English NavItem.label. Communications and Payments had no entry here and
// rendered in English inside the Russian interface, because translate()
// returns the key it was given when the key is not in the dictionary.
export const NAV_KEYS: Record<string, string> = {
  '/': 'nav.dashboard',
  '/next-actions': 'nav.nextActions',
  '/inbox': 'nav.inbox',
  '/enquiries': 'nav.enquiries',
  '/clients': 'nav.clients',
  '/follow-ups': 'nav.follow-ups',
  '/projects': 'nav.projects',
  '/appointments': 'nav.appointments',
  '/sessions': 'nav.appointments',
  '/availability': 'nav.availability',
  '/statistics': 'nav.statistics',
  '/marketing': 'nav.marketing',
  '/automations': 'nav.automations',
  '/invoices': 'nav.invoices',
  '/payments': 'nav.payments',
  '/integrations': 'nav.integrations',
  '/notifications': 'nav.notifications',
  '/workspaces': 'nav.workspaces',
  '/users': 'nav.users',
  '/activity': 'nav.activity',
  '/money': 'nav.money',
  '/settings': 'nav.settings',
};

/**
 * The two hubs. On the phone the More sheet lists the daily work and then one
 * entry per hub, rather than every money and setup screen one under another:
 * the sheet went from up to thirteen links to at most six. Each hub page lists
 * the screens it stands for, and no route behind it changed.
 */
export const HUB_PATHS = { money: '/money', setup: '/settings' } as const;
type HubGroupId = keyof typeof HUB_PATHS;

// The four thumb slots go to where a day is actually spent: what needs me, who
// is waiting, when, and who this is. Enquiries and Projects are reached from
// those - an enquiry is an inbound message, and a project is something a client
// wants - so both moved into the overflow sheet rather than holding a slot.
const MOBILE_PRIMARY_PATHS = ['/', '/inbox', '/appointments', '/clients'] as const;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

// 'index' is a hub page: it reads no records, so no filter applies and no
// notice about one is shown.
type PageScope = 'artist' | 'shared' | 'global' | 'index';

/**
 * One grouping, used by the sidebar and the phone's overflow sheet alike.
 *
 * The sheet already grouped its destinations while the sidebar - the roomier
 * surface - was a flat list of thirteen. Both now say the same thing: the work,
 * the money, and the things you set up once.
 */
type NavGroupId = 'work' | 'money' | 'setup';

const NAV_GROUP_ORDER: NavGroupId[] = ['work', 'money', 'setup'];


/**
 * Every destination this person may open on this surface, in navigation
 * order. Shared by the shell and the hub pages so both list the same screens.
 */
export function useNavItems(): NavItem[] {
  const { profile, memberships } = useSession();
  // The control-plane entry is appended from the server's answer rather than
  // derived from the legacy role, which cannot express workspace authority.
  // Placed before Users so Administration keeps its existing reading order.
  const { canOpenControlPlane } = useControlPlaneAccess();
  // The public CRM never offers the installation's own administration. The
  // database refuses it to a non-owner anyway; this stops the public build
  // showing a door that only the operator environment has.
  const surface = useSurface();
  const roleItems = withNextActionQueueNav(
    navItemsFor(profile?.role, memberships)
      .filter((item) => isPathAvailableOnSurface(item.path, surface)),
    surface,
  );
  return useMemo<NavItem[]>(() => {
    if (!canOpenControlPlane) return roleItems;
    const workspaces: NavItem = {
      path: '/workspaces',
      label: 'nav.workspaces',
      // Only reached when the server already said yes; the capability is
      // carried so the NavItem shape stays uniform, never to decide access.
      capability: 'viewNotifications',
    };
    const usersAt = roleItems.findIndex((item) => item.path === '/users');
    if (usersAt === -1) return [...roleItems, workspaces];
    return [...roleItems.slice(0, usersAt), workspaces, ...roleItems.slice(usersAt)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canOpenControlPlane, profile?.role, memberships, surface]);
}

export function AppShell({ children }: { children: ReactNode }) {
  const { profile, account, signOut } = useSession();
  const { path } = useRouter();
  const { t, label, language } = useLanguage();
  const items = useNavItems();
  const {
    artists,
    selectedArtistId,
    loading: artistScopeLoading,
    error: artistScopeError,
    setSelectedArtistId,
  } = useArtistScope();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreSheetRef = useRef<HTMLElement | null>(null);
  const moreDrag = useSheetDrag(moreSheetRef, () => setMoreOpen(false));
  const currentPathRef = useRef(path);
  currentPathRef.current = path;

  const primaryItems = MOBILE_PRIMARY_PATHS
    .map((primaryPath) => items.find((item) => item.path === primaryPath))
    .filter((item): item is NavItem => Boolean(item));
  const primaryPaths = new Set(primaryItems.map((item) => item.path));
  const overflowItems = items.filter((item) => !primaryPaths.has(item.path));
  const overflowGroups = compactOverflowGroups(overflowItems);
  const sidebarGroups = groupNavItems(items);
  const overflowIsActive = overflowItems.some((item) => isActivePath(item.path, path))
    || path === HUB_PATHS.money
    || path === HUB_PATHS.setup;
  const activeItem = items.find((item) => isActivePath(item.path, path));
  const hubTitle = path === HUB_PATHS.money
    ? t('nav.money')
    : path === HUB_PATHS.setup ? t('nav.settings') : null;
  const profileName = profile?.display_name || profile?.email || 'CRM';
  // What the person is, not which authorization role carries it. The server
  // works this out from the membership rows authorization itself reads
  // (public.account_overview); if that read failed there is no answer to show
  // and the interface says what it has always said - the global role.
  const roleLabel = account
    ? t(`userRole.${account.user_role}`)
    : profile ? label('role', profile.role) : '';
  const moreLabel = language === 'ru' ? 'Ещё' : 'More';
  const pageScope = pageScopeFor(path);
  const itemLabel = (item: NavItem) => (item.path === '/automations'
    ? (language === 'ru' ? 'Автоматические сообщения' : 'Automatic messages')
    : t(NAV_KEYS[item.path] ?? item.label));
  // Exactly the screens the sidebar offers this person, in the same order.
  const destinations: QuickDestination[] = sidebarGroups
    .flatMap((group) => group.items)
    .map((item) => ({ path: item.path, label: itemLabel(item) }));

  useEffect(() => {
    setMoreOpen(false);
  }, [path]);

  useEffect(() => {
    if (!moreOpen) return undefined;

    const openedPath = path;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      const sheet = moreSheetRef.current;
      const firstFocusable = sheet ? focusableElements(sheet)[0] : null;
      (firstFocusable ?? sheet)?.focus();
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      const sheet = moreSheetRef.current;
      if (!sheet) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        setMoreOpen(false);
        return;
      }

      if (event.key !== 'Tab') return;
      const focusable = focusableElements(sheet);
      if (focusable.length === 0) {
        event.preventDefault();
        sheet.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === first || !sheet.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !sheet.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      // Route navigation should move attention into the destination rather than
      // pull it back to a control that is no longer relevant. Explicit dismiss
      // actions restore the trigger because the route has not changed.
      if (currentPathRef.current === openedPath) moreTriggerRef.current?.focus();
    };
  }, [moreOpen]);

  return (
    <div className="app">
      <aside className="sidebar" aria-label={t('nav.sections')}>
        <div className="sidebar-brand">
          <span className="sidebar-brand-mark" aria-hidden="true">V</span>
          <span>
            <strong>Vishar</strong>
            <small>CRM</small>
          </span>
        </div>
        {/* Grouped exactly as the phone's overflow sheet groups, so the two
            surfaces tell one story. This was a flat list of thirteen. */}
        <nav className="sidebar-nav">
          {sidebarGroups.map((group) => {
            // Named through `aria-label` rather than a heading: the group label
            // is a divider, and adding it to the document outline would put
            // three headings above every page's own.
            return (
              <div
                key={group.id}
                className="sidebar-group"
                role="group"
                aria-label={navGroupLabel(group.id, language)}
              >
                {/* A money or setup group with more than one screen names its
                    hub, so the desktop reaches the same overview the phone
                    does. A plain divider stays hidden from assistive
                    technology; the group's aria-label already names it. */}
                {group.id !== 'work' && group.items.length > 1 ? (
                  <Link
                    to={HUB_PATHS[group.id]}
                    className="sidebar-group-heading sidebar-group-hub"
                    ariaCurrent={path === HUB_PATHS[group.id] ? 'page' : undefined}
                  >
                    {navGroupLabel(group.id, language)}
                  </Link>
                ) : (
                  <span className="sidebar-group-heading" aria-hidden="true">
                    {navGroupLabel(group.id, language)}
                  </span>
                )}
                {group.items.map((item) => (
                  <NavigationLink
                    key={item.path}
                    item={item}
                    path={path}
                    label={itemLabel(item)}
                  />
                ))}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-user">
          <span className="profile-avatar" aria-hidden="true">{initials(profileName)}</span>
          <span className="sidebar-user-copy">
            <strong>{profileName}</strong>
            {roleLabel ? <small>{roleLabel}</small> : null}
          </span>
        </div>
      </aside>

      <div className="app-workspace">
        <header className="topbar">
          <div className="topbar-main">
            <div className="topbar-identity">
              <h1>
                {/* The page, not the product: on a phone this line said
                    "Vishar CRM" on every screen. */}
                {hubTitle ?? (activeItem ? itemLabel(activeItem) : 'Vishar CRM')}
              </h1>
            </div>
            <ProfileMenu
              profileName={profileName}
              roleLabel={roleLabel}
              accountPath={ACCOUNT_PATH}
              accountLabel={t('account.openAccount')}
              menuLabel={t('account.menuLabel')}
              signOutLabel={t('common.signOut')}
              path={path}
              onSignOut={() => { void signOut(); }}
            />
          </div>

          <ArtistScopeControl
            scope={pageScope}
            language={language}
            artists={artists}
            selectedArtistId={selectedArtistId}
            loading={artistScopeLoading}
            error={artistScopeError}
            label={t('artistScope.label')}
            allAssignedLabel={t('artistScope.allAssigned')}
            onChange={setSelectedArtistId}
          />
          <QuickSwitcher destinations={destinations} />
        </header>

        <main className="container" id="main">{children}</main>
      </div>

      <nav className="tabbar" aria-label={t('nav.sections')}>
        {primaryItems.map((item) => (
          <NavigationLink
            key={item.path}
            item={item}
            path={path}
            label={itemLabel(item)}
            mobile
          />
        ))}
        {overflowItems.length > 0 ? (
          <button
            ref={moreTriggerRef}
            type="button"
            className="tabbar-item"
            aria-expanded={moreOpen}
            aria-controls="mobile-more-navigation"
            aria-current={overflowIsActive ? 'page' : undefined}
            onClick={() => setMoreOpen((open) => !open)}
          >
            <NavIcon path="more" />
            <span>{moreLabel}</span>
          </button>
        ) : null}
      </nav>

      {moreOpen && overflowItems.length > 0 ? (
        <>
          <button
            type="button"
            className="nav-sheet-backdrop"
            aria-label={language === 'ru' ? 'Закрыть меню' : 'Close menu'}
            onClick={() => setMoreOpen(false)}
          />
          <section
            ref={moreSheetRef}
            id="mobile-more-navigation"
            className="nav-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={t('nav.sections')}
            tabIndex={-1}
          >
            <div className="nav-sheet-head" {...moreDrag}>
              <div className="nav-sheet-handle" aria-hidden="true" />
              <h2>{t('nav.sections')}</h2>
            </div>
            <nav className="nav-sheet-groups" aria-label={t('nav.sections')}>
              {overflowGroups.map((group) => {
                const headingId = `mobile-more-${group.id}`;
                return (
                  <div
                    key={group.id}
                    className="nav-sheet-group"
                    role="group"
                    aria-labelledby={headingId}
                  >
                    <h3 id={headingId}>{sheetGroupLabel(group.id, language)}</h3>
                    <div className="nav-sheet-list">
                      {group.items.map((item) => (
                        <NavigationLink
                          key={item.path}
                          item={item}
                          path={path}
                          label={itemLabel(item)}
                          sheet
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </nav>
          </section>
        </>
      ) : null}
    </div>
  );
}

function ArtistScopeControl({
  scope,
  language,
  artists,
  selectedArtistId,
  loading,
  error,
  label,
  allAssignedLabel,
  onChange,
}: {
  scope: PageScope;
  language: Language;
  artists: { id: string; display_name: string }[];
  selectedArtistId: string | null;
  loading: boolean;
  error: boolean;
  label: string;
  allAssignedLabel: string;
  onChange: (artistId: string | null) => void;
}) {
  if (scope === 'index') return null;
  if (scope !== 'artist') {
    const copy = scopeContextCopy(scope, language);
    return (
      <div className="artist-scope-control is-note">
        <div className="scope-note" role="status">
          <strong>{copy.title}</strong>
          <span>{copy.hint}</span>
        </div>
      </div>
    );
  }

  if (error) {
    const copy = artistScopeErrorCopy(language);
    return (
      <div className="artist-scope-control is-note">
        <div className="notice warn" role="alert">
          <strong style={{ display: 'block' }}>{copy.title}</strong>
          <span>{copy.hint}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="artist-scope-control">
      <label htmlFor="artist-scope">{label}</label>
      <select
        id="artist-scope"
        aria-label={label}
        value={selectedArtistId ?? ''}
        disabled={loading}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">{allAssignedLabel}</option>
        {artists.map((artist) => (
          <option key={artist.id} value={artist.id}>{artist.display_name}</option>
        ))}
      </select>
    </div>
  );
}

/**
 * The account popover.
 *
 * This was a native `<details>`, which behaves like a menu until you tap
 * somewhere else: `<details>` has no notion of "outside", so the panel stayed
 * open over whatever you tapped next. It is a controlled popover now, dismissed
 * by a pointer outside it, by Escape, and by arriving somewhere new.
 *
 * `pointerdown` rather than `click` is what makes "tapping outside closes it"
 * and "tapping a control inside runs the control" both true: the event starts
 * inside the panel for anything the panel owns, so those never reach the
 * dismiss path, and the control's own click still lands.
 *
 * The person's name is a real Link to their account rather than a decorated
 * span - so it is reachable by keyboard, announced as a link, and openable in a
 * new tab like every other destination in the CRM.
 */
function ProfileMenu({
  profileName,
  roleLabel,
  accountPath,
  accountLabel,
  menuLabel,
  signOutLabel,
  path,
  onSignOut,
}: {
  profileName: string;
  roleLabel: string;
  accountPath: string;
  accountLabel: string;
  menuLabel: string;
  signOutLabel: string;
  path: string;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Somewhere new means the popover has done its job.
  useEffect(() => { setOpen(false); }, [path]);

  useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event: PointerEvent) => {
      const container = containerRef.current;
      const target = event.target;
      if (!container || !(target instanceof Node) || container.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    // Both are removed on every close and on unmount, so nothing outlives the
    // render that added it.
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="profile-menu" ref={containerRef}>
      <button
        type="button"
        className="profile-trigger"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="profile-panel"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="profile-avatar" aria-hidden="true">{initials(profileName)}</span>
        <span className="profile-trigger-copy">
          <strong>{profileName}</strong>
          {roleLabel ? <small>{roleLabel}</small> : null}
        </span>
        <span className="profile-chevron" aria-hidden="true">⌄</span>
      </button>
      {open ? (
        <div className="profile-panel" id="profile-panel">
          {/* The name is the control. Its accessible name says where it goes,
              because "Sam" on its own does not. */}
          <Link
            to={accountPath}
            className="profile-panel-account"
            ariaCurrent={path === accountPath ? 'page' : undefined}
          >
            <span className="profile-panel-user">
              <strong>{profileName}</strong>
              {roleLabel ? <small>{roleLabel}</small> : null}
            </span>
            <span className="profile-panel-account-hint">{accountLabel}</span>
          </Link>
          <LanguageSwitcher />
          <button type="button" className="profile-signout" onClick={onSignOut}>{signOutLabel}</button>
        </div>
      ) : null}
    </div>
  );
}

function NavigationLink({
  item,
  path,
  label,
  mobile = false,
  sheet = false,
}: {
  item: NavItem;
  path: string;
  label: string;
  mobile?: boolean;
  sheet?: boolean;
}) {
  const active = isActivePath(item.path, path);
  const className = sheet ? 'nav-sheet-link' : mobile ? 'tabbar-item' : 'sidebar-link';
  return (
    <Link to={item.path} className={className} ariaCurrent={active ? 'page' : undefined}>
      <NavIcon path={item.path} />
      <span>{label}</span>
    </Link>
  );
}

export function groupNavItems(items: NavItem[]): { id: NavGroupId; items: NavItem[] }[] {
  const grouped = new Map<NavGroupId, NavItem[]>();
  for (const item of items) {
    const id = navGroupFor(item.path);
    const group = grouped.get(id) ?? [];
    group.push(item);
    grouped.set(id, group);
  }
  return NAV_GROUP_ORDER
    .map((id) => ({ id, items: grouped.get(id) ?? [] }))
    .filter((group) => group.items.length > 0);
}

type SheetGroupId = 'work' | 'manage';

/**
 * The phone's More sheet: the daily work as it is, then one entry per hub.
 * A hub that would stand for a single screen links to that screen instead, so
 * nobody taps through an overview with one row on it.
 */
export function compactOverflowGroups(items: NavItem[]): { id: SheetGroupId; items: NavItem[] }[] {
  const grouped = groupNavItems(items);
  const work = grouped.find((group) => group.id === 'work')?.items ?? [];
  const manage: NavItem[] = [];
  for (const id of ['money', 'setup'] as HubGroupId[]) {
    const children = grouped.find((group) => group.id === id)?.items ?? [];
    if (children.length === 1) manage.push(children[0]);
    if (children.length > 1) {
      manage.push({
        path: HUB_PATHS[id],
        label: id === 'money' ? 'nav.money' : 'nav.settings',
        // Carried for shape only; the hub page lists what the viewer may open.
        capability: children[0].capability,
      });
    }
  }
  return [
    { id: 'work' as const, items: work },
    { id: 'manage' as const, items: manage },
  ].filter((group) => group.items.length > 0);
}

function sheetGroupLabel(group: SheetGroupId, language: Language): string {
  if (group === 'work') return navGroupLabel('work', language);
  return language === 'ru' ? 'Управление' : 'Manage';
}

/**
 * Frequency, not entity. A destination belongs to `setup` when it is configured
 * and then left alone - which is what "Time off", "Automations" and the whole
 * administration group have in common, whatever table they read.
 */
export function navGroupFor(path: string): NavGroupId {
  if (path === '/finance' || path === '/payments' || path === '/money') return 'money';
  if (path === '/invoices' || path.startsWith('/invoices/')) return 'money';
  // Statistics reads the work rather than the money: its finance block is one
  // section of it and appears only where the database returns finance rows.
  if (path === '/statistics' || path === '/marketing') return 'work';
  if (
    path === '/availability'
    || path === '/automations'
    || path === '/notifications'
    || path === '/activity'
    || path === '/users'
    || path === '/workspaces'
    || path.startsWith('/workspaces/')
    || path.startsWith('/artists/')
    || path.startsWith('/integrations')
    || path === '/settings'
  ) return 'setup';
  return 'work';
}

function navGroupLabel(group: NavGroupId, language: Language): string {
  const labels: Record<Language, Record<NavGroupId, string>> = {
    en: {
      work: 'Work',
      money: 'Money',
      // Named like the hub it opens.
      setup: 'Settings',
    },
    ru: {
      work: 'Работа',
      money: 'Деньги',
      setup: 'Настройки',
    },
  };
  return labels[language][group];
}

function pageScopeFor(path: string): PageScope {
  if (path === HUB_PATHS.money || path === HUB_PATHS.setup) return 'index';
  if (path === '/clients' || path.startsWith('/clients/')) return 'shared';
  if (
    path === '/'
    || path === '/next-actions'
    || path === '/enquiries'
    || path.startsWith('/enquiries/')
    || path === '/projects'
    || path.startsWith('/projects/')
    || path === '/follow-ups'
    || path === '/appointments'
    || path === '/sessions'
    || path === '/availability'
    || path === '/automations'
    || path.startsWith('/automations/')
    || path === '/activity'
    // The Inbox reads artist-owned rows - communication_conversations and
    // email_messages are both scoped by artist_id - and InboxPage has always
    // filtered by the selected artist. Classifying it as global put a "not
    // filtered by artist" notice above a list that was being filtered by
    // artist, and hid the control that decides it.
    || path === '/inbox'
    // A conversation sits beside that same list on a wide screen.
    || path.startsWith('/inbox/')
    // Payments is artist-owned: deposit settings, the destination catalogue,
    // the deposit policy and every reconciliation candidate belong to exactly
    // one artist, and PaymentsPage cannot render without one. Classifying it
    // as global hid the selector on the one screen that requires a selection.
    || path === '/payments'
    // Every figure on Statistics is an artist-owned record, and the screen
    // passes the selected artist into each read.
    || path === '/marketing'
    || path === '/statistics'
  ) return 'artist';
  return 'global';
}

function scopeContextCopy(scope: Exclude<PageScope, 'artist' | 'index'>, language: Language) {
  if (scope === 'shared') {
    return language === 'ru'
      ? { title: 'Все мастера', hint: 'Клиенты общие: список не зависит от выбранного мастера.' }
      : { title: 'All artists', hint: 'Clients are shared: the list does not depend on the selected artist.' };
  }
  return language === 'ru'
    ? { title: 'Все мастера', hint: 'Раздел общий для всех мастеров.' }
    : { title: 'All artists', hint: 'This section covers every artist.' };
}

function artistScopeErrorCopy(language: Language) {
  return language === 'ru'
    ? {
        title: 'Не удалось загрузить список мастеров',
        hint: 'Обновите страницу. Доступ к данным по-прежнему контролируется базой данных.',
      }
    : {
        title: 'Artist list unavailable',
        hint: 'Reload the page. Database access controls remain authoritative.',
      };
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

function isActivePath(itemPath: string, currentPath: string): boolean {
  if (itemPath === '/') return currentPath === '/';
  // A hub is where you are whenever you are on one of the screens it lists.
  if (itemPath === HUB_PATHS.money) return navGroupFor(currentPath) === 'money';
  if (itemPath === HUB_PATHS.setup) return navGroupFor(currentPath) === 'setup';
  if (itemPath === '/appointments' && currentPath === '/sessions') return true;
  if (itemPath === '/integrations') return currentPath === '/integrations' || currentPath === '/integrations/calendar';
  return currentPath === itemPath || currentPath.startsWith(`${itemPath}/`);
}

function initials(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'V';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function NavIcon({ path }: { path: string }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };

  switch (path) {
    case '/next-actions':
      return <svg {...common}><path d="m3 6 2 2 4-4M11 6h10m-18 6 2 2 4-4m2 2h10m-18 6 2 2 4-4m2 2h10" /></svg>;
    case '/':
      return <svg {...common}><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>;
    // The Inbox holds a thumb slot, so it cannot fall through to the default
    // glyph: that is the same three dots the More trigger uses.
    case '/inbox':
      return <svg {...common}><path d="M4 5h16v11H9l-4 3.5V16H4z" /></svg>;
    case '/enquiries':
      return <svg {...common}><path d="M4 5h16v14H4z" /><path d="M4 13h4l2 3h4l2-3h4" /></svg>;
    case '/clients':
      return <svg {...common}><circle cx="9" cy="8" r="3" /><path d="M3.5 20a5.5 5.5 0 0 1 11 0" /><circle cx="17" cy="9" r="2.5" /><path d="M15.5 14.5A5 5 0 0 1 21 19" /></svg>;
    case '/follow-ups':
      return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /><path d="m8.5 12 2 2 4-4" /></svg>;
    case '/projects':
      return <svg {...common}><path d="M3 6.5h7l2 2h9v10.5H3z" /><path d="M3 6.5V5h7l2 2" /></svg>;
    case '/appointments':
    case '/sessions':
      return <svg {...common}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /><path d="M8 14h3M8 17h6" /></svg>;
    case '/availability':
      return <svg {...common}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /><path d="M8 15h8" /></svg>;
    case '/automations':
      return <svg {...common}><path d="M5 7h14M5 12h14M5 17h14" /><circle cx="9" cy="7" r="2" fill="var(--surface)" /><circle cx="15" cy="12" r="2" fill="var(--surface)" /><circle cx="11" cy="17" r="2" fill="var(--surface)" /></svg>;
    case '/users':
      return <svg {...common}><circle cx="12" cy="8" r="3" /><path d="M5.5 20a6.5 6.5 0 0 1 13 0" /><path d="M19 5v4M17 7h4" /></svg>;
    case '/activity':
      return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
    case '/money':
      return <svg {...common}><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18" /><path d="M7 15h3" /></svg>;
    case '/settings':
      return <svg {...common}><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1" /></svg>;
    case '/marketing':
      return <svg {...common}><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>;
    case '/statistics':
      return <svg {...common}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>;
    case '/invoices':
      return <svg {...common}><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5" /><path d="M9 13h7M9 17h5" /></svg>;
    case '/payments':
      return <svg {...common}><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10.5h18M7 15.5h4" /></svg>;
    case '/integrations':
      return <svg {...common}><path d="M9 3v5M15 3v5" /><path d="M6 8h12v3a6 6 0 0 1-12 0z" /><path d="M12 17v4" /></svg>;
    case '/notifications':
      return <svg {...common}><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" /><path d="M10 21h4" /></svg>;
    case '/workspaces':
      return <svg {...common}><path d="M4 21V5l8-2v18M12 9h8v12M2 21h20" /><path d="M8 8v.01M8 12v.01M8 16v.01M16 13v.01M16 17v.01" /></svg>;
    default:
      return <svg {...common}><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" /></svg>;
  }
}