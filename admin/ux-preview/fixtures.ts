// Synthetic studio day for the UX preview. Every person, message and amount is
// invented: `.test` addresses and Ofcom drama numbers only. The clock is fixed
// by capture.mjs, so the screens are the same on every run.
import {
  ACTIVITY, CLIENT, ENQUIRY, KRISTINA_ARTIST_ID, PROJECT, PROJECT_FINANCE, SESSION,
  VLADIMIR_ARTIST_ID, type FakeClientOptions,
} from '../src/test/fixtures';

export const PREVIEW_NOW = '2026-10-14T08:20:00Z';
const V = VLADIMIR_ARTIST_ID;
const K = KRISTINA_ARTIST_ID;
const id = (prefix: string, n: number) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const people: [string, string][] = [
  ['Amelia Hartwell', V], ['Daniel Okoro', V], ['Sofia Marchetti', V], ['Theo Lindqvist', V], ['Priya Raman', V],
  ['Marcus Bellamy', V], ['Elena Voronova', K], ['Jonah Whitlock', V], ['Freya Castellane', K], ['Oscar Dunmore', V],
];
export const clientId = (n: number) => id('c', n);
export const projectId = (n: number) => id('b', n);
export const conversationId = (n: number) => id('d', n);
export const sessionId = (n: number) => id('5', n);

const clients = people.map(([name], n) => ({
  ...CLIENT, id: clientId(n), full_name: name,
  email: `${name.split(' ')[0].toLowerCase()}@example.test`, phone: `+4477009001${String(n).padStart(2, '0')}`,
  instagram: `@${name.split(' ')[0].toLowerCase()}.synthetic`, created_at: `2026-0${(n % 8) + 1}-12T09:00:00Z`,
}));

const titles = ['Raven sleeve', 'Forearm portrait', 'Botanical shoulder', 'Koi back piece', 'Greek statue calf',
  'Cover-up, upper arm', 'Peony and bee', 'Lion chest panel', 'Watercolour iris', 'Clockwork half sleeve'];
const deposits = ['paid', 'requested', 'paid', 'paid', 'requested', 'not_required', 'paid', 'requested', 'requested', 'paid'];
const statuses = ['active', 'active', 'active', 'active', 'draft', 'draft', 'active', 'on_hold', 'active', 'completed'];
const projects = people.map(([, artist], n) => ({
  ...PROJECT, id: projectId(n), artist_id: artist, client_id: clientId(n), enquiry_id: null, title: titles[n],
  description: 'Synthetic brief for the preview.', deposit_status: deposits[n], status: statuses[n],
  updated_at: `2026-10-${String(13 - n).padStart(2, '0')}T15:00:00Z`,
}));

const slot = (n: number, person: number, day: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({
  ...SESSION, id: sessionId(n), artist_id: people[person][1], client_id: clientId(person), project_id: projectId(person),
  enquiry_id: null, status: 'confirmed', start_at: `2026-10-${day}T${from}:00Z`, end_at: `2026-10-${day}T${to}:00Z`,
  duration_hours: Number(to.slice(0, 2)) - Number(from.slice(0, 2)), payment_status: 'unpaid',
  calendar_provider: 'google', calendar_event_id: `synthetic-${n}`, calendar_version: 1, calendar_sync_status: 'synced',
  calendar_last_synced_version: 1, calendar_last_synced_at: '2026-10-10T09:00:00Z', calendar_last_error_code: null,
  client_response: null, client_response_at: null, client_response_calendar_version: null, ...extra,
});
const confirmed = { client_response: 'attendance_confirmed', client_response_at: '2026-10-12T10:00:00Z', client_response_calendar_version: 1 };
const consult = { appointment_type: 'video_consultation', project_id: null };
const sessions = [
  slot(1, 0, '14', '10:00', '16:00', confirmed), slot(2, 4, '14', '17:00', '18:00', consult),
  slot(3, 6, '14', '11:00', '14:00', confirmed),
  slot(4, 1, '15', '09:00', '15:00', { client_response: 'reschedule_requested', client_response_at: '2026-10-13T19:00:00Z', client_response_calendar_version: 1 }),
  slot(5, 3, '16', '09:00', '16:00', confirmed), slot(6, 2, '19', '10:00', '14:00', { status: 'proposed' }),
  slot(7, 8, '20', '10:00', '13:00'), slot(8, 7, '22', '09:00', '15:00', { status: 'proposed' }),
  slot(9, 0, '28', '09:00', '15:00'), slot(10, 9, '07', '09:00', '15:00', { status: 'completed', payment_status: 'paid' }),
  slot(11, 2, '05', '10:00', '14:00', { status: 'completed', payment_status: 'paid' }),
];

const talk = (n: number, person: number | null, channel: string, at: string, preview: string, inbound: boolean, unread = inbound) => ({
  id: conversationId(n), artist_id: person === null ? V : people[person][1], channel,
  link_state: person === null ? 'unmatched' : 'linked', state: 'open',
  client_id: person === null ? null : clientId(person), client_name: person === null ? null : people[person][0], enquiry_id: null,
  external_username: person === null ? 'new.sender.synthetic' : null, external_display_label: null,
  last_message_at: at, last_inbound_at: inbound ? at : '2026-10-10T09:00:00Z', last_outbound_at: inbound ? '2026-10-09T09:00:00Z' : at,
  operator_read_at: unread ? null : at, has_unread: unread, latest_preview: preview,
  latest_direction: inbound ? 'inbound' : 'outbound', latest_message_type: 'text',
});
const conversations = [
  talk(1, 1, 'whatsapp', '2026-10-14T07:52:00Z', 'Could we move tomorrow to next week? Something came up at work', true),
  talk(2, 2, 'instagram', '2026-10-14T06:40:00Z', 'Love the second sketch. Can the leaves wrap a bit further?', true),
  talk(3, 5, 'whatsapp', '2026-10-13T18:15:00Z', 'Here is a clearer photo of the old tattoo', true, false),
  talk(4, 0, 'whatsapp', '2026-10-13T16:02:00Z', 'See you on Wednesday at 11, bring a loose sleeve', false),
  talk(5, 3, 'whatsapp', '2026-10-12T12:30:00Z', 'Healing looks great, see you Friday', false),
  talk(6, 6, 'instagram', '2026-10-12T09:10:00Z', 'The deposit has arrived, thank you', false),
  talk(7, 9, 'whatsapp', '2026-10-11T14:45:00Z', 'Thank you for the session!', false),
  talk(8, null, 'instagram', '2026-10-14T05:20:00Z', 'Hi, do you do cover-ups?', true),
];

const line = (n: number, inbound: boolean, at: string, body: string) => ({
  id: id('a', n), conversation_id: conversationId(1), direction: inbound ? 'inbound' : 'outbound', origin: inbound ? 'contact' : 'operator',
  status: inbound ? 'received' : 'read', message_type: 'text', body, attachments: [], created_at: at, error_code: null,
});
const messages = [
  line(4, true, '2026-10-14T07:52:00Z', 'Could we move tomorrow to next week? Something came up at work'),
  line(3, true, '2026-10-14T07:51:00Z', 'Morning! Sorry for the short notice'),
  line(2, false, '2026-10-12T15:04:00Z', 'Perfect. We start at 10 and should finish the portrait by four.'),
  line(1, true, '2026-10-12T15:00:00Z', 'All good for Thursday, I will be there'),
];

const enquiry = (n: number, person: number, status: string, idea: string, placement: string, day: string) => ({
  ...ENQUIRY, id: id('e', n), client_id: clientId(person), artist_id: people[person][1], status, reference_number: `ENQ-2026-01${40 + n}`,
  submitted_full_name: people[person][0], submitted_email: clients[person].email, submitted_phone: clients[person].phone,
  client_identifier_conflict: false, idea, placement, created_at: `2026-10-${day}T09:00:00Z`, last_action_at: `2026-10-${day}T09:00:00Z`,
});

const request = (person: number) => ({
  payment_request_id: id('a', person + 1), client_name: people[person][0], purpose: 'deposit', request_status: 'open',
  amount: 250, outstanding_amount: 250, currency: 'GBP', session_start_at: '2026-10-15T09:00:00Z', session_end_at: '2026-10-15T15:00:00Z',
});
const candidate = (n: number, amount: number, status: string, at: string, person: number | null) => ({
  id: id('e', n), amount, currency: 'GBP', occurred_at: `2026-10-${at}:00Z`, status, confirmed: false,
  suggested_payment_request: person === null ? null : request(person), matched_payment_request: null,
  match_options: person === null ? [] : [request(person)],
});

export const previewOptions = {
  role: 'owner',
  conversations,
  integrationStatuses: [],
  reconciliationCandidates: [
    candidate(1, 250, 'candidate', '14T07:12', 1),
    candidate(2, 180, 'unmatched', '13T18:40', null),
    { ...candidate(3, 250, 'matched', '12T11:05', null), confirmed: true, matched_payment_request: request(0) },
  ],
  availabilityBlocks: [{ id: id('f', 1), artist_id: V, block_kind: 'day_off', start_at: '2026-10-17T23:00:00Z', end_at: '2026-10-18T23:00:00Z', is_all_day: true, note: null }],
  projectFinanceRows: projects.map((project) => ({ ...PROJECT_FINANCE, project_id: project.id, client_id: project.client_id, artist_id: project.artist_id, deposit_status: project.deposit_status, deposit_amount: 250 })),
  tableRows: {
    clients, projects, sessions, communication_messages: messages,
    enquiries: [
      enquiry(1, 7, 'new', 'Lion across the chest with natural light from the left.', 'Chest', '13'),
      enquiry(2, 8, 'new', 'Iris in loose watercolour, about a hand in size.', 'Shoulder blade', '12'),
      enquiry(3, 5, 'reviewing', 'Cover an old tribal band with a dark floral piece.', 'Upper arm', '09'),
    ],
    follow_ups: [{ id: 'fu-1', artist_id: V, status: 'open', due_at: '2026-10-12T09:00:00Z', subject: 'Ask for healed photos', details: null, client_id: clientId(9), enquiry_id: null, project_id: projectId(9), assigned_to: null }],
    integration_outbox: [],
    activity_log: ACTIVITY.map((entry, n) => ({ ...entry, occurred_at: `2026-10-13T1${n % 9}:00:00Z` })),
    client_artist_links: people.map(([, artist], n) => ({ client_id: clientId(n), artist_id: artist })),
  },
} as unknown as FakeClientOptions;
