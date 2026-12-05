// The client workspace's reasoning, tested without a database.
//
// `summariseClientWorkspace` decides what an operator sees first and what the
// CRM recommends they do. That ordering is a product rule, not a rendering
// detail, so it is exercised here directly against records rather than through
// a screen.

import { describe, expect, it, vi } from 'vitest';
import {
  conversationAwaitsReply,
  summariseClientWorkspace,
  type ClientWorkspaceInput,
} from '../lib/client-workspace';
import type { Appointment } from '../lib/appointment-api';
import { createCommunicationsApi, type ClientConversation } from '../lib/communications-api';
import type { CrmClient } from '../lib/api';
import type { Enquiry, FollowUp, Project } from '../lib/types';

const CLIENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ARTIST_ID = 'a1111111-1111-4111-8111-111111111111';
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
    deposit_status: 'paid',
    currency: 'GBP',
    created_at: '2026-07-02T09:00:00Z',
    updated_at: '2026-07-02T09:00:00Z',
    archived_at: null,
    ...overrides,
  };
}

function conversation(overrides: Partial<ClientConversation> = {}): ClientConversation {
  return {
    id: 'conversation-1',
    artist_id: ARTIST_ID,
    channel: 'whatsapp',
    link_state: 'linked',
    state: 'open',
    client_id: CLIENT_ID,
    enquiry_id: null,
    external_username: null,
    external_display_label: null,
    // Default: the artist answered last, so nothing is waiting.
    last_message_at: '2026-08-29T10:05:00Z',
    last_inbound_at: '2026-08-29T10:00:00Z',
    last_outbound_at: '2026-08-29T10:05:00Z',
    operator_read_at: '2026-08-29T10:05:00Z',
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
    enquiry_id: null,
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
    created_at: '2026-07-01T09:00:00Z',
    last_action_at: '2026-07-01T09:00:00Z',
    archived_at: null,
    ...overrides,
  } as Enquiry;
}

function input(overrides: Partial<ClientWorkspaceInput> = {}): ClientWorkspaceInput {
  return {
    clientId: CLIENT_ID,
    enquiries: [],
    projects: [],
    appointments: [],
    followUps: [],
    conversations: [],
    now: NOW,
    ...overrides,
  };
}

describe('client workspace facts', () => {
  it('picks the soonest future appointment and ignores cancelled ones', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [
        appointment({ id: 'later', start_at: '2026-09-20T10:00:00Z' }),
        appointment({ id: 'cancelled', start_at: '2026-09-01T10:00:00Z', status: 'cancelled', cancelled_at: '2026-08-20T10:00:00Z' }),
        appointment({ id: 'soonest', start_at: '2026-09-03T10:00:00Z' }),
        appointment({ id: 'done', start_at: '2026-08-01T10:00:00Z', status: 'completed' }),
      ],
    }));

    expect(snapshot.nextAppointment?.id).toBe('soonest');
    expect(snapshot.lastAppointment?.id).toBe('done');
  });

  it('reports future appointments that are still unconfirmed', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ id: 'held', status: 'proposed' })],
    }));

    expect(snapshot.unconfirmedAppointments.map((entry) => entry.id)).toEqual(['held']);
  });

  it('answers the deposit question about the active project, not an old one', () => {
    const snapshot = summariseClientWorkspace(input({
      projects: [
        project({ id: 'finished', status: 'completed', deposit_status: 'paid', updated_at: '2026-08-29T09:00:00Z' }),
        project({ id: 'current', status: 'active', deposit_status: 'requested', updated_at: '2026-07-02T09:00:00Z' }),
      ],
    }));

    expect(snapshot.depositProject?.id).toBe('current');
  });

  it('treats a conversation the client spoke in last as awaiting a reply', () => {
    // Never answered at all.
    expect(conversationAwaitsReply(conversation({
      last_inbound_at: '2026-08-29T10:00:00Z',
      last_outbound_at: null,
    }))).toBe(true);

    // Answered, then they wrote again. Reading it does not answer it, so the
    // read mark is deliberately newer than the inbound message here.
    expect(conversationAwaitsReply(conversation({
      last_inbound_at: '2026-08-29T10:00:00Z',
      last_outbound_at: '2026-08-29T09:00:00Z',
      operator_read_at: '2026-08-29T10:05:00Z',
    }))).toBe(true);

    // The artist spoke last.
    expect(conversationAwaitsReply(conversation({
      last_inbound_at: '2026-08-29T10:00:00Z',
      last_outbound_at: '2026-08-29T10:05:00Z',
    }))).toBe(false);

    // Nothing inbound at all.
    expect(conversationAwaitsReply(conversation({
      last_inbound_at: null,
      last_outbound_at: null,
    }))).toBe(false);

    // An archived thread is not a queue item, whoever spoke last.
    expect(conversationAwaitsReply(conversation({
      state: 'archived',
      last_inbound_at: '2026-08-29T10:00:00Z',
      last_outbound_at: null,
    }))).toBe(false);
  });

  it('shows the newest conversation whatever channel it arrived on', () => {
    const snapshot = summariseClientWorkspace(input({
      conversations: [
        conversation({ id: 'older', channel: 'instagram', last_message_at: '2026-08-01T10:00:00Z' }),
        conversation({ id: 'newest', channel: 'whatsapp', last_message_at: '2026-08-29T10:00:00Z' }),
      ],
    }));

    expect(snapshot.latestConversation?.id).toBe('newest');
  });

  it('does not let an empty thread mask the newest message or the outstanding reply', () => {
    const empty = conversation({
      id: 'empty', last_message_at: null, last_inbound_at: null, last_outbound_at: null,
    });
    const waiting = conversation({
      id: 'waiting', channel: 'instagram', last_message_at: '2026-08-28T09:00:00Z',
      last_inbound_at: '2026-08-28T09:00:00Z', last_outbound_at: null,
    });
    const newest = conversation({ id: 'newest' });
    const snapshot = summariseClientWorkspace(input({ conversations: [empty, waiting, newest] }));
    expect(snapshot.latestConversation?.id).toBe('newest');
    expect(snapshot.replyConversation?.id).toBe('waiting');
    expect(snapshot.nextAction).toEqual({ kind: 'reply', href: '/inbox/waiting' });
    expect(summariseClientWorkspace(input({ conversations: [empty] })).latestConversation).toBeNull();
  });

  it('retains the older reply target when another conversation has newer activity', () => {
    const snapshot = summariseClientWorkspace(input({
      conversations: [
        conversation({ id: 'newer-answer', channel: 'whatsapp' }),
        conversation({ id: 'older-inbound', channel: 'instagram', last_message_at: '2026-08-28T09:00:00Z',
          last_inbound_at: '2026-08-28T09:00:00Z', last_outbound_at: null, operator_read_at: '2026-08-28T09:01:00Z' }),
      ],
    }));
    expect(snapshot.latestConversation?.id).toBe('newer-answer');
    expect(snapshot.replyConversation?.id).toBe('older-inbound');
    expect(snapshot.nextAction).toEqual({ kind: 'reply', href: '/inbox/older-inbound' });
  });

  it('separates overdue follow-ups from open ones and ignores closed ones', () => {
    const snapshot = summariseClientWorkspace(input({
      followUps: [
        followUp({ id: 'overdue', due_at: '2026-08-25T09:00:00Z' }),
        followUp({ id: 'ahead', due_at: '2026-09-10T09:00:00Z' }),
        followUp({ id: 'done', status: 'done', due_at: '2026-08-01T09:00:00Z' }),
      ],
    }));

    expect(snapshot.openFollowUps.map((entry) => entry.id)).toEqual(['overdue', 'ahead']);
    expect(snapshot.overdueFollowUps.map((entry) => entry.id)).toEqual(['overdue']);
  });
});

describe('client workspace next action', () => {
  it('puts an unanswered client message above everything else', () => {
    const snapshot = summariseClientWorkspace(input({
      conversations: [conversation({ id: 'waiting', last_outbound_at: null })],
      followUps: [followUp()],
      appointments: [appointment({ status: 'proposed' })],
      projects: [project({ deposit_status: 'requested' })],
    }));

    expect(snapshot.nextAction).toEqual({ kind: 'reply', href: '/inbox/waiting' });
  });

  it('falls to the overdue follow-up when nobody is waiting on a reply', () => {
    const snapshot = summariseClientWorkspace(input({
      conversations: [conversation()],
      followUps: [followUp({ enquiry_id: 'enquiry-1' })],
      appointments: [appointment({ status: 'proposed' })],
    }));

    expect(snapshot.nextAction).toEqual({ kind: 'follow_up', href: '/enquiries/enquiry-1' });
  });

  it('asks for an unconfirmed booking to be confirmed before it asks about money', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ id: 'held', status: 'proposed' })],
      projects: [project({ deposit_status: 'requested' })],
    }));

    expect(snapshot.nextAction).toEqual({ kind: 'confirm_appointment', href: '/appointments/held' });
  });

  it('raises the deposit when a confirmed session is not paid for', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ status: 'confirmed' })],
      projects: [project({ id: 'project-1', deposit_status: 'requested' })],
    }));

    expect(snapshot.nextAction).toEqual({ kind: 'request_deposit', href: '/projects/project-1' });
  });

  it('uses the deposit of the booked project, not a recently updated unrelated project', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ project_id: 'booked', client_response: 'attendance_confirmed', client_response_calendar_version: 0 })],
      projects: [
        project({ id: 'booked', deposit_status: 'paid' }),
        project({ id: 'other', deposit_status: 'requested', updated_at: '2026-08-29T09:00:00Z' }),
      ],
    }));
    expect(snapshot.depositProject?.id).toBe('booked');
    expect(snapshot.nextAction.kind).toBe('none');
  });

  it('requests the actual booked project deposit even when another project was paid', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ project_id: 'booked' })],
      projects: [
        project({ id: 'booked', deposit_status: 'requested' }),
        project({ id: 'other', deposit_status: 'paid', updated_at: '2026-08-29T09:00:00Z' }),
      ],
    }));
    expect(snapshot.nextAction).toEqual({ kind: 'request_deposit', href: '/projects/booked' });
  });

  it('does not substitute an unrelated deposit for an appointment without a project', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ project_id: null })],
      projects: [project({ deposit_status: 'requested' })],
    }));
    expect(snapshot.depositProject).toBeNull();
    expect(snapshot.nextAction.kind).toBe('await_client_confirmation');
  });

  it('rejects archived, cancelled and mismatched artist/client deposit projects', () => {
    for (const invalid of [
      project({ archived_at: '2026-08-01T00:00:00Z' }),
      project({ status: 'cancelled' }),
      project({ artist_id: 'other-artist' }),
      project({ client_id: 'other-client' }),
    ]) {
      const snapshot = summariseClientWorkspace(input({
        appointments: [appointment()],
        projects: [invalid],
      }));
      expect(snapshot.depositProject).toBeNull();
      expect(snapshot.nextAction.kind).toBe('await_client_confirmation');
    }
  });

  it('does not request a project deposit because a consultation is booked', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ appointment_type: 'video_consultation' })],
      projects: [project({ deposit_status: 'requested' })],
    }));
    expect(snapshot.nextAction.kind).toBe('await_client_confirmation');
  });

  it('does not raise a deposit that is paid or not required', () => {
    for (const depositStatus of ['paid', 'not_required'] as const) {
      const snapshot = summariseClientWorkspace(input({
        appointments: [appointment({ status: 'confirmed', client_response: 'attendance_confirmed', client_response_calendar_version: 0 })],
        projects: [project({ deposit_status: depositStatus })],
      }));
      expect(snapshot.nextAction.kind).toBe('none');
    }
  });

  it('shows client confirmation pending without confusing it with an operator confirmation', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ id: 'waiting', status: 'confirmed' })],
      projects: [project({ deposit_status: 'paid' })],
    }));
    expect(snapshot.unconfirmedAppointments).toEqual([]);
    expect(snapshot.nextAction).toEqual({ kind: 'await_client_confirmation', href: '/appointments/waiting' });
  });

  it('does not accept a confirmation from a previous calendar version', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({
        id: 'moved', status: 'confirmed', calendar_version: 2,
        client_response: 'attendance_confirmed', client_response_calendar_version: 1,
      })],
    }));
    expect(snapshot.nextAction).toEqual({ kind: 'await_client_confirmation', href: '/appointments/moved' });
  });

  it('surfaces a current reschedule request before an unsettled deposit', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({
        id: 'move', calendar_version: 3,
        client_response: 'reschedule_requested', client_response_calendar_version: 3,
      })],
      projects: [project({ deposit_status: 'requested' })],
    }));
    expect(snapshot.nextAction).toEqual({ kind: 'reschedule_appointment', href: '/appointments/move' });
  });

  it('does not surface a cancelled appointment or a stale reschedule request as a reschedule action', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [
        appointment({ id: 'cancelled', status: 'cancelled', cancelled_at: '2026-08-29T10:00:00Z', client_response: 'reschedule_requested', client_response_calendar_version: 0 }),
        appointment({ id: 'stale', calendar_version: 2, client_response: 'reschedule_requested', client_response_calendar_version: 1 }),
      ],
    }));
    expect(snapshot.nextAction).toEqual({ kind: 'await_client_confirmation', href: '/appointments/stale' });
  });

  it('uses the supplied snapshot clock for future consultations', () => {
    const snapshot = summariseClientWorkspace(input({
      appointments: [appointment({ id: 'consult', appointment_type: 'video_consultation' })],
    }));
    expect(snapshot.nextAction).toEqual({ kind: 'await_client_confirmation', href: '/appointments/consult' });
  });

  it('suggests booking when work is active and the diary is empty', () => {
    const snapshot = summariseClientWorkspace(input({
      projects: [project({ id: 'project-1', deposit_status: 'paid' })],
    }));

    expect(snapshot.nextAction).toEqual({ kind: 'book_session', href: '/projects/project-1' });
  });

  it('sends the operator to an open enquiry when there is no project to book against', () => {
    const snapshot = summariseClientWorkspace(input({
      enquiries: [enquiry({ id: 'enquiry-1', status: 'reviewing' })],
    }));

    expect(snapshot.nextAction).toEqual({ kind: 'open_enquiry', href: '/enquiries/enquiry-1' });
  });

  it('says nothing is waiting rather than inventing work', () => {
    const snapshot = summariseClientWorkspace(input({
      enquiries: [enquiry({ status: 'closed' })],
      projects: [project({ status: 'completed', deposit_status: 'paid' })],
      conversations: [conversation()],
    }));

    expect(snapshot.nextAction).toEqual({ kind: 'none', href: null });
  });
});

it('puts empty threads after dated ones before the bounded artist-scoped client read', async () => {
  const limit = vi.fn().mockResolvedValue({ data: [], error: null });
  const order = vi.fn().mockReturnValue({ limit });
  const eq = vi.fn().mockReturnThis();
  const from = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ eq, order }) });
  const api = createCommunicationsApi({ from } as unknown as CrmClient);

  await expect(api.listConversationsForClient(CLIENT_ID, 10, ARTIST_ID)).resolves.toEqual([]);
  expect(from).toHaveBeenCalledWith('communication_conversations');
  expect(eq.mock.calls).toEqual([['client_id', CLIENT_ID], ['artist_id', ARTIST_ID]]);
  expect(order).toHaveBeenCalledWith('last_message_at', { ascending: false, nullsFirst: false });
  expect(limit).toHaveBeenCalledWith(10);
});
