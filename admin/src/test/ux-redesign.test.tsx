// The daily paths the 2026-12 redesign changed: finding a client from any
// screen, narrowing Today, answering from a list that stays, starting a
// booking, and seeing which deposits are still owed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { timeUntil, upcomingBookings } from '../components/TodayNextUp';
import type { Appointment } from '../lib/appointment-api';
import { buildDayLine } from '../lib/day-line';
import { swipeResult } from '../lib/use-swipe';
import { clientGroupTitle, countTodayGroups, gatherByClient, groupByClient, todayGroupFor, todayVerb } from '../lib/today-groups';
import { clearTodayCache } from '../lib/today-resource';
import type { TodayItemKind } from '../lib/today-workspace';
import {
  CLIENT_ID, ENQUIRY_ID, PROJECT_ID, SESSION, SESSION_ID, VLADIMIR_ARTIST_ID, renderWithSession,
} from './fixtures';

const FIRST = 'ba000000-0000-4000-8000-000000000011';
const SECOND = 'ba000000-0000-4000-8000-000000000012';

function conversation(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id, artist_id: VLADIMIR_ARTIST_ID, channel: 'whatsapp', link_state: 'linked', state: 'open',
    client_id: CLIENT_ID, client_name: name, enquiry_id: ENQUIRY_ID,
    external_username: null, external_display_label: null,
    last_message_at: '2026-08-30T09:00:00Z', last_inbound_at: '2026-08-30T09:00:00Z',
    last_outbound_at: '2026-08-29T09:00:00Z', operator_read_at: null, has_unread: true,
    latest_preview: `Hello from ${name}`, latest_direction: 'inbound', latest_message_type: 'text',
    ...overrides,
  };
}

describe('quick find', () => {
  it('opens with Ctrl K on any keyboard layout, finds a client and opens the card', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/enquiries' });
    const trigger = await screen.findByRole('button', { name: /^Quick find/ });
    // The physical K key on a Russian layout. The shell starts listening in an
    // effect, which a slow machine may run after the button is already there.
    const name = 'Client, phone or section';
    await waitFor(() => {
      if (!screen.queryByRole('combobox', { name })) fireEvent.keyDown(document, { key: 'л', code: 'KeyK', ctrlKey: true });
      expect(screen.getByRole('combobox', { name })).toBeInTheDocument();
    });
    const field = screen.getByRole('combobox', { name });
    expect(field).toHaveFocus();

    fireEvent.change(field, { target: { value: 'Fixture' } });
    const option = await screen.findByRole('option', { name: /Fixture Client/ });
    expect(option).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByText('Next action')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Search and jump' })).not.toBeInTheDocument();
    expect(trigger).toBeInTheDocument();
  });

  it('does not open a section while the client answer is still out, and Escape gives focus back', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/enquiries' });
    const trigger = await screen.findByRole('button', { name: /^Quick find/ });
    fireEvent.click(trigger);
    const field = await screen.findByRole('combobox', { name: 'Client, phone or section' });
    fireEvent.change(field, { target: { value: 'cal' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('dialog', { name: 'Search and jump' })).toBeInTheDocument();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Search and jump' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('offers only the sections this role may open', async () => {
    renderWithSession(<App />, { role: 'read_only', path: '/enquiries' });
    fireEvent.click(await screen.findByRole('button', { name: /^Quick find/ }));
    const list = await screen.findByRole('listbox');
    expect(within(list).getByRole('option', { name: 'Calendar' })).toBeInTheDocument();
    expect(within(list).queryByRole('option', { name: 'Users' })).not.toBeInTheDocument();
  });
});

describe('Today', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  it('puts a new kind from the server in a group instead of dropping it', () => {
    expect(todayGroupFor('something_new' as TodayItemKind)).toBe('system');
    expect(todayVerb('something_new' as TodayItemKind, 'ru')).toBe('Открыть');
    expect(countTodayGroups([{ kind: 'reply' }, { kind: 'deposit_outstanding' }, { kind: 'reply' }]))
      .toEqual({ clients: 2, bookings: 0, money: 1, system: 0 });
  });

  it('skips finished and cancelled bookings when it looks for the next one', () => {
    const at = (id: string, start: string, end: string, status = 'confirmed') => (
      { ...SESSION, id, start_at: start, end_at: end, status } as unknown as Appointment
    );
    const rows = [
      at('late', '2026-09-01T15:00:00Z', '2026-09-01T16:00:00Z'),
      at('over', '2026-09-01T06:00:00Z', '2026-09-01T07:00:00Z'),
      at('off', '2026-09-01T09:00:00Z', '2026-09-01T10:00:00Z', 'cancelled'),
      at('running', '2026-09-01T07:30:00Z', '2026-09-01T09:00:00Z'),
    ];
    expect(upcomingBookings(rows, Date.now()).map((row) => row.id)).toEqual(['running', 'late']);
  });

  it('leads with the next booking and narrows the list by group', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/' });
    const next = await screen.findByRole('region', { name: 'Next booking' });
    expect(within(next).getByRole('link', { name: /Fixture Client/ }))
      .toHaveAttribute('href', `#/appointments/${SESSION_ID}`);

    const needs = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' })).closest('section') as HTMLElement;
    await within(needs).findByText('Waiting for your reply');
    const filter = within(needs).getByRole('group', { name: 'Show' });
    const all = within(filter).getByRole('button', { name: /^All/ });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    const other = within(filter).getAllByRole('button').find((b) => !/^(All|Clients)/.test(b.textContent ?? ''));
    fireEvent.click(other as HTMLElement);
    expect(within(needs).queryByText('Waiting for your reply')).not.toBeInTheDocument();
    fireEvent.click(all);
    expect(within(needs).getByText('Waiting for your reply')).toBeInTheDocument();
  });
});

describe('inbox beside the conversation', () => {
  const original = window.matchMedia;
  let wide = true;
  let listeners: (() => void)[] = [];
  beforeEach(() => {
    wide = true;
    listeners = [];
    window.matchMedia = ((query: string) => ({
      get matches() { return query.includes('1180') ? wide : false; },
      media: query, onchange: null,
      addEventListener: (_: string, listener: () => void) => { if (query.includes('1180')) listeners.push(listener); },
      removeEventListener: (_: string, listener: () => void) => { listeners = listeners.filter((item) => item !== listener); },
      addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => true,
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => { window.matchMedia = original; });

  const conversations = [conversation(FIRST, 'Ada Example'), conversation(SECOND, 'Bo Example')];

  it('keeps the list and its filter, and marks the open row', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/inbox/${FIRST}?view=needs_reply`, conversations });
    const other = (await screen.findByText('Hello from Bo Example')).closest('a') as HTMLElement;
    expect(other).toHaveAttribute('href', `#/inbox/${SECOND}?view=needs_reply`);
    const open = document.querySelector('.msg-row[aria-current="page"]');
    expect(open).toHaveAttribute('href', `#/inbox/${FIRST}?view=needs_reply`);
    expect(other.querySelector('.msg-dot')).not.toBeNull();
  });

  const openRow = () => document.querySelector('.msg-row[aria-current="page"]') as HTMLElement;
  const markReads = (calls: { name: string }[]) => calls.filter((call) => call.name === 'mark_communication_conversation_read');

  it.each([
    ['the read mark fails', { role: 'owner' as const, failRpc: 'mark_communication_conversation_read' }, true],
    ['the person may only read', { role: 'read_only' as const }, false],
  ])('keeps the open row unread when %s', async (_, options, asksServer) => {
    const { rpcCalls } = renderWithSession(<App />, { ...options, path: `/inbox/${FIRST}`, conversations });
    await screen.findByText('Hello from Bo Example');
    if (asksServer) await waitFor(() => expect(markReads(rpcCalls).length).toBeGreaterThan(0));
    // The list has asked the server again since the conversation was opened.
    const reads = () => rpcCalls.filter((call) => call.name === 'list_communication_conversations').length;
    const before = reads();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(before).toBeGreaterThan(0);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    if (!asksServer) expect(markReads(rpcCalls)).toHaveLength(0);
    expect(openRow()).toHaveClass('is-unread');
    expect(within(openRow()).getByRole('img', { name: 'Unread' })).toBeInTheDocument();
  });

  it('clears the open row once the server says it is read', async () => {
    const rows = [conversation(FIRST, 'Ada Example'), conversation(SECOND, 'Bo Example')];
    renderWithSession(<App />, { role: 'owner', path: `/inbox/${FIRST}`, conversations: rows });
    await screen.findByText('Hello from Bo Example');
    expect(within(openRow()).getByRole('img', { name: 'Unread' })).toBeInTheDocument();
    rows[0]!.has_unread = false;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(within(openRow()).queryByRole('img', { name: 'Unread' })).not.toBeInTheDocument());
    expect(openRow()).not.toHaveClass('is-unread');
  });

  it('asks for a conversation when none is open', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/inbox', conversations });
    expect(await screen.findByText('Choose a conversation')).toBeInTheDocument();
    expect(await screen.findAllByText('Hello from Bo Example')).toHaveLength(1);
  });

  it('keeps a half-typed reply when the window becomes narrow', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/inbox/${FIRST}`, conversations });
    const main = await waitFor(() => {
      const node = document.querySelector('.inbox-split-main textarea');
      expect(node).not.toBeNull();
      return node as HTMLTextAreaElement;
    });
    fireEvent.change(main, { target: { value: 'Yes, Friday' } });
    wide = false;
    act(() => { listeners.forEach((listener) => listener()); });
    expect(document.querySelector('.inbox-split-list')).toBeNull();
    expect(document.querySelector('.inbox-split-main textarea')).toBe(main);
    expect(main).toHaveValue('Yes, Friday');
  });
});

describe('inbox on a phone', () => {
  it('says who is waiting in words', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: '/inbox',
      conversations: [
        conversation(FIRST, 'Ada Example'),
        conversation(SECOND, 'Bo Example', { latest_direction: 'outbound', has_unread: false, last_outbound_at: '2026-08-30T10:00:00Z', last_message_at: '2026-08-30T10:00:00Z' }),
      ],
    });
    const waiting = (await screen.findByText('Hello from Ada Example')).closest('a') as HTMLElement;
    expect(within(waiting).getByText('Needs reply')).toBeInTheDocument();
    const answered = screen.getByText(/Hello from Bo Example/).closest('a') as HTMLElement;
    expect(within(answered).queryByText('Needs reply')).not.toBeInTheDocument();
  });
});

describe('calendar', () => {
  it('goes from the button to the first question of a new booking', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/appointments' });
    fireEvent.click(await screen.findByRole('button', { name: 'New booking' }));
    const section = document.getElementById('new-booking') as HTMLElement;
    const artist = within(section).getAllByRole('button')[0]!;
    expect(artist).toHaveFocus();
    fireEvent.click(artist);
    expect(await screen.findByText('Who is this for?')).toBeInTheDocument();
    // The data reload in between must not drop the person at the top again.
    await waitFor(() => expect(document.getElementById('smart-booking-client-search')).toHaveFocus());
  });

  it('offers no booking button to a role that may not book', async () => {
    renderWithSession(<App />, { role: 'read_only', path: '/appointments' });
    await screen.findByRole('grid');
    expect(screen.queryByRole('button', { name: 'New booking' })).not.toBeInTheDocument();
  });
});

describe('projects', () => {
  it('narrows to requested deposits and colours the state', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/projects' });
    const filter = await screen.findByRole('group', { name: 'Show' });
    const deposit = within(filter).getByRole('button', { name: /^Deposit requested/ });
    fireEvent.click(deposit);
    expect(deposit).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Deposit: requested')).toHaveClass('tone-warn');
  });
});

describe('second pass', () => {
  it('keeps one client together without mixing up two people of one name', () => {
    const rows = [
      { key: 'a1', clientId: 'a' }, { key: 'b1', clientId: 'b' }, { key: 'none', clientId: null }, { key: 'a2', clientId: 'a' },
    ];
    expect(gatherByClient(rows).map((row) => row.key)).toEqual(['a1', 'a2', 'b1', 'none']);
  });

  it('makes one block per client, and none out of rows that name nobody', () => {
    const rows = [
      { key: 'a1', clientId: 'a', subject: 'Ann' }, { key: 'a2', clientId: 'a', subject: 'Ann' },
      { key: 'x', clientId: null, subject: null }, { key: 'y', clientId: null, subject: null },
    ];
    expect(groupByClient(rows).map((group) => group.map((row) => row.key))).toEqual([['a1', 'a2'], ['x'], ['y']]);
  });

  it('shows a client once, with the rest and their dismiss buttons one tap away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') });
    try {
      renderWithSession(<App />, { role: 'owner', path: '/' });
      const needs = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' })).closest('section') as HTMLElement;
      const more = (await within(needs).findAllByRole('button', { name: /more:/ }))[0]!;
      const group = more.closest('.today-group') as HTMLElement;
      expect(group.querySelectorAll('.today-attention-main')).toHaveLength(1);
      expect(within(group).queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
      expect(more).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(more);
      expect(more).toHaveAttribute('aria-expanded', 'true');
      expect(group.querySelectorAll('.today-attention-main').length).toBeGreaterThan(1);
      expect(needs.querySelectorAll('.is-lead')).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('keeps one block for a client whose rows are titled differently', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') });
    clearTodayCache();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const row = (key: string, kind: string, subject: string | null, client_id: string | null, href: string) => ({
      key, kind, subject, client_id, href, artist_id: VLADIMIR_ARTIST_ID, urgent: false, detail: null, acknowledgement: null,
    });
    try {
      renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: {
        enabled: true, generated_at: '2026-09-01T08:00:00Z', artists: [], items: [
          row('task', 'overdue_follow_up', 'Ask for healed photos', CLIENT_ID, '/clients/task'),
          row('mail', 'conflict', 'someone@example.test', CLIENT_ID, '/clients/mail'),
          row('other', 'conflict', 'Someone Else', 'c9999999-9999-4999-8999-999999999999', '/clients/other'),
          // Same subject again after a different one: this is what repeated the key.
          row('again', 'overdue_follow_up', 'Ask for healed photos', CLIENT_ID, '/clients/again'),
          row('bare', 'deposit_outstanding', null, CLIENT_ID, '/clients/bare'),
        ],
      } });
      const needs = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' })).closest('section') as HTMLElement;
      const more = await within(needs).findByRole('button', { name: /^Fixture Client\.\s*3 more:/ });
      expect(needs.querySelectorAll('.today-group')).toHaveLength(1);
      const group = more.closest('.today-group') as HTMLElement;
      // Titled with the person; the task it is about stays readable.
      expect(group.querySelector('.title')).toHaveTextContent('Fixture Client');
      expect(within(group).getByText('Ask for healed photos')).toBeInTheDocument();
      fireEvent.click(more);
      expect([...group.querySelectorAll('.today-attention-main')].map((link) => link.getAttribute('href')))
        .toEqual(['#/clients/task', '#/clients/mail', '#/clients/again', '#/clients/bare']);
      expect(within(group).getByText('someone@example.test')).toBeInTheDocument();
      expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
    } finally { errors.mockRestore(); clearTodayCache(); vi.useRealTimers(); }
  });

  it('never titles a block with the text of a task', () => {
    const task = { kind: 'overdue_follow_up' as const, subject: 'Ask for healed photos' };
    const reply = { kind: 'reply' as const, subject: '@ann' };
    expect(clientGroupTitle([task, reply], 'Ann')).toBe('Ann');
    expect(clientGroupTitle([task, reply], null)).toBe('@ann');
    expect(clientGroupTitle([task, task], null)).toBeNull();
  });

  it('counts down only to a booking that is close', () => {
    const now = Date.parse('2026-09-01T08:00:00Z');
    expect(timeUntil('2026-09-01T09:40:00Z', now, 'en')).toBe('in 1 h 40 min');
    expect(timeUntil('2026-09-01T08:20:00Z', now, 'ru')).toBe('через 20 мин');
    expect(timeUntil('2026-09-03T08:00:00Z', now, 'en')).toBeNull();
    expect(timeUntil('2026-09-01T07:00:00Z', now, 'en')).toBeNull();
  });

  it('puts overlapping bookings on separate lanes and keeps a short one wide enough to press', () => {
    const at = (time: string) => Date.parse(`2026-09-01T${time}:00Z`);
    const line = buildDayLine([
      { id: 'long', start: at('10:00'), end: at('16:00') },
      { id: 'over', start: at('11:00'), end: at('14:00') },
      { id: 'short', start: at('16:45'), end: at('17:00') },
    ])!;
    expect(line.lanes).toBe(2);
    expect(line.blocks.find((block) => block.id === 'over')?.lane).toBe(1);
    const short = line.blocks.find((block) => block.id === 'short')!;
    expect(short.width).toBeCloseTo(1 / 6);
    expect(short.left + short.width).toBeLessThanOrEqual(1);
    expect(buildDayLine([])).toBeNull();
  });

  it('treats a short sideways drag as no swipe and a quick flick as one', () => {
    expect(swipeResult(-40, 600, 360)).toBeNull();
    expect(swipeResult(-50, 60, 360)).toBe('next');
    expect(swipeResult(130, 900, 360)).toBe('previous');
  });

  it('keeps the rarer booking steps one tap away, closes on Escape and asks before cancelling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') });
    try {
      const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
      renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', rpcCalls });
      const more = await screen.findByRole('button', { name: /^More actions: / });
      fireEvent.click(more);
      const sheet = screen.getByRole('dialog', { name: /^More actions: / });
      const cancel = within(sheet).getByRole('button', { name: /^Cancel: / });
      expect(cancel).toHaveFocus();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(more).toHaveFocus();
      expect(rpcCalls.some((call) => call.name === 'set_appointment_status')).toBe(false);

      fireEvent.click(more);
      fireEvent.click(screen.getByRole('button', { name: /^Cancel: / }));
      const question = screen.getByRole('alertdialog', { name: 'Cancel this booking?' });
      const keep = within(question).getByRole('button', { name: 'Keep booking' });
      await waitFor(() => expect(keep).toHaveFocus());
      fireEvent.click(keep);
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(document.body.style.overflow).toBe('');
      expect(rpcCalls.some((call) => call.name === 'set_appointment_status')).toBe(false);

      fireEvent.click(more);
      fireEvent.click(screen.getByRole('button', { name: /^Cancel: / }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel booking' }));
      await waitFor(() => expect(rpcCalls).toContainEqual({
        name: 'set_appointment_status', args: { p_appointment_id: SESSION_ID, p_status: 'cancelled' },
      }));
    } finally { vi.useRealTimers(); }
  });

  it('asks before marking a no-show and sends it only on the second answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') });
    try {
      const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
      const booked = { ...SESSION, id: 'booked', status: 'confirmed', start_at: '2026-09-01T18:00:00Z', end_at: '2026-09-01T19:00:00Z' };
      renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', rpcCalls, extraSessions: [booked] });
      await waitFor(() => expect(screen.getAllByRole('button', { name: /^More actions: / })).toHaveLength(2));
      const more = screen.getAllByRole('button', { name: /^More actions: / })[1]!;
      const ask = () => {
        fireEvent.click(more);
        fireEvent.click(screen.getByRole('button', { name: /^Mark no-show: / }));
        return screen.getByRole('alertdialog', { name: 'Mark as no-show?' });
      };

      fireEvent.click(within(ask()).getByRole('button', { name: 'Keep booking' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(rpcCalls.some((call) => call.name === 'set_appointment_status')).toBe(false);

      fireEvent.click(within(ask()).getByRole('button', { name: 'Mark no-show' }));
      await waitFor(() => expect(rpcCalls).toContainEqual({
        name: 'set_appointment_status', args: { p_appointment_id: 'booked', p_status: 'no_show' },
      }));
    } finally { vi.useRealTimers(); }
  });

  it('asks on the project page too, and keeps one step per session in view', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') });
    try {
      const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
      const booked = { ...SESSION, id: 'booked', status: 'confirmed', start_at: '2026-09-01T18:00:00Z', end_at: '2026-09-01T19:00:00Z' };
      renderWithSession(<App />, { role: 'owner', path: `/projects/${PROJECT_ID}`, rpcCalls, extraSessions: [booked] });
      const openMore = async (item: RegExp) => {
        const triggers = await screen.findAllByRole('button', { name: /^More actions: / });
        for (const trigger of triggers) {
          fireEvent.click(trigger);
          const found = screen.queryByRole('button', { name: item });
          if (found && screen.queryByRole('button', { name: 'Mark no-show' })) return found;
          fireEvent.keyDown(document, { key: 'Escape' });
        }
        throw new Error('no confirmed booking');
      };
      expect(screen.queryByRole('button', { name: 'Mark no-show' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();

      for (const [item, title] of [['Mark no-show', 'Mark as no-show?'], ['Cancel', 'Cancel this booking?']] as const) {
        const name = new RegExp(`^${item}$`);
        fireEvent.click(await openMore(name));
        fireEvent.click(within(screen.getByRole('alertdialog', { name: title })).getByRole('button', { name: 'Keep booking' }));
        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        expect(rpcCalls.some((call) => call.name === 'set_appointment_status')).toBe(false);
      }
      fireEvent.click(await openMore(/^Cancel$/));
      fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Cancel this booking?' })).getByRole('button', { name: 'Cancel booking' }));
      await waitFor(() => expect(rpcCalls).toContainEqual({
        name: 'set_appointment_status', args: { p_appointment_id: 'booked', p_status: 'cancelled' },
      }));
    } finally { vi.useRealTimers(); }
  });
});
