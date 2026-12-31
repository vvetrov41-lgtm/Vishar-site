// Today, as an operator meets it after opening the CRM.
//
// The audit's charge against the old Dashboard was that it answered three of
// the eight morning questions and its visual anchor was three enquiry counters.
// These tests assert that the screen now leads with work, that every row names
// a person and opens where the work is done, and that no counter survived.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { PROFILES,
  CLIENT_ID,
  VLADIMIR_ARTIST_ID,
  CONVERSATION_ID,
  PROJECT_ID,
  SESSION_ID,
  SESSION,
  SECOND_CLIENT_ID,
  renderWithSession,
} from './fixtures';

// The morning of the fixture booking, so "today" is the same day on every run.
const NOW = new Date('2026-09-01T08:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('today workspace', () => {
  const ownerName = PROFILES.owner.display_name;
  afterEach(() => { PROFILES.owner.display_name = ownerName; });

  it('leads with work rather than counters', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/' });

    await screen.findByRole('heading', { level: 2, name: 'Needs you now' });

    // The three enquiry counters were the screen's visual anchor and are gone.
    expect(screen.queryByRole('heading', { level: 2, name: 'Enquiries' })).not.toBeInTheDocument();
    expect(screen.queryByText('Unassigned')).not.toBeInTheDocument();
    expect(screen.queryByText('Waiting')).not.toBeInTheDocument();
  });

  it('surfaces an unanswered conversation and opens it', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/' });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());

    const reply = within(needsYou).getByText('Waiting for your reply').closest('a') as HTMLElement;
    expect(reply).toHaveAttribute('href', `#/clients/${SECOND_CLIENT_ID}`);
    expect(within(reply).getByText('Waiting for your reply')).toHaveClass('warn');
  });

  it('refreshes only attention after a dismissal, not the calendar or Gmail', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, { role: 'owner', path: '/', rpcCalls, queryCalls });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());
    const scheduleReads = queryCalls.filter((call) => call.table === 'sessions').length;
    const pulseReads = rpcCalls.filter((call) => call.name === 'get_today_pulse').length;
    const replyRow = within(needsYou).getByText('Waiting for your reply').closest('.row') as HTMLElement;
    fireEvent.click(within(replyRow).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(rpcCalls.filter((call) => call.name === 'acknowledge_attention_item')).toHaveLength(1));
    await waitFor(() => expect(rpcCalls.filter((call) => call.name === 'get_today_pulse')).toHaveLength(pulseReads + 1));
    // Acknowledging attention cannot change appointments; avoid an unnecessary
    // 90-day schedule read on every tap.
    expect(queryCalls.filter((call) => call.table === 'sessions')).toHaveLength(scheduleReads);
    expect(rpcCalls.some((call) => call.name === 'transition_enquiry_status')).toBe(false);
    expect(rpcCalls.some((call) => call.name === 'update_project_deposit')).toBe(false);
  });

  it('does not put an unknown sender on the triage list', async () => {
    // The unmatched fixture conversation is inbound, unread and the newest
    // thing in the studio, so before the conversation boundary it was the top
    // row of Today - a job nobody actually owed.
    renderWithSession(<App />, { role: 'owner', path: '/' });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());

    expect(within(needsYou).queryByRole('link', { name: /Unknown sender/ })).not.toBeInTheDocument();
    expect(within(needsYou).getAllByText('Waiting for your reply')).toHaveLength(1);
    expect(
      within(needsYou).queryByRole('link', { name: new RegExp(CONVERSATION_ID) }),
    ).not.toBeInTheDocument();
    expect(needsYou.querySelector(`a[href="#/inbox/${CONVERSATION_ID}"]`)).toBeNull();
  });

  it('surfaces an unconfirmed booking, an outstanding deposit and an overdue follow-up', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/' });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());
    for (const more of within(needsYou).queryAllByRole('button', { name: /more:/ })) fireEvent.click(more);

    expect(within(needsYou).getByText('Booking not confirmed yet').closest('a'))
      .toHaveAttribute('href', `#/appointments/${SESSION_ID}`);
    expect(within(needsYou).getByText('Deposit outstanding on a booked session').closest('a'))
      .toHaveAttribute('href', `#/projects/${PROJECT_ID}`);
    expect(within(needsYou).getByText('Follow-up overdue').closest('a'))
      .toHaveAttribute('href', expect.stringContaining('#/enquiries/'));
  });

  it('puts a revoked integration grant in Needs you even when its last sync was recent', async () => {
    // Artist integrations are shown only to the owner whose profile names that artist.
    PROFILES.owner.display_name = 'Vladimir Vishar';
    renderWithSession(<App />, {
      role: 'owner',
      path: '/',
      integrationStatuses: [{
        integration_id: 'r1111111-1111-4111-8111-111111111111',
        owner_kind: 'artist',
        owner_id: VLADIMIR_ARTIST_ID,
        owner_label: 'Vladimir Vishar',
        integration_type: 'email',
        provider: 'google',
        display_label: 'studio@example.test',
        is_enabled: false,
        connected_at: '2026-08-01T09:00:00Z',
        last_success_at: '2026-08-31T23:00:00Z',
        last_error_at: '2026-08-31T23:30:00Z',
        last_error_category: 'permission_revoked',
        assigned_artist_ids: [],
        is_selected_route: true,
      }],
    });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());

    const row = within(needsYou).getByText('Integration needs attention').closest('a');
    expect(row).toHaveAttribute('href', '#/integrations');
  });

  it('keeps a deliberately disabled integration out of Needs you', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: '/',
      integrationStatuses: [{
        integration_id: 'd1111111-1111-4111-8111-111111111111',
        owner_kind: 'artist',
        owner_id: VLADIMIR_ARTIST_ID,
        owner_label: 'Vladimir Vishar',
        integration_type: 'telegram',
        provider: 'telegram',
        display_label: 'off-on-purpose',
        is_enabled: false,
        connected_at: null,
        last_success_at: null,
        last_error_at: null,
        last_error_category: 'none',
        assigned_artist_ids: [],
        is_selected_route: false,
      }],
    });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());
    expect(within(needsYou).queryByText('Integration needs attention')).not.toBeInTheDocument();
  });

  it('keeps a revoked grant visible while the server pulse is on, separate from failed jobs', async () => {
    // Artist integrations are shown only to the owner whose profile names that artist.
    PROFILES.owner.display_name = 'Vladimir Vishar';
    const pulse = {
      generated_at: '2026-09-01T08:00:00Z',
      enabled: true,
      items: [{
        key: 'integration-failures', kind: 'integration_failure', section: 'waiting_for_you',
        reason: 'integration_failure', artist_id: VLADIMIR_ARTIST_ID, client_id: null,
        subject: null, href: '/integrations', at: null, detail: '3', sla_state: null,
        ai_suggestion: null, acknowledgement: null, urgent: false,
      }],
      artists: [],
    };
    renderWithSession(<App />, {
      role: 'owner',
      path: '/',
      todayPulse: pulse,
      integrationStatuses: [{
        integration_id: 'p1111111-1111-4111-8111-111111111111',
        owner_kind: 'artist',
        owner_id: VLADIMIR_ARTIST_ID,
        owner_label: 'Vladimir Vishar',
        integration_type: 'email',
        provider: 'google',
        display_label: 'studio@example.test',
        is_enabled: false,
        connected_at: '2026-08-01T09:00:00Z',
        last_success_at: '2026-08-31T23:00:00Z',
        last_error_at: '2026-08-31T23:30:00Z',
        last_error_category: 'permission_revoked',
        assigned_artist_ids: [],
        is_selected_route: true,
      }],
    });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());

    const revoked = within(needsYou).getByText('Integration needs attention').closest('a');
    expect(revoked).toHaveAttribute('href', '#/integrations');
    // The server's failed-job row is still there and keeps its own label.
    expect(within(needsYou).getByText('Integration jobs failed')).toBeInTheDocument();
  });

  it('does not ask for integration status when the role cannot see integration jobs', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, { role: 'read_only', path: '/', rpcCalls });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());
    expect(rpcCalls.map((call) => call.name)).not.toContain('list_integration_status');
  });

  const revokedMail = (ownerId: string, label: string) => ({
    integration_id: `p-${ownerId}`, owner_kind: 'artist' as const, owner_id: ownerId, owner_label: null,
    integration_type: 'email' as const, provider: 'google', display_label: label, is_enabled: false,
    connected_at: '2026-08-01T09:00:00Z', last_success_at: null, last_error_at: '2026-08-31T23:30:00Z',
    last_error_category: 'permission_revoked' as const, assigned_artist_ids: [], is_selected_route: true,
  });

  it('shows a revoked mailbox only where the Integrations page would', async () => {
    // Artist integrations are shown only to the owner whose profile names that artist.
    PROFILES.owner.display_name = 'Vladimir Vishar';
    const statuses = [
      revokedMail(VLADIMIR_ARTIST_ID, 'mine@example.test'),
      revokedMail('a2222222-2222-4222-8222-222222222222', 'colleague@example.test'),
    ];
    renderWithSession(<App />, { role: 'owner', path: '/', integrationStatuses: statuses });
    expect(await screen.findByText('mine@example.test')).toBeInTheDocument();
    expect(screen.queryByText('colleague@example.test')).not.toBeInTheDocument();
  });

  it.each(['gmail_client_metadata_snapshots', 'email_messages'])('warns when %s cannot be read', async (table) => {
    renderWithSession(<App />, { role: 'owner', path: '/', failTable: table });
    expect(await screen.findByText(/Email could not be read/)).toBeInTheDocument();
  });

  it('says the status is unknown instead of looking healthy when the read fails', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/', failRpc: 'list_integration_status' });
    expect(await screen.findByText(/Integration status could not be read/)).toBeInTheDocument();
  });

  const quietPulse = (gmail: 'fresh' | 'stale' | 'unavailable' = 'fresh') => ({
    enabled: true, generated_at: '2026-09-01T08:00:00Z', items: [],
    artists: [{ artist_id: VLADIMIR_ARTIST_ID, changes: { new_enquiries: 0, inbound_messages: 0, sessions_booked: 0, payments_received: 0 },
      median_first_reply_hours: null, sources: { gmail_snapshot: gmail, gmail_refreshed_at: null } }],
  });
  const allClear = 'Nothing needs you right now';

  it('says all clear once every source is read', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: quietPulse(), integrationStatuses: [] });
    expect(await screen.findByText(allClear)).toBeInTheDocument();
  });

  it.each([
    ['integration status', { failRpc: 'list_integration_status' }],
    ['a current Gmail snapshot', { todayPulse: quietPulse('stale') }],
  ])('does not say all clear without %s', async (_name, options) => {
    renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: quietPulse(), integrationStatuses: [], ...options });
    expect(await screen.findByText(/Nothing found in what could be read/)).toBeInTheDocument();
    expect(screen.queryByText(allClear)).not.toBeInTheDocument();
  });

  it('is not held back by a studio that never connected Gmail', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: quietPulse('unavailable'), integrationStatuses: [] });
    expect(await screen.findByText(allClear)).toBeInTheDocument();
  });

  const mailbox = (enabled: boolean, category: 'none' | 'permission_revoked' = 'none') => [{
    integration_id: 'e1111111-1111-4111-8111-111111111111', owner_kind: 'artist' as const,
    owner_id: VLADIMIR_ARTIST_ID, owner_label: 'Vladimir Vishar', integration_type: 'email' as const,
    provider: 'google', display_label: 'studio@example.test', is_enabled: enabled,
    connected_at: '2026-08-01T09:00:00Z', last_success_at: '2026-08-20T09:00:00Z', last_error_at: null,
    last_error_category: category, assigned_artist_ids: [], is_selected_route: true,
  }];

  it.each(['stale', 'unavailable'] as const)('is not held back by a %s snapshot of a mailbox switched off', async (gmail) => {
    PROFILES.owner.display_name = 'Vladimir Vishar';
    renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: quietPulse(gmail), integrationStatuses: mailbox(false) });
    expect(await screen.findByText(allClear)).toBeInTheDocument();
    expect(screen.queryByText(/Gmail/)).not.toBeInTheDocument();
  });

  it.each([
    ['an enabled mailbox', mailbox(true)],
    ['a mailbox waiting to be reconnected', mailbox(false, 'permission_revoked')],
  ])('keeps a stale snapshot of %s as a gap', async (_name, integrationStatuses) => {
    PROFILES.owner.display_name = 'Vladimir Vishar';
    renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: quietPulse('stale'), integrationStatuses });
    expect(await screen.findByText(/Gmail has not refreshed for over a day/)).toBeInTheDocument();
    expect(screen.queryByText(allClear)).not.toBeInTheDocument();
  });

  it('does not say all clear when the server pulse cannot be read', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/', integrationStatuses: [], failRpc: 'get_today_pulse' });
    await screen.findByRole('heading', { level: 2, name: 'Needs you now' });
    await waitFor(() => expect(screen.queryByText('Loading today…')).not.toBeInTheDocument());
    expect(screen.queryByText(allClear)).not.toBeInTheDocument();
  });

  it('does not say all clear while integration status is still loading', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: quietPulse(), integrationStatuses: [],
      rpcBarrier: { list_integration_status: barrier } });
    await waitFor(() => expect(document.querySelector('.today-context')?.textContent).toContain('1 session'));
    await screen.findByText(/since yesterday/i);
    expect(screen.queryByText(allClear)).not.toBeInTheDocument();
    release();
    expect(await screen.findByText(allClear)).toBeInTheDocument();
  });

  it("names the client on today's schedule and links to the appointment", async () => {
    renderWithSession(<App />, { role: 'owner', path: '/' });

    const today = (await screen.findByRole('heading', { level: 2, name: 'Today' }))
      .closest('section') as HTMLElement;
    await within(today).findByText('Fixture Client');

    const row = within(today).getByText('Fixture Client').closest('a') as HTMLElement;
    expect(row).toHaveAttribute('href', `#/appointments/${SESSION.id}`);
    expect(row.querySelector('.title')?.textContent).toBe('Fixture Client');
    expect(CLIENT_ID).toBeTruthy();
  });

  it('says plainly when nothing needs the operator', async () => {
    // read_only holds no finance or integration-job capability and the fixture
    // conversation is unread, so this asserts the triage list still fills for a
    // reduced role rather than silently emptying.
    renderWithSession(<App />, { role: 'read_only', path: '/' });

    const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());

    expect(within(needsYou).getByText('Waiting for your reply')).toBeInTheDocument();
    expect(within(needsYou).queryByText('Integration jobs failed')).not.toBeInTheDocument();
  });

  it('asks for finance rows only where the role could hold finance', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, { role: 'booking_manager', path: '/', rpcCalls });

    await screen.findByRole('heading', { level: 2, name: 'Needs you now' });

    // booking_manager holds no can_manage_finance membership in the fixtures,
    // so the reconciliation RPC is never attempted.
    expect(rpcCalls.some((call) => call.name === 'list_monzo_reconciliation_candidates')).toBe(false);
  });

  it('resolves the artist list itself so the finance read survives a cold start', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, { role: 'owner', path: '/', rpcCalls });

    await screen.findByRole('heading', { level: 2, name: 'Needs you now' });

    // No artist is selected on a cold start. The screen must still ask about
    // money rather than repeating the Payments deadlock in a new place.
    // The browser list, and its finance read, starts once the server has said
    // it has no list of its own.
    await waitFor(() => expect(
      rpcCalls.filter((call) => call.name === 'list_monzo_reconciliation_candidates').length,
    ).toBeGreaterThan(0));
  });

  describe('server pulse', () => {
    const pulse = (enabled: boolean, gmailSnapshot: 'fresh' | 'stale' | 'unavailable' = 'stale') => ({
      generated_at: '2026-09-01T08:00:00Z',
      enabled,
      items: [
        {
          key: 'new-enquiry', kind: 'new_enquiry', section: 'waiting_for_you',
          reason: 'new_enquiry', artist_id: 'a1', client_id: CLIENT_ID,
          subject: 'New Enquiry Client', href: '/enquiries/new-enquiry', at: '2026-09-01T07:30:00Z',
          detail: 'Large-scale project / sleeve', sla_state: null,
          ai_suggestion: null, acknowledgement: null, urgent: false,
        },
        {
          key: 'conflict-c1-deposit_paid_without_booking', kind: 'conflict', section: 'conflicts',
          reason: 'deposit_paid_without_booking', artist_id: 'a1', client_id: CLIENT_ID,
          subject: 'Server Pulse Client', href: `/clients/${CLIENT_ID}`, at: null,
          detail: 'deposit_paid_without_booking', sla_state: 'ok',
          ai_suggestion: { id: 'n1', action_type: 'offer_dates', reason: 'Deposit is in.' },
          acknowledgement: null, urgent: false,
        },
        {
          key: 'unmatched-inbound', kind: 'unmatched_inbound', section: 'inbox',
          reason: 'unknown_sender_unanswered', artist_id: 'a1', client_id: null, subject: null,
          href: '/inbox?view=unmatched', at: '2026-09-01T07:00:00Z', detail: '2', sla_state: null,
          ai_suggestion: null, acknowledgement: null, urgent: false,
        },
        {
          key: 'x', kind: 'invented_kind', section: 'waiting_for_you', reason: 'x', artist_id: 'a1',
          client_id: null, subject: 'Should not render', href: null, at: null, detail: null,
          sla_state: null, ai_suggestion: null, acknowledgement: null, urgent: false,
        },
      ],
      artists: [{
        artist_id: 'a1', artist_name: 'Vladimir',
        changes: { new_enquiries: 3, inbound_messages: 7, sessions_booked: 1, payments_received: 2 },
        median_first_reply_hours: 4.5, enquiries_without_reply_30d: 1,
        sources: { gmail_snapshot: gmailSnapshot, gmail_refreshed_at: gmailSnapshot === 'unavailable' ? null : '2026-08-30T08:00:00Z' },
      }],
    });

    // The enquiry and the server row are one client under two labels, so the
    // second is one tap away inside that client's block.
    const openPulseClient = async (needsYou: HTMLElement) => {
      fireEvent.click(await within(needsYou).findByRole('button', { name: /1 more: other/ }));
      return within(needsYou).getByText('Server Pulse Client');
    };

    it('keeps the browser list while the pulse is switched off', async () => {
      renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: pulse(false) });
      const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
        .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());
      expect(within(needsYou).getByText('Waiting for your reply')).toBeInTheDocument();
      expect(within(needsYou).queryByText('Server Pulse Client')).not.toBeInTheDocument();
    });

    it('renders the server items, labels AI as a suggestion and reports a stale source', async () => {
      renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: pulse(true) });
      const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
        .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());
      await openPulseClient(needsYou);
      expect(within(needsYou).getByText('New enquiry')).toHaveClass('today-new-enquiry');
      expect(within(needsYou).getByText('Deposit paid, no session booked')).toBeInTheDocument();
      expect(within(needsYou).getByText('AI suggestion: offer dates')).toBeInTheDocument();
      expect(within(needsYou).getByText('Messages from unknown senders')).toBeInTheDocument();
      expect(within(needsYou).queryByText('Should not render')).not.toBeInTheDocument();
      expect(within(needsYou).getByText(/Since yesterday: 3 new enquiries · 7 messages in · 1 bookings · 2 payments/)).toBeInTheDocument();
      expect(within(needsYou).getByText(/median first reply 4.5 h/)).toBeInTheDocument();
      expect(within(needsYou).getByText(/Gmail has not refreshed for over a day/)).toBeInTheDocument();
      // The browser list is replaced, not merged.
      expect(within(needsYou).queryByText('Waiting for your reply')).not.toBeInTheDocument();
    });

    it('reports one unavailable Gmail snapshot without hiding CRM work or claiming disconnection', async () => {
      const unavailable = pulse(true, 'unavailable');
      const stale = pulse(true, 'stale');
      unavailable.artists.push({ ...stale.artists[0], artist_id: 'a2', artist_name: 'Second Artist' });
      renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: unavailable });
      const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
        .closest('section') as HTMLElement;
      await openPulseClient(needsYou);
      expect(within(needsYou).getAllByText('Today has no Gmail snapshot, so email replies may be missing here.'))
        .toHaveLength(1);
      expect(within(needsYou).queryByText(/Gmail has not refreshed for over a day/)).not.toBeInTheDocument();
    });

    it('does not warn when the server reports a fresh Gmail snapshot', async () => {
      renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: pulse(true, 'fresh') });
      const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
        .closest('section') as HTMLElement;
      await openPulseClient(needsYou);
      expect(within(needsYou).queryByText(/Today has no Gmail snapshot|Gmail has not refreshed/)).not.toBeInTheDocument();
    });

    describe('clients waiting on a reply', () => {
      const silent = {
        key: 'silent-c9', kind: 'client_follow_up_due', section: 'waiting_on_clients',
        reason: 'client_follow_up_due', artist_id: 'a1', client_id: 'c9', subject: 'Quiet Client',
        href: '/inbox/v9', at: '2026-08-20T08:00:00Z', detail: 'awaiting_artist_review', sla_state: 'due',
        ai_suggestion: null, urgent: false,
        acknowledgement: { kind: 'client_silence', entity_id: 'c9', observed_at: '2026-08-20T08:00:00Z' },
        context: {
          conversation_id: 'v9', channel: 'instagram', message_type: 'text',
          preview: 'I can offer Saturday or Sunday', client_reacted: true,
        },
      };
      const withSilent = () => {
        const base = pulse(true);
        return { ...base, items: [...base.items, silent] };
      };
      const waitingSection = async () => {
        const heading = await screen.findByRole('heading', { level: 2, name: 'Waiting on clients · 1' });
        return heading.closest('section') as HTMLElement;
      };

      it('keeps them out of "Needs you now" in their own folded block', async () => {
        renderWithSession(<App />, { role: 'owner', path: '/', todayPulse: withSilent() });
        const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
          .closest('section') as HTMLElement;
        await openPulseClient(needsYou);
        expect(within(needsYou).queryByText('Quiet Client')).not.toBeInTheDocument();

        const section = await waitingSection();
        expect(within(section).getByText('up to 12 d')).toBeInTheDocument();
        expect(within(section).queryByText('Quiet Client')).not.toBeInTheDocument();
        fireEvent.click(within(section).getByRole('button', { expanded: false }));
        const row = within(section).getByText('Quiet Client').closest('.row') as HTMLElement;
        expect(within(row).getByText('12 d without a reply')).toBeInTheDocument();
        expect(within(row).getByText(/Instagram/)).toBeInTheDocument();
        expect(within(row).getByText(/client reacted/)).toBeInTheDocument();
        expect(within(row).getByText('You: I can offer Saturday or Sunday')).toBeInTheDocument();
        expect(within(row).getByText('Quiet Client').closest('a')).toHaveAttribute('href', '#/inbox/v9');
      });

      it('opens the block when Statistics links to it', async () => {
        renderWithSession(<App />, { role: 'owner', path: '/?waiting=1', todayPulse: withSilent() });
        const section = await waitingSection();
        expect(within(section).getByText('Quiet Client')).toBeInTheDocument();
      });

      it('hides a client for the cycle and can undo it', async () => {
        const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
        renderWithSession(<App />, { role: 'owner', path: '/?waiting=1', todayPulse: withSilent(), rpcCalls });
        const section = await waitingSection();
        fireEvent.click(within(section).getByRole('button', { name: "Don't remind" }));
        await waitFor(() => expect(rpcCalls.some((call) => call.name === 'acknowledge_attention_item')).toBe(true));
        expect(rpcCalls.find((call) => call.name === 'acknowledge_attention_item')?.args).toEqual({
          p_artist_id: 'a1', p_item_kind: 'client_silence', p_entity_id: 'c9', p_observed_at: '2026-08-20T08:00:00Z',
        });
        fireEvent.click(await within(section).findByRole('button', { name: 'Undo' }));
        await waitFor(() => expect(rpcCalls.some((call) => call.name === 'clear_attention_acknowledgement')).toBe(true));
        expect(rpcCalls.find((call) => call.name === 'clear_attention_acknowledgement')?.args).toEqual({
          p_artist_id: 'a1', p_item_kind: 'client_silence', p_entity_id: 'c9',
        });
        // Nothing about the enquiry, booking or conversation changes.
        expect(rpcCalls.some((call) => call.name === 'transition_enquiry_status')).toBe(false);
        expect(rpcCalls.some((call) => call.name === 'queue_communication_message')).toBe(false);
      });

      it('postpones a client by three days, a week or a month', async () => {
        const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
        renderWithSession(<App />, { role: 'owner', path: '/?waiting=1', todayPulse: withSilent(), rpcCalls });
        const section = await waitingSection();
        fireEvent.click(within(section).getByRole('button', { name: 'Later' }));
        const choices = within(section).getByRole('group', { name: 'Later' });
        expect(within(choices).getByRole('button', { name: 'In a week' })).toBeInTheDocument();
        expect(within(choices).getByRole('button', { name: 'In a month' })).toBeInTheDocument();
        fireEvent.click(within(choices).getByRole('button', { name: 'In 3 days' }));
        await waitFor(() => expect(rpcCalls.some((call) => call.name === 'snooze_attention_item')).toBe(true));
        const args = rpcCalls.find((call) => call.name === 'snooze_attention_item')?.args as Record<string, string>;
        expect(args.p_item_kind).toBe('client_silence');
        expect(args.p_observed_at).toBe('2026-08-20T08:00:00Z');
        const days = (new Date(args.p_resurface_at).getTime() - Date.now()) / 86_400_000;
        expect(days).toBeGreaterThan(2.9);
        expect(days).toBeLessThan(3.1);
        expect(await within(section).findByText(/Quiet Client is hidden until/)).toBeInTheDocument();
      });

      it('offers no decisions to a read-only viewer', async () => {
        renderWithSession(<App />, { role: 'read_only', path: '/?waiting=1', todayPulse: withSilent() });
        const section = await waitingSection();
        expect(within(section).getByText('Quiet Client')).toBeInTheDocument();
        expect(within(section).queryByRole('button', { name: 'Later' })).not.toBeInTheDocument();
        expect(within(section).queryByRole('button', { name: "Don't remind" })).not.toBeInTheDocument();
      });

      it('says when it cannot tell who is waiting, instead of an empty block', async () => {
        renderWithSession(<App />, { role: 'owner', path: '/?waiting=1', todayPulse: pulse(false) });
        expect(await screen.findByText(/Who is waiting cannot be worked out right now/)).toBeInTheDocument();
      });
    });

    it('renders an enabled server pulse even when a supplemental read fails', async () => {
      renderWithSession(<App />, {
        role: 'owner',
        path: '/',
        todayPulse: pulse(true),
        failTable: 'activity_log',
      });

      const needsYou = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
        .closest('section') as HTMLElement;
    await waitFor(() => expect(within(needsYou).queryByText('Loading today…')).not.toBeInTheDocument());
      expect(await openPulseClient(needsYou)).toBeInTheDocument();
      expect(within(needsYou).getByText('Deposit paid, no session booked')).toBeInTheDocument();
    });
  });
});
