import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listNotifications: vi.fn(),
  refreshMyChatgptPluginAuthStatus: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  snoozeFollowUp: vi.fn(),
}));
const actor = vi.hoisted(() => ({ id: 'profile-a', accessKey: '1' }));
const language = vi.hoisted(() => ({ current: 'en' as 'en' | 'ru' }));

vi.mock('../lib/session', () => ({ useApi: () => mocks, useSession: () => ({ profile: { id: actor.id }, accessKey: actor.accessKey }) }));
vi.mock('../components/PersonalTelegramNotifications', () => ({
  PersonalTelegramNotifications: () => null,
}));
vi.mock('../lib/web-push/PersonalWebPushNotifications', () => ({ PersonalWebPushNotifications: () => null }));
vi.mock('../lib/i18n', async () => {
  const actual = await vi.importActual<typeof import('../lib/i18n')>('../lib/i18n');
  return {
    ...actual,
    useLanguage: () => ({
      language: language.current,
      t: (key: string, params?: Record<string, string | number>) => actual.translate(language.current, key, params),
    }),
  };
});

import { NotificationsPage } from '../pages/NotificationsPage';
import { clearTodayCache, setTodayCacheOwner, trackTodayWrites, useTodayResource } from '../lib/today-resource';

function row(id: string, status: 'delivered' | 'pending' | 'read' | 'dismissed') {
  return {
    id,
    artist_id: null,
    artist_label: null,
    notification_type: 'follow_up.due',
    title: `Title ${id}`,
    body: null,
    entity_type: null,
    entity_id: null,
    priority: 'normal' as const,
    status,
    scheduled_at: new Date().toISOString(),
    read_at: status === 'read' ? new Date().toISOString() : null,
  };
}

// The page asks for the newest page plus one pending and one delivered row.
function serve(pages: ReturnType<typeof row>[][]) {
  let load = 0;
  mocks.listNotifications.mockImplementation(async (status?: string, limit?: number) => {
    const page = pages[Math.min(load, pages.length - 1)];
    if (status === undefined) return page;
    const matching = page.filter((item) => item.status === status).slice(0, limit ?? 50);
    if (status === 'pending') load += 1;
    return matching;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearTodayCache();
  setTodayCacheOwner('profile-a#1');
  actor.id = 'profile-a'; actor.accessKey = '1';
  mocks.refreshMyChatgptPluginAuthStatus.mockResolvedValue({ connection_state: 'unknown', last_oauth_refresh_at: null });
  language.current = 'en';
});

describe('Notifications: mark all as read', () => {
  it('authorizes the post-notice read, not a snapshot from before a tracked preparation write', async () => {
    let finish!: () => void;
    const prepare = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const api = trackTodayWrites({ refreshNotice: prepare });
    const loader = vi.fn().mockResolvedValue('new unread state');
    const open = () => renderHook(() => useTodayResource(api, 'profile-a', 'notices', loader, 15_000, () => false, {
      beforeRead: () => api.refreshNotice(), revalidateOnOpen: true,
    }));
    const first = open();
    await waitFor(() => expect(finish).toBeDefined());
    expect(loader).not.toHaveBeenCalled();
    expect(first.result.current.isCurrentForAction()).toBe(false);
    // An explicit Retry while the notice write is held must join the same
    // preparation/read promise rather than starting another notice write.
    const retry = first.result.current.reload();
    expect(first.result.current.reload()).toBe(retry);
    expect(prepare).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); await retry; });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(first.result.current.isCurrentForAction()).toBe(true));
    first.unmount();
    const warm = open();
    expect(warm.result.current.data).toBe('new unread state');
    expect(warm.result.current.isCurrentForAction()).toBe(false);
    await waitFor(() => expect(warm.result.current.loading).toBe(true));
    await act(async () => finish());
    await waitFor(() => expect(warm.result.current.isCurrentForAction()).toBe(true));
    expect(loader).toHaveBeenCalledTimes(2);
    warm.unmount();
  });

  it('keeps the warm list visible but blocks actions until the notice and all unread reads settle; a new actor is cold', async () => {
    serve([[row('old', 'delivered')], [row('new', 'read')]]);
    const first = render(<NotificationsPage />);
    const initial = await screen.findByRole('button', { name: 'Mark all as read' });
    expect(initial).toBeEnabled();
    expect(mocks.refreshMyChatgptPluginAuthStatus).toHaveBeenCalledTimes(1);
    expect(mocks.listNotifications).toHaveBeenCalledTimes(3);
    first.unmount();
    let finish!: (value: unknown) => void;
    mocks.refreshMyChatgptPluginAuthStatus.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const warm = render(<NotificationsPage />);
    expect(screen.getByText('Title old')).toBeInTheDocument();
    const pending = screen.getByRole('button', { name: 'Mark all as read' });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(mocks.markAllNotificationsRead).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.refreshMyChatgptPluginAuthStatus).toHaveBeenCalledTimes(2));
    expect(mocks.listNotifications).toHaveBeenCalledTimes(3);
    await act(async () => finish({ connection_state: 'authorization_present', last_oauth_refresh_at: null }));
    expect(await screen.findByText('Title new')).toBeInTheDocument();
    expect(screen.queryByText('Title old')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
    expect(mocks.listNotifications).toHaveBeenCalledTimes(6);
    warm.unmount();
    actor.id = 'profile-b'; actor.accessKey = '2';
    setTodayCacheOwner('profile-b#2');
    const cold = render(<NotificationsPage />);
    expect(screen.queryByText('Title new')).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.listNotifications).toHaveBeenCalledTimes(9));
    cold.unmount();
  });

  it('marks everything read with one server call and reloads', async () => {
    serve([
      [row('n1', 'delivered'), row('n2', 'pending'), row('n3', 'read')],
      [row('n1', 'read'), row('n2', 'read'), row('n3', 'read')],
    ]);
    mocks.markAllNotificationsRead.mockResolvedValue(2);

    render(<NotificationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));

    await waitFor(() => expect(mocks.markAllNotificationsRead).toHaveBeenCalledTimes(1));
    expect(mocks.markNotificationRead).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument());
    expect(mocks.listNotifications).toHaveBeenCalledTimes(6);
  });

  it('is offered when an unread row is older than the loaded page', async () => {
    mocks.listNotifications.mockImplementation(async (status?: string) => {
      if (status === 'delivered') return [row('old', 'delivered')];
      if (status === 'pending') return [];
      return [row('n3', 'read')];
    });
    render(<NotificationsPage />);
    expect(await screen.findByRole('button', { name: 'Mark all as read' })).toBeInTheDocument();
  });

  it('is not offered when nothing is unread', async () => {
    serve([[row('n3', 'read')]]);
    render(<NotificationsPage />);
    expect(await screen.findByText('Title n3')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
  });

  it('uses Russian copy in Russian mode and never lists dismissed rows', async () => {
    language.current = 'ru';
    serve([[row('n1', 'delivered'), row('n9', 'dismissed')]]);
    render(<NotificationsPage />);
    expect(await screen.findByRole('button', { name: 'Отметить всё прочитанным' })).toBeInTheDocument();
    expect(screen.getByText('Новые (1)')).toBeInTheDocument();
    expect(screen.queryByText('Title n9')).not.toBeInTheDocument();
  });
});
