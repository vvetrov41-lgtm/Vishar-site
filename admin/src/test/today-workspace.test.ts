// The triage list's reasoning, tested without a database.
//
// What appears on the first screen of the day, and in what order, is a product
// rule. It is exercised here directly against records so the ordering cannot
// drift silently behind a rendering change.

import { describe, expect, it, vi } from 'vitest';
import { summariseToday, type TodayInput } from '../lib/today-workspace';
import type { Appointment } from '../lib/appointment-api';
import type { ConversationSummary } from '../lib/communications-api';
import type { MonzoReconciliationCandidate } from '../lib/payment-api';
import type { Enquiry, FollowUp, Project } from '../lib/types';
import type { IntegrationStatus } from '../lib/integration-health';

const ARTIST_ID = 'a1111111-1111-4111-8111-111111111111';
const CLIENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
// Midday, so "today" has room either side of it in the local timezone the
// operator's browser reports.
const NOW = new Date('2026-08-30T12:00:00Z');

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'appointment-1',
    artist_id: ARTIST_ID,
    client_id: CLIENT_ID,
    enquiry_id: null,
    project_id: 'project-1',
    appointment_type: 'tattoo_session',
    status: 'confirmed',
    start_at: '2026-09-03T10:00:00Z',
    end_at: '2026-09-03T16:00:00Z',
    duration_hours: 6,
    currency: 'GBP',
    payment_status: 'unpaid',
    calendar_provider: 'none',
    calendar_event_id: null,
    calendar_version: 0,
    calendar_sync_status: 'not_connected',
    calendar_last_synced_version: null,
    calendar_last_synced_at: null,
    calendar_last_error_code: null,
    client_response: null,
    client_response_at: null,
    client_response_calendar_version: null,
    notes: null,
    cancelled_at: null,
    ...overrides,
  };
}

function conversation(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: 'conversation-1',
    artist_id: ARTIST_ID,
    channel: 'whatsapp',
    link_state: 'linked',
    state: 'open',
    client_id: CLIENT_ID,
    client_name: 'Fixture Client',
    enquiry_id: null,
    external_username: null,
    external_display_label: null,
    last_message_at: '2026-08-30T09:00:00Z',
    last_inbound_at: '2026-08-30T09:00:00Z',
    operator_read_at: null,
    has_unread: true,
    latest_preview: 'Can we move Thursday?',
    latest_direction: 'inbound',
    latest_message_type: 'text',
    ...overrides,
  };
}

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-1',
    artist_id: ARTIST_ID,
    client_id: CLIENT_ID,
    enquiry_id: null,
    status: 'active',
    title: 'Raven sleeve',
    description: null,
    estimated_sessions: 3,
    estimated_hours: 18,
    deposit_status: 'requested',
    currency: 'GBP',
    created_at: '2026-07-02T09:00:00Z',
    updated_at: '2026-07-02T09:00:00Z',
    archived_at: null,
    ...overrides,
  };
}

function followUp(overrides: Partial<FollowUp> = {}): FollowUp {
  return {
    id: 'follow-up-1',
    artist_id: ARTIST_ID,
    status: 'open',
    due_at: '2026-08-25T09:00:00Z',
    subject: 'Chase references',
    details: null,
    client_id: CLIENT_ID,
    enquiry_id: 'enquiry-1',
    project_id: null,
    assigned_to: null,
    ...overrides,
  };
}

function enquiry(overrides: Partial<Enquiry> = {}): Enquiry {
  return {
    id: 'enquiry-1',
    artist_id: ARTIST_ID,
    client_id: CLIENT_ID,
    reference_number: 'ENQ-2026-0001',
    status: 'new',
    intake_state: 'complete',
    intake_error_code: null,
    client_identifier_conflict: false,
    assigned_to: null,
    project_type: 'Colour realism',
    placement: null,
    approximate_size: null,
    cover_up: null,
    preferred_timing: null,
    idea: null,
    source: null,
    utm_source: null,
    created_at: '2026-08-29T09:00:00Z',
    last_action_at: '2026-08-29T09:00:00Z',
    archived_at: null,
    ...overrides,
  } as Enquiry;
}

function candidate(overrides: Partial<MonzoReconciliationCandidate> = {}): MonzoReconciliationCandidate {
  return {
    id: 'candidate-1',
    amount: 150,
    currency: 'GBP',
    occurred_at: '2026-08-29T18:00:00Z',
    status: 'candidate',
    confirmed: false,
    suggested_payment_request: {
      payment_request_id: 'request-1',
      client_name: 'Fixture Client',
      purpose: 'deposit',
      request_status: 'sent',
      amount: 150,
      outstanding_amount: 150,
      currency: 'GBP',
      session_start_at: null,
      session_end_at: null,
    },
    matched_payment_request: null,
    match_options: [],
    ...overrides,
  };
}

function input(overrides: Partial<TodayInput> = {}): TodayInput {
  return {
    now: NOW,
    appointments: [],
    enquiries: [],
    projects: [],
    followUps: [],
    conversations: [],
    emailThreads: [],
    gmailAwaitingReply: [],
    acknowledgements: [],
    reconciliationCandidates: [],
    failedJobCount: 0,
    clientName: () => 'Fixture Client',
    ...overrides,
  };
}

describe("today's schedule", () => {
  it('separates today from the next seven days and ignores anything further out', () => {
    const snapshot = summariseToday(input({
      appointments: [
        appointment({ id: 'today', start_at: '2026-08-30T15:00:00Z', end_at: '2026-08-30T18:00:00Z' }),
        appointment({ id: 'tomorrow', start_at: '2026-08-31T10:00:00Z' }),
        appointment({ id: 'far', start_at: '2026-10-01T10:00:00Z' }),
      ],
    }));

    expect(snapshot.today.map((entry) => entry.id)).toEqual(['today']);
    expect(snapshot.ahead.map((entry) => entry.id)).toEqual(['tomorrow']);
  });

  it('keeps cancelled and completed bookings off the schedule', () => {
    const snapshot = summariseToday(input({
      appointments: [
        appointment({ id: 'cancelled', start_at: '2026-08-30T15:00:00Z', status: 'cancelled', cancelled_at: '2026-08-20T10:00:00Z' }),
        appointment({ id: 'completed', start_at: '2026-08-30T09:00:00Z', status: 'completed' }),
      ],
    }));

    expect(snapshot.today).toHaveLength(0);
  });
});


describe('operator-local civil day boundaries at UK clock changes', () => {
  // The existing Today contract uses the operator's timezone. Do not change it
  // to an artist or UTC zone: only distinguish civil days from 24-hour spans.
  it.each([
    { name: 'spring', month: 2, day: 29, before: 0, after: -60 },
    { name: 'autumn', month: 9, day: 25, before: -60, after: 0 },
  ])('keeps today and seven subsequent dates separate at $name transition', ({ month, day, before, after }) => {
    vi.stubEnv('TZ', 'Europe/London');
    try {
      const midnight = new Date(2026, month, day);
      const tomorrow = new Date(2026, month, day + 1);
      const horizon = new Date(2026, month, day + 8);
      // Fail rather than silently exercise a UTC-only environment.
      expect(midnight.getTimezoneOffset()).toBe(before);
      expect(tomorrow.getTimezoneOffset()).toBe(after);
      const at = (id: string, instant: number) => appointment({
        id, start_at: new Date(instant).toISOString(),
        end_at: new Date(instant + 3600000).toISOString(),
      });
      const snapshot = summariseToday(input({
        now: new Date(2026, month, day, 12),
        appointments: [
          at('previous-day', midnight.getTime() - 1),
          at('today-start', midnight.getTime()),
          at('today-end', tomorrow.getTime() - 1),
          at('tomorrow-start', tomorrow.getTime()),
          at('seventh-day-end', horizon.getTime() - 1),
          at('outside-horizon', horizon.getTime()),
        ],
      }));
      expect(snapshot.today.map(row => row.id)).toEqual(['today-start', 'today-end']);
      expect(snapshot.ahead.map(row => row.id)).toEqual(['tomorrow-start', 'seventh-day-end']);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('needs you now', () => {
  it('puts client-originated work above money, commitments and triage', () => {
    const snapshot = summariseToday(input({
      appointments: [
        appointment({ id: 'moving', client_response: 'reschedule_requested' }),
        appointment({ id: 'held', status: 'proposed', project_id: 'project-2' }),
      ],
      conversations: [conversation()],
      reconciliationCandidates: [candidate()],
      projects: [project()],
      enquiries: [enquiry({ id: 'enquiry-2', client_id: 'client-2' })],
      followUps: [followUp()],
      failedJobCount: 2,
    }));

    expect(snapshot.needsYou.map((item) => item.kind)).toEqual([
      'reschedule_requested',
      'reply',
      'payment_to_confirm',
      'unconfirmed_appointment',
      'deposit_outstanding',
      'new_enquiry',
      'overdue_follow_up',
      'integration_failure',
    ]);
  });

  it('names a person on every row that has one, and opens where the work is done', () => {
    const snapshot = summariseToday(input({
      conversations: [conversation({ id: 'waiting' })],
      followUps: [followUp({ id: 'late', enquiry_id: 'enquiry-9' })],
    }));

    const reply = snapshot.needsYou.find((item) => item.kind === 'reply');
    expect(reply?.subject).toBe('Fixture Client');
    expect(reply?.href).toBe('/inbox/waiting');

    const overdue = snapshot.needsYou.find((item) => item.kind === 'overdue_follow_up');
    expect(overdue?.href).toBe('/enquiries/enquiry-9');
  });

  it('says nothing needs the operator when nothing does', () => {
    const snapshot = summariseToday(input({
      appointments: [appointment({ status: 'confirmed' })],
      projects: [project({ deposit_status: 'paid' })],
      conversations: [conversation({ has_unread: false, latest_direction: 'outbound' })],
      enquiries: [enquiry({ status: 'converted' })],
      followUps: [followUp({ due_at: '2026-09-30T09:00:00Z' })],
      reconciliationCandidates: [candidate({ confirmed: true })],
    }));

    expect(snapshot.needsYou).toHaveLength(0);
  });

  it('does not chase a deposit that is paid or not required', () => {
    for (const depositStatus of ['paid', 'not_required'] as const) {
      const snapshot = summariseToday(input({
        appointments: [appointment()],
        projects: [project({ deposit_status: depositStatus })],
      }));
      expect(snapshot.needsYou.some((item) => item.kind === 'deposit_outstanding')).toBe(false);
    }
  });

  it('chases a deposit only when a session is actually booked', () => {
    const withoutBooking = summariseToday(input({ projects: [project()] }));
    expect(withoutBooking.needsYou.some((item) => item.kind === 'deposit_outstanding')).toBe(false);

    const withBooking = summariseToday(input({
      appointments: [appointment()],
      projects: [project()],
    }));
    expect(withBooking.needsYou.some((item) => item.kind === 'deposit_outstanding')).toBe(true);
  });

  it('waits until a requested deposit is within the next seven days', () => {
    const snapshot = summariseToday(input({
      appointments: [appointment({ start_at: '2026-11-17T11:00:00Z' })],
      projects: [project()],
    }));

    expect(snapshot.needsYou.some((item) => item.kind === 'deposit_outstanding')).toBe(false);
  });

  it('never raises a booking that has already started', () => {
    const snapshot = summariseToday(input({
      appointments: [
        appointment({ id: 'past-proposed', status: 'proposed', start_at: '2026-08-01T10:00:00Z' }),
        appointment({ id: 'past-moving', client_response: 'reschedule_requested', start_at: '2026-08-01T10:00:00Z' }),
      ],
    }));

    expect(snapshot.needsYou).toHaveLength(0);
  });

  it('reports one deposit row per project, anchored to the soonest session', () => {
    const snapshot = summariseToday(input({
      appointments: [
        appointment({ id: 'later', start_at: '2026-09-20T10:00:00Z' }),
        appointment({ id: 'sooner', start_at: '2026-09-03T10:00:00Z' }),
      ],
      projects: [project()],
    }));

    const deposits = snapshot.needsYou.filter((item) => item.kind === 'deposit_outstanding');
    expect(deposits).toHaveLength(1);
    expect(deposits[0].at).toBe('2026-09-03T10:00:00Z');
  });

  it('groups integration failures into one row rather than one per job', () => {
    const snapshot = summariseToday(input({ failedJobCount: 7 }));
    const failures = snapshot.needsYou.filter((item) => item.kind === 'integration_failure');
    expect(failures).toHaveLength(1);
    expect(failures[0].detail).toBe('7');
    expect(failures[0].subject).toBeNull();
  });

  it('orders rows of the same kind oldest first, so the longest wait is on top', () => {
    const snapshot = summariseToday(input({
      conversations: [
        conversation({ id: 'newer', last_inbound_at: '2026-08-30T11:00:00Z' }),
        conversation({ id: 'older', last_inbound_at: '2026-08-28T11:00:00Z' }),
      ],
    }));

    expect(snapshot.needsYou.map((item) => item.href)).toEqual(['/inbox/older', '/inbox/newer']);
  });

  it('does not duplicate a new enquiry once a real conversation has started', () => {
    const snapshot = summariseToday(input({
      enquiries: [enquiry()],
      conversations: [conversation({
        enquiry_id: 'enquiry-1',
        client_id: CLIENT_ID,
        last_message_at: '2026-08-30T09:00:00Z',
        last_inbound_at: '2026-08-30T09:00:00Z',
      })],
    }));

    expect(snapshot.needsYou.map((item) => item.kind)).toEqual(['reply']);
  });

  it('keeps a different artist’s new enquiry visible and routes each mailbox separately', () => {
    const otherArtist = 'a2222222-2222-4222-8222-222222222222';
    const gmail = (artist_id: string) => ({
      artist_id, client_id: CLIENT_ID, client_name: 'Fixture Client',
      subject: 'Your tattoo', last_message_at: '2026-08-30T09:00:00Z', direction: 'inbound' as const,
    });
    const one = summariseToday(input({ enquiries: [enquiry()], gmailAwaitingReply: [gmail(otherArtist)] }));
    expect(one.needsYou.some(item => item.kind === 'new_enquiry')).toBe(true);
    const both = summariseToday(input({ gmailAwaitingReply: [gmail(ARTIST_ID), gmail(otherArtist)] }));
    const replies = both.needsYou.filter(item => item.kind === 'reply');
    expect(new Set(replies.map(item => item.key)).size).toBe(2);
    expect(replies.map(item => item.href)).toEqual(expect.arrayContaining([
      `/inbox/email/client-${CLIENT_ID}-artist-${ARTIST_ID}`,
      `/inbox/email/client-${CLIENT_ID}-artist-${otherArtist}`,
    ]));
  });

  it('keeps a new enquiry visible when its only email is a paused machine draft', () => {
    const snapshot = summariseToday(input({
      enquiries: [enquiry()],
      emailThreads: [{
        key: 'enquiry-enquiry-1',
        artist_id: ARTIST_ID,
        client_id: CLIENT_ID,
        enquiry_id: 'enquiry-1',
        project_id: null,
        to_email: 'fixture@example.test',
        subject: 'Draft reply',
        last_activity_at: '2026-08-30T09:00:00Z',
        state: 'closed',
        actionable_message_id: null,
        messages: [{
          id: 'email-1',
          artist_id: ARTIST_ID,
          status: 'draft',
          to_email: 'fixture@example.test',
          subject: 'Draft reply',
          created_by_kind: 'ai',
          created_at: '2026-08-30T09:00:00Z',
          client_id: CLIENT_ID,
          enquiry_id: 'enquiry-1',
          project_id: null,
          approved_at: null,
          sent_at: null,
          failed_at: null,
          error_code: null,
        }],
      }],
    }));

    expect(snapshot.needsYou.map((item) => item.kind)).toEqual(['new_enquiry']);
  });

  it('hides only the acknowledged reply version and reopens on a newer inbound', () => {
    const acknowledgedAt = '2026-08-30T09:00:00Z';
    const acknowledgements = [{
      artist_id: ARTIST_ID,
      item_kind: 'conversation_reply' as const,
      entity_id: 'conversation-1',
      observed_at: acknowledgedAt,
      acknowledged_at: '2026-08-30T10:00:00Z',
    }];

    const hidden = summariseToday(input({ conversations: [conversation()], acknowledgements }));
    expect(hidden.needsYou).toHaveLength(0);

    const reopened = summariseToday(input({
      conversations: [conversation({
        last_message_at: '2026-08-30T11:00:00Z',
        last_inbound_at: '2026-08-30T11:00:00Z',
      })],
      acknowledgements,
    }));
    expect(reopened.needsYou.map((item) => item.kind)).toEqual(['reply']);
  });
});

describe('Today integration attention', () => {
  const OTHER_ARTIST = 'b2222222-2222-4222-8222-222222222222';
  function integration(overrides: Partial<IntegrationStatus> = {}): IntegrationStatus {
    return {
      integration_id: 'int-gmail-1',
      owner_kind: 'artist',
      owner_id: ARTIST_ID,
      owner_label: 'Vladimir',
      integration_type: 'email',
      provider: 'google',
      display_label: 'studio@example.test',
      is_enabled: true,
      connected_at: '2026-08-01T10:00:00Z',
      last_success_at: '2026-08-30T11:00:00Z',
      last_error_at: null,
      last_error_category: 'none',
      assigned_artist_ids: [ARTIST_ID],
      is_selected_route: true,
      ...overrides,
    };
  }
  const attentionRows = (snapshot: ReturnType<typeof summariseToday>) =>
    snapshot.needsYou.filter((item) => item.key.startsWith('integration-attention-'));

  it('shows a revoked grant even when the last successful sync is recent', () => {
    const snapshot = summariseToday(input({
      integrationStatuses: [integration({
        is_enabled: false,
        last_error_category: 'permission_revoked',
        last_error_at: '2026-08-30T11:30:00Z',
        last_success_at: '2026-08-30T11:45:00Z',
      })],
    }));
    const rows = attentionRows(snapshot);
    expect(rows).toHaveLength(1);
    expect(rows[0].href).toBe('/integrations');
    expect(rows[0].subject).toBe('studio@example.test');
  });

  it('keeps a deliberately disabled integration silent', () => {
    const snapshot = summariseToday(input({
      integrationStatuses: [integration({ is_enabled: false, last_error_category: 'none' })],
    }));
    expect(attentionRows(snapshot)).toHaveLength(0);
  });

  it('flags an enabled credential that has expired', () => {
    const snapshot = summariseToday(input({
      integrationStatuses: [integration({ last_error_category: 'credential_expired', last_error_at: '2026-08-30T10:00:00Z' })],
    }));
    expect(attentionRows(snapshot)).toHaveLength(1);
  });

  it('shows only the artist own integrations when scoped to an artist', () => {
    const snapshot = summariseToday(input({
      artistId: ARTIST_ID,
      integrationStatuses: [
        integration({ integration_id: 'mine', is_enabled: false, last_error_category: 'permission_revoked' }),
        integration({ integration_id: 'theirs', owner_id: OTHER_ARTIST, is_enabled: false, last_error_category: 'permission_revoked' }),
      ],
    }));
    const keys = attentionRows(snapshot).map((item) => item.key);
    expect(keys).toEqual(['integration-attention-mine']);
  });

  it('does not turn transient provider errors into an attention row', () => {
    const snapshot = summariseToday(input({
      integrationStatuses: [
        integration({ integration_id: 'rl', last_error_category: 'rate_limited', last_error_at: '2026-08-30T10:00:00Z', last_success_at: null }),
        integration({ integration_id: 'pu', last_error_category: 'provider_unavailable', last_error_at: '2026-08-30T10:00:00Z', last_success_at: null }),
      ],
    }));
    expect(attentionRows(snapshot)).toHaveLength(0);
  });

  it('passes workspace-owned integrations through an artist filter', () => {
    const snapshot = summariseToday(input({
      artistId: ARTIST_ID,
      integrationStatuses: [integration({
        integration_id: 'shared',
        owner_kind: 'workspace',
        owner_id: 'workspace-1',
        is_enabled: false,
        last_error_category: 'permission_revoked',
      })],
    }));
    expect(attentionRows(snapshot).map((item) => item.key)).toEqual(['integration-attention-shared']);
  });

  it('uses its own kind so attention rows are not labelled as failed jobs', () => {
    const snapshot = summariseToday(input({
      integrationStatuses: [integration({ is_enabled: false, last_error_category: 'permission_revoked' })],
    }));
    expect(attentionRows(snapshot)[0].kind).toBe('integration_attention');
  });

  it('emits one row per integration and keeps it distinct from failed deliveries', () => {
    const revoked = integration({ is_enabled: false, last_error_category: 'permission_revoked' });
    const snapshot = summariseToday(input({
      failedJobCount: 2,
      integrationStatuses: [revoked, revoked],
    }));
    expect(attentionRows(snapshot)).toHaveLength(1);
    expect(snapshot.needsYou.some((item) => item.key === 'integration-failures')).toBe(true);
  });
});

describe('Today integration attention: stale cache after Gmail failure', () => {
  const ARTIST = '00000000-0000-4000-8000-000000000001';
  const base: IntegrationStatus = {
    integration_id: 'int-gmail-stale',
    owner_kind: 'artist',
    owner_id: ARTIST,
    owner_label: 'Vladimir',
    integration_type: 'email',
    provider: 'google',
    display_label: 'studio@example.test',
    is_enabled: true,
    connected_at: '2026-08-01T10:00:00Z',
    last_success_at: '2026-08-30T11:00:00Z',
    last_error_at: null,
    last_error_category: 'none',
    assigned_artist_ids: [ARTIST],
    is_selected_route: true,
  };
  // Gmail grant revoked at 11:30 after a healthy 11:00 snapshot.
  const cachedHealthy = base;
  const freshRevoked: IntegrationStatus = {
    ...base,
    is_enabled: false,
    last_error_at: '2026-08-30T11:30:00Z',
    last_error_category: 'permission_revoked',
  };
  // Reconnected at 11:45; reconciliation has not succeeded yet.
  const reconnectedIncomplete: IntegrationStatus = {
    ...base,
    is_enabled: true,
    last_error_at: '2026-08-30T11:30:00Z',
    last_error_category: 'permission_revoked',
  };
  // Successful reconciliation at 12:00 and inbox refresh.
  const reconciled: IntegrationStatus = {
    ...base,
    is_enabled: true,
    last_success_at: '2026-08-30T12:00:00Z',
    last_error_at: '2026-08-30T11:30:00Z',
    last_error_category: 'none',
  };
  const rows = (statuses: IntegrationStatus[]) =>
    summariseToday({ ...input({}), integrationStatuses: statuses, artistId: ARTIST })
      .needsYou.filter((item) => item.key.startsWith('integration-attention-'));

  it('does not let an older cached healthy row hide a fresh revoked failure', () => {
    // Cache first, fresh failure second: the fresh failure must win.
    expect(rows([cachedHealthy, freshRevoked]).map((item) => item.key))
      .toEqual(['integration-attention-int-gmail-stale']);
  });

  it('keeps the attention row while reconnected but not yet reconciled', () => {
    expect(rows([reconnectedIncomplete]).map((item) => item.key))
      .toEqual(['integration-attention-int-gmail-stale']);
  });

  it('clears the attention row only after a successful reconciliation', () => {
    expect(rows([reconciled])).toEqual([]);
  });
});

describe('Today integration attention: comparable observations', () => {
  const ARTIST = '00000000-0000-4000-8000-000000000001';
  const OTHER = '00000000-0000-4000-8000-000000000002';
  const row = (over: Partial<IntegrationStatus>): IntegrationStatus => ({
    integration_id: 'int-gmail-cmp', owner_kind: 'artist', owner_id: ARTIST, owner_label: 'Vladimir',
    integration_type: 'email', provider: 'google', display_label: 'studio@example.test',
    is_enabled: true, connected_at: '2026-08-01T10:00:00Z', last_success_at: '2026-08-30T11:00:00Z',
    last_error_at: null, last_error_category: 'none', assigned_artist_ids: [ARTIST], is_selected_route: true,
    ...over,
  });
  const healthy = row({});
  const revoked = row({ is_enabled: false, last_error_at: '2026-08-30T11:30:00Z', last_error_category: 'permission_revoked' });
  const reconnected = row({ last_error_at: '2026-08-30T11:30:00Z', last_error_category: 'permission_revoked' });
  const reconciled = row({ last_success_at: '2026-08-30T12:00:00Z', last_error_at: '2026-08-30T11:30:00Z' });
  const keysFor = (statuses: IntegrationStatus[], artistId: string | null = ARTIST) =>
    summariseToday({ ...input({}), integrationStatuses: statuses, artistId })
      .needsYou.filter((item) => item.key.startsWith('integration-attention-')).map((item) => item.key);

  it('resolves the same result whichever order the cache and fresh rows arrive in', () => {
    expect(keysFor([revoked, healthy])).toEqual(['integration-attention-int-gmail-cmp']);
    expect(keysFor([healthy, revoked])).toEqual(['integration-attention-int-gmail-cmp']);
  });

  it('keeps the row while reconnected but not reconciled, in both orders', () => {
    expect(keysFor([reconnected, healthy])).toHaveLength(1);
    expect(keysFor([healthy, reconnected])).toHaveLength(1);
  });

  it('clears the row only after a confirmed reconciliation, in both orders', () => {
    expect(keysFor([reconciled, revoked])).toEqual([]);
    expect(keysFor([revoked, reconciled])).toEqual([]);
  });

  it('does not let a row for another artist change this artist result', () => {
    const otherRevoked = row({ owner_id: OTHER, is_enabled: false, last_error_at: '2026-08-30T11:45:00Z', last_error_category: 'permission_revoked' });
    expect(keysFor([healthy, otherRevoked])).toEqual([]);
    expect(keysFor([otherRevoked, healthy])).toEqual([]);
  });

  it('treats equal timestamps as not comparable: attention wins, no false recovery', () => {
    const equalHealthy = row({ last_success_at: '2026-08-30T11:30:00Z', last_error_at: '2026-08-30T11:30:00Z', last_error_category: 'none' });
    expect(keysFor([equalHealthy, revoked])).toHaveLength(1);
    expect(keysFor([revoked, equalHealthy])).toHaveLength(1);
  });

  it('treats unknown timestamps as not comparable: attention still shows', () => {
    const unknownRevoked = row({ is_enabled: false, last_error_at: null, last_success_at: null, last_error_category: 'permission_revoked' });
    const knownHealthy = healthy;
    expect(keysFor([knownHealthy, unknownRevoked])).toHaveLength(1);
    expect(keysFor([unknownRevoked, knownHealthy])).toHaveLength(1);
  });

  it('is deterministic for repeated identical rows', () => {
    expect(keysFor([revoked, revoked])).toEqual(keysFor([revoked]));
  });
});
