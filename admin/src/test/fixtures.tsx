// Test fixtures and a fake Supabase client.
//
// Everything here is fabricated: reserved `.test` addresses, fixed UUIDs, no
// real client and no real credential. The fake client also models the parts of
// row level security the interface depends on — a manager reading
// `projects_finance` gets zero rows, exactly as the database returns — so a
// component test that "passes" cannot be passing for the wrong reason.

import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { CrmClient } from '../lib/api';
import { RouterProvider } from '../lib/router';
import { SessionProvider } from '../lib/session';
import { SurfaceProvider, type CrmSurface } from '../lib/surface';
import type { ArtistMembership, CrmRole, EnquiryStatus } from '../lib/types';
import type { ChatgptPluginAuthStatus, IntegrationStatus } from '../lib/platform-api';

export const VLADIMIR_ARTIST_ID = 'a1111111-1111-4111-8111-111111111111';
export const KRISTINA_ARTIST_ID = 'a2222222-2222-4222-8222-222222222222';
export const OWNER_ID = '11111111-1111-4111-8111-111111111111';
export const MANAGER_ID = '22222222-2222-4222-8222-222222222222';
export const READER_ID = '33333333-3333-4333-8333-333333333333';
export const DISABLED_ID = '44444444-4444-4444-8444-444444444444';
export const CLIENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const SECOND_CLIENT_ID = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd';
export const ENQUIRY_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
export const PROJECT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const SESSION_ID = '55555555-5555-4555-8555-555555555555';
export const FILE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
/** The id `schedule_appointment` hands back, so a success message can link to it. */
export const SCHEDULED_APPOINTMENT_ID = '66666666-6666-4666-8666-666666666666';
/** The invoice `create_invoice` hands back, so a panel can navigate to it. */
export const INVOICE_ID = '99999999-9999-4999-8999-999999999999';

/** Every invoicing RPC that writes. All of them require manage_finance. */
const INVOICE_WRITE_RPCS = [
  'create_invoice',
  'set_invoice_line_item',
  'remove_invoice_line_item',
  'set_invoice_details',
  'issue_invoice',
  'void_invoice',
  'attach_payment_request_to_invoice',
  'record_invoice_payment',
  'create_credit_note',
];

export const ARTISTS = [
  { id: VLADIMIR_ARTIST_ID, slug: 'vladimir', display_name: 'Vladimir Vishar', timezone: 'Europe/London', default_currency: 'GBP', is_active: true },
  { id: KRISTINA_ARTIST_ID, slug: 'kristina', display_name: 'Kristina Vishar', timezone: 'Europe/London', default_currency: 'GBP', is_active: true },
];

// Integration status as public.list_integration_status() returns it: safe
// metadata only. There is deliberately no token, chat id, provider account id
// or configuration blob here, because the function does not return one.
export const INTEGRATION_STATUS = [
  {
    integration_id: 'i1111111-1111-4111-8111-111111111111',
    owner_kind: 'artist' as const,
    owner_id: VLADIMIR_ARTIST_ID,
    owner_label: 'Vladimir Vishar',
    integration_type: 'telegram' as const,
    provider: 'telegram',
    display_label: 'Vladimir (private chat)',
    is_enabled: true,
    connected_at: '2026-08-01T09:00:00Z',
    last_success_at: '2026-08-20T18:00:00Z',
    last_error_at: null,
    last_error_category: 'none' as const,
    assigned_artist_ids: [] as string[],
    is_selected_route: true,
  },
  {
    integration_id: 'i2222222-2222-4222-8222-222222222222',
    owner_kind: 'artist' as const,
    owner_id: KRISTINA_ARTIST_ID,
    owner_label: 'Kristina Vishar',
    integration_type: 'calendar' as const,
    provider: 'google',
    display_label: 'kristina@example.test',
    is_enabled: true,
    connected_at: '2026-08-02T09:00:00Z',
    last_success_at: null,
    last_error_at: '2026-08-21T07:00:00Z',
    last_error_category: 'credential_expired' as const,
    assigned_artist_ids: [] as string[],
    is_selected_route: false,
  },
  {
    integration_id: 'i3333333-3333-4333-8333-333333333333',
    owner_kind: 'workspace' as const,
    owner_id: 'w1111111-1111-4111-8111-111111111111',
    owner_label: 'Example Studio',
    integration_type: 'whatsapp' as const,
    provider: 'meta_cloud_api',
    display_label: 'Studio reception',
    is_enabled: false,
    connected_at: null,
    last_success_at: null,
    last_error_at: null,
    last_error_category: 'not_connected' as const,
    assigned_artist_ids: [VLADIMIR_ARTIST_ID],
    is_selected_route: false,
  },
];

export const NOTIFICATIONS = [
  {
    id: 'n1111111-1111-4111-8111-111111111111',
    artist_id: VLADIMIR_ARTIST_ID,
    artist_label: 'Vladimir Vishar',
    notification_type: 'follow_up.due',
    title: 'Reply to Charlie',
    body: 'He asked about the sleeve.',
    entity_type: 'follow_up',
    entity_id: 'fu111111-1111-4111-8111-111111111111',
    priority: 'high' as const,
    status: 'delivered' as const,
    scheduled_at: '2026-08-20T09:00:00Z',
    read_at: null,
  },
  {
    id: 'n2222222-2222-4222-8222-222222222222',
    artist_id: KRISTINA_ARTIST_ID,
    artist_label: 'Kristina Vishar',
    notification_type: 'follow_up.due',
    title: 'Check references',
    body: null,
    entity_type: 'enquiry',
    entity_id: ENQUIRY_ID,
    priority: 'normal' as const,
    status: 'read' as const,
    scheduled_at: '2026-08-19T09:00:00Z',
    read_at: '2026-08-19T10:00:00Z',
  },
];

export const PROFILES = {
  owner: { id: OWNER_ID, email: 'owner@example.test', display_name: 'Owner', role: 'owner' as CrmRole, is_active: true, created_at: '2026-01-01T00:00:00Z' },
  booking_manager: { id: MANAGER_ID, email: 'manager@example.test', display_name: 'Manager', role: 'booking_manager' as CrmRole, is_active: true, created_at: '2026-01-02T00:00:00Z' },
  read_only: { id: READER_ID, email: 'reader@example.test', display_name: 'Reader', role: 'read_only' as CrmRole, is_active: true, created_at: '2026-01-03T00:00:00Z' },
  deactivated: { id: DISABLED_ID, email: 'former@example.test', display_name: 'Former', role: 'booking_manager' as CrmRole, is_active: false, created_at: '2026-01-04T00:00:00Z' },
};

export const MEMBERSHIPS = [
  ...ARTISTS.map((artist) => ({
    profile_id: OWNER_ID,
    artist_id: artist.id,
    access_level: 'owner' as const,
    can_view_finance: true,
    can_manage_finance: true,
    can_manage_sessions: true,
    can_manage_integrations: true,
    is_active: true,
  })),
  {
    profile_id: MANAGER_ID,
    artist_id: VLADIMIR_ARTIST_ID,
    access_level: 'manager' as const,
    can_view_finance: false,
    can_manage_finance: false,
    can_manage_sessions: true,
    can_manage_integrations: false,
    is_active: true,
  },
  {
    profile_id: READER_ID,
    artist_id: VLADIMIR_ARTIST_ID,
    access_level: 'read_only' as const,
    can_view_finance: false,
    can_manage_finance: false,
    can_manage_sessions: false,
    can_manage_integrations: false,
    is_active: true,
  },
];

export const CLIENT = {
  id: CLIENT_ID,
  full_name: 'Fixture Client',
  email: 'fixture@example.test',
  phone: '+447700900000',
  instagram: '@fixture',
  preferred_contact: 'Email',
  travelling_from: 'Manchester',
  notes_summary: null,
  created_at: '2026-07-01T09:00:00Z',
  updated_at: '2026-07-01T09:00:00Z',
  archived_at: null,
};

export const ENQUIRY = {
  id: ENQUIRY_ID,
  artist_id: VLADIMIR_ARTIST_ID,
  client_id: CLIENT_ID,
  reference_number: 'ENQ-2026-0001',
  status: 'new' as const,
  intake_state: 'complete' as const,
  intake_error_code: null,
  client_identifier_conflict: true,
  assigned_to: null,
  submitted_full_name: 'Fixture Client',
  submitted_email: 'fixture@example.test',
  submitted_phone: '+447700900099',
  submitted_instagram: '@fixture',
  submitted_preferred_contact: 'Email',
  submitted_travelling_from: 'Manchester',
  project_type: 'Colour realism',
  placement: 'Outer forearm',
  approximate_size: '20 cm',
  cover_up: 'No',
  preferred_timing: 'Flexible',
  idea: 'A realistic raven with natural lighting.',
  source: '/booking/',
  utm_source: 'google',
  // Present in production and read by Statistics. Null here so the fixture
  // exercises the source rule's fall-through rather than its first branch.
  booking_source_id: null,
  communication_channel: null,
  created_at: '2026-07-01T09:00:00Z',
  last_action_at: '2026-07-01T09:00:00Z',
  archived_at: null,
};

export const PROJECT = {
  id: PROJECT_ID,
  artist_id: VLADIMIR_ARTIST_ID,
  client_id: CLIENT_ID,
  enquiry_id: ENQUIRY_ID,
  status: 'active' as const,
  title: 'Raven sleeve',
  description: 'Full outer sleeve.',
  estimated_sessions: 3,
  estimated_hours: 18,
  deposit_status: 'requested' as const,
  currency: 'GBP',
  created_at: '2026-07-02T09:00:00Z',
  updated_at: '2026-07-02T09:00:00Z',
  archived_at: null,
};

export const PROJECT_FINANCE = {
  project_id: PROJECT_ID,
  artist_id: VLADIMIR_ARTIST_ID,
  client_id: CLIENT_ID,
  currency: 'GBP',
  hourly_rate: 140,
  estimate_total: 2520,
  deposit_amount: 150,
  deposit_status: 'requested' as const,
};

export const SESSION = {
  id: SESSION_ID,
  artist_id: VLADIMIR_ARTIST_ID,
  client_id: CLIENT_ID,
  project_id: PROJECT_ID,
  enquiry_id: ENQUIRY_ID,
  appointment_type: 'tattoo_session' as const,
  status: 'proposed' as const,
  start_at: '2026-09-01T10:00:00Z',
  end_at: '2026-09-01T16:00:00Z',
  duration_hours: 6,
  currency: 'GBP',
  payment_status: 'unpaid' as const,
  calendar_provider: 'none' as const,
  calendar_event_id: null,
  calendar_version: 0,
  notes: null,
  cancelled_at: null,
};

export const PAYMENT_TRANSACTIONS = [
  {
    id: 't1111111-1111-4111-8111-111111111111',
    artist_id: VLADIMIR_ARTIST_ID,
    transaction_type: 'payment' as const,
    direction: 'credit' as const,
    amount: 150,
    currency: 'GBP',
    status: 'succeeded' as const,
    occurred_at: '2026-07-03T09:00:00Z',
  },
];

export const PAYMENT_REQUESTS = [
  {
    id: 'r1111111-1111-4111-8111-111111111111',
    artist_id: VLADIMIR_ARTIST_ID,
    purpose: 'deposit' as const,
    amount: 150,
    currency: 'GBP',
    status: 'paid' as const,
    created_at: '2026-07-02T10:00:00Z',
  },
];

export const ENQUIRY_FILE = {
  id: FILE_ID,
  enquiry_id: ENQUIRY_ID,
  ordinal: 0,
  storage_path: `clients/${CLIENT_ID}/enquiries/${ENQUIRY_ID}/references/${FILE_ID}.jpg`,
  original_filename: 'reference-1.jpg',
  mime_type: 'image/jpeg',
  byte_size: 2048,
  upload_state: 'ready' as const,
  created_at: '2026-07-01T09:00:01Z',
};

export const TRANSITIONS = [
  { from_status: 'new' as const, to_status: 'reviewing' as const, owner_only: false, note: null },
  { from_status: 'new' as const, to_status: 'declined' as const, owner_only: false, note: null },
  { from_status: 'declined' as const, to_status: 'reviewing' as const, owner_only: true, note: null },
];

export const ACTIVITY = [
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', artist_id: VLADIMIR_ARTIST_ID, occurred_at: '2026-07-01T09:00:02Z', event_type: 'enquiry.created',
    actor_kind: 'worker', actor_profile_id: null, client_id: CLIENT_ID,
    enquiry_id: ENQUIRY_ID, project_id: null, session_id: null, metadata: {},
  },
];

export const CONVERSATION_ID = '99999999-9999-4999-8999-999999999999';
export const LINKED_CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';
export const UNANSWERED_CONVERSATION_ID = '77777777-7777-4777-8777-777777777777';

/**
 * Three conversations, covering the three states the Inbox has to tell apart.
 *
 * - An unmatched Instagram conversation from somebody the CRM cannot name.
 *   It is inbound and unread, so under the old rules it looked like the most
 *   urgent thing in the studio. It must now appear only in the unknown-senders
 *   view: not in the list, not in Needs reply, not in Today.
 * - A linked Instagram conversation the client spoke on last. This is what
 *   real waiting work looks like, and it must survive the boundary.
 * - A linked WhatsApp conversation the artist answered last, which is present
 *   but not waiting.
 */
export const CONVERSATIONS = [
  {
    id: CONVERSATION_ID,
    artist_id: VLADIMIR_ARTIST_ID,
    channel: 'instagram' as const,
    link_state: 'unmatched' as const,
    state: 'open' as const,
    client_id: null,
    client_name: null,
    enquiry_id: null,
    external_username: 'synthetic.sender',
    external_display_label: null,
    last_message_at: '2026-08-18T09:05:00Z',
    last_inbound_at: '2026-08-18T09:05:00Z',
    last_outbound_at: null,
    operator_read_at: null,
    has_unread: true,
    latest_preview: 'Do you do cover ups?',
    latest_direction: 'inbound' as const,
    latest_message_type: 'text',
  },
  {
    id: UNANSWERED_CONVERSATION_ID,
    artist_id: VLADIMIR_ARTIST_ID,
    channel: 'instagram' as const,
    link_state: 'linked' as const,
    state: 'open' as const,
    // A second client on purpose: the client workspace fixtures describe one
    // client's own record, and borrowing them here would make every
    // workspace assertion depend on the inbox fixture set.
    client_id: SECOND_CLIENT_ID,
    client_name: 'Second Client',
    enquiry_id: null,
    external_username: null,
    external_display_label: null,
    last_message_at: '2026-08-18T09:00:00Z',
    last_inbound_at: '2026-08-18T09:00:00Z',
    last_outbound_at: '2026-08-17T18:00:00Z',
    operator_read_at: null,
    has_unread: true,
    latest_preview: 'Can we move Friday?',
    latest_direction: 'inbound' as const,
    latest_message_type: 'text',
  },
  {
    id: LINKED_CONVERSATION_ID,
    artist_id: VLADIMIR_ARTIST_ID,
    channel: 'whatsapp' as const,
    link_state: 'linked' as const,
    state: 'open' as const,
    client_id: CLIENT_ID,
    client_name: 'Fixture Client',
    enquiry_id: ENQUIRY_ID,
    external_username: null,
    external_display_label: null,
    // The artist answered last: `last_outbound_at` is the newest of the three,
    // which is what makes this conversation not need a reply.
    last_message_at: '2026-08-18T08:00:00Z',
    last_inbound_at: '2026-08-18T07:55:00Z',
    last_outbound_at: '2026-08-18T08:00:00Z',
    operator_read_at: '2026-08-18T08:01:00Z',
    has_unread: false,
    latest_preview: 'Thanks, see you then',
    latest_direction: 'outbound' as const,
    latest_message_type: 'text',
  },
];

export const CONVERSATION_MESSAGES = [
  {
    id: 'm1111111-1111-4111-8111-111111111111'.replace('m', 'a'),
    direction: 'inbound' as const,
    origin: 'contact' as const,
    status: 'received' as const,
    message_type: 'text',
    body: 'Do you do cover ups?',
    attachments: [],
    created_at: '2026-08-18T09:05:00Z',
    error_code: null,
  },
];

export interface FakeClientOptions {
  role: CrmRole | 'deactivated' | 'signed_out' | 'no_profile';
  /** Records every RPC the interface attempts, so tests can assert on writes. */
  rpcCalls?: { name: string; args: Record<string, unknown> | undefined }[];
  /**
   * What `get_today_pulse` answers. Omitted means the server pulse is present
   * but switched off, which is production's default.
   */
  todayPulse?: unknown;
  /**
   * What `get_waiting_on_clients_count` answers. Omitted means it counts the
   * waiting-on-client rows of `todayPulse`, or is unavailable while the pulse is off.
   */
  waitingCount?: unknown;
  /** What `get_artist_session_pricing` answers. Omitted means not configured. */
  artistPricing?: unknown;
  /** Rows of `projects_finance` for an owner. Omitted means PROJECT_FINANCE. */
  projectFinanceRows?: unknown[];
  /** What `get_statistics` answers. Omitted means STATISTICS_RESULT for the role. */
  statistics?: unknown;
  /** What `get_conversation_attention` answers. Omitted keeps the default path. */
  conversationAttention?: unknown;
  /** What `get_conversation_link_suggestion` answers. Omitted means no match. */
  linkSuggestion?: unknown;
  /** The eligibility reason `get_session_booking_card_status` reports. */
  bookingCardReason?: string;
  /** Records PostgREST filters so detail pages can prove server-side scoping. */
  queryCalls?: { table: string; method: string; args: unknown[] }[];
  /** Force an error from one table, to exercise the error state. */
  failTable?: string;
  /** Controlled pending reads for critical-path regression tests. */
  tableBarrier?: Record<string, Promise<void>>;
  rpcBarrier?: Record<string, Promise<void>>;
  /** Answers for an RPC the default fixtures do not model. */
  rpcHandlers?: Record<string, (args: Record<string, unknown> | undefined) => { data: unknown; error: unknown } | Promise<{ data: unknown; error: unknown }>>;
  /** Rows for a table the default fixtures leave empty, keyed by table name. */
  tableRows?: Record<string, Record<string, unknown>[]>;
  privacyNoticeVersion?: string;
  /**
   * An RPC the database refuses. Used to exercise a fail-closed path that the
   * database owns - a booking whose slot went stale under the schedule lock,
   * for instance - rather than asserting it never happens.
   */
  failRpc?: string;
  /**
   * The error `failRpc` returns. Defaults to a generic refusal.
   *
   * `hint` carries the machine-readable booking code the database attaches
   * through `crm_private.booking_error`, which is what decides the sentence
   * the operator reads. Omitting it is the realistic shape of a failure the
   * booking path does not name.
   */
  failRpcError?: { code: string; message: string; hint?: string };
  /** Override the enquiry lifecycle state for workflow-specific screens. */
  enquiryStatus?: EnquiryStatus;
  /** Artist identities returned by list_accessible_artists(). */
  accessibleArtistIds?: string[];
  /** Status metadata returned by the integrations RPC, for channel-specific UI tests. */
  integrationStatuses?: IntegrationStatus[];
  /** A profile-only OAuth status row; never includes tokens or provider secrets. */
  chatgptPluginStatus?: ChatgptPluginAuthStatus;
  /**
   * Extra `sessions` rows appended to the shared SESSION fixture. Grouped
   * deposit selection only renders with two or more eligible appointments.
   */
  extraSessions?: Record<string, unknown>[];
  /**
   * Replaces the pool `artist_memberships` is filtered from, for tests that
   * need a specific capability combination (e.g. can_manage_finance without
   * can_manage_integrations). Defaults to the shared `MEMBERSHIPS` fixture.
   */
  membershipOverrides?: ArtistMembership[];
  teamInviteUrl?: string;
  /** Fails `account_overview`, so the interface has to fall back to the
   *  authorization role rather than inventing a friendlier one. */
  failAccountOverview?: boolean;
  /** Marks this account as a self-service founder, which is what turns the
   *  Danger zone into "delete the whole tenant" and what `0130` records in
   *  `crm_private.self_service_accounts`. */
  selfServiceFounder?: boolean;
  /**
   * Control-plane fixtures. Absent by default so every existing test keeps
   * seeing an installation with no organizations, which is what
   * `list_workspaces` returned before migration 0087 gave it anything to
   * return.
   */
  workspaces?: ControlPlaneWorkspace[];
  workspaceArtists?: Record<string, ControlPlaneArtist[]>;
  workspaceTeam?: Record<string, ControlPlaneTeamMember[]>;
  artistMemberships?: Record<string, ControlPlaneArtistMembership[]>;
  /** Capability rows preview_membership_capabilities should answer with. */
  capabilityPreview?: ControlPlaneCapability[];
  /** Booking sources `list_booking_sources` should answer with. */
  bookingSources?: unknown[];
  /** People `list_directory_profiles` should answer with. */
  directory?: ControlPlaneDirectoryProfile[];
  /**
   * What `control_plane_access` answers. Absent means no row, which is how the
   * function signals a profile with no active CRM identity — and is what the
   * older tests expect, since none of them belongs to an organization.
   */
  controlPlaneAccess?: ControlPlaneAccessRow | null;
  /** What `artist_control_plane_context` answers, keyed by artist id. */
  artistContexts?: Record<string, ControlPlaneArtistContext>;
  /**
   * Capability preview keyed by target profile id. Lets a test prove the
   * preview is re-fetched for a new subject rather than reused, which the
   * single `capabilityPreview` list cannot express.
   */
  capabilityPreviewByProfile?: Record<string, ControlPlaneCapability[]>;
  /**
   * Invoice rows `list_invoices` answers with, and the document `get_invoice`
   * answers with. Both are supplied rather than derived: the totals and the
   * refusals belong to the database, and pgTAP 293 owns them. What the fake
   * models is the finance visibility boundary, so a screen cannot "pass" for a
   * viewer the database would show nothing to.
   */
  invoices?: Record<string, unknown>[];
  invoiceDocument?: Record<string, unknown> | null;
  /** RPC names that must refuse, so a test can prove a section collapses. */
  denyRpc?: string[];
  /**
   * Rows `list_appointment_conflicts` returns. Booking forms only show the
   * clash warning when the database reports one, so a test that wants to
   * exercise the acknowledgement has to say so.
   */
  appointmentConflicts?: Record<string, unknown>[];
  /**
   * Rows `list_artist_availability_blocks` returns. The diary shows time off
   * beside bookings, so a test that wants a blocked day has to supply one.
   */
  availabilityBlocks?: Record<string, unknown>[];
  /**
   * Rows `list_monzo_reconciliation_candidates` returns. Money that has already
   * arrived is the first thing the Payments screen shows, so a test about
   * confirming one has to supply it.
   */
  reconciliationCandidates?: Record<string, unknown>[];
  /**
   * Rows the `email_messages` table returns. The CRM stores only outbound
   * email, so a test about a draft waiting for approval or a failed send has
   * to supply one; there is no inbound row to invent.
   */
  emailMessages?: Record<string, unknown>[];
  /** CRM-owned Gmail metadata snapshots returned directly from Supabase. */
  gmailMetadataSnapshots?: Record<string, unknown>[];
  /**
   * Rows the conversation projection returns, replacing the shared
   * `CONVERSATIONS` set. Tests about the boundary between studio work and an
   * unknown sender need to state their own world - which channel, which links,
   * which side spoke last - rather than bending the shared fixture until every
   * other test reads differently.
   */
  conversations?: Record<string, unknown>[];
  /**
   * Extra `enquiries` rows for the shared client, merged onto the base
   * ENQUIRY. Only an id is required; the rest is inherited. Exists so a test
   * can put a client in the state that makes per-enquiry provider reads
   * dangerous - several enquiries, one person, one email address.
   */
  extraEnquiries?: Record<string, unknown>[];
  /**
   * Rows `get_artist_scheduling_preferences` returns. Defaults mirror the
   * database defaults seeded by 0120, so a test that does not care about
   * scheduling policy behaves exactly as production does.
   */
  schedulingPreferences?: Record<string, unknown>;
  /** Rows `list_artist_schedule_overrides` returns. */
  scheduleOverrides?: Record<string, unknown>[];
}

export interface ControlPlaneWorkspace {
  id: string;
  slug: string;
  display_name: string;
  workspace_type: 'solo' | 'studio';
  timezone: string;
  default_currency: string;
  is_active: boolean;
  workspace_role: 'owner' | 'admin' | 'booking_manager' | 'read_only';
  can_manage_workspace: boolean;
  can_manage_team: boolean;
  can_manage_integrations: boolean;
  artist_count: number;
}

export interface ControlPlaneArtist {
  id: string;
  slug: string;
  display_name: string;
  timezone: string;
  default_currency: string;
  is_active: boolean;
  member_count: number;
  active_booking_sources: number;
  enabled_integrations: number;
  viewer_has_membership: boolean;
  created_at: string;
}

export interface ControlPlaneTeamMember {
  profile_id: string;
  display_name: string | null;
  email: string;
  profile_is_active: boolean;
  profile_role: CrmRole;
  workspace_role: 'owner' | 'admin' | 'booking_manager' | 'read_only';
  can_manage_workspace: boolean;
  can_manage_team: boolean;
  can_manage_integrations: boolean;
  membership_is_active: boolean;
  artist_access_count: number;
}

export interface ControlPlaneArtistMembership {
  profile_id: string;
  display_name: string | null;
  email: string;
  profile_is_active: boolean;
  profile_role: CrmRole;
  access_level: 'owner' | 'artist' | 'manager' | 'read_only';
  can_view_finance: boolean;
  can_manage_finance: boolean;
  can_manage_sessions: boolean;
  can_manage_integrations: boolean;
  is_active: boolean;
  grant_source: string;
}

export interface ControlPlaneDirectoryProfile {
  id: string;
  display_name: string | null;
  email: string;
  profile_role: CrmRole;
  can_hold_artist_writes: boolean;
}

export interface ControlPlaneAccessRow {
  workspace_count: number;
  administers_any: boolean;
  can_manage_any_team: boolean;
  can_found_workspace: boolean;
  can_browse_directory: boolean;
}

export interface ControlPlaneArtistContext {
  artist_id: string;
  artist_slug: string;
  artist_display_name: string;
  artist_timezone: string;
  artist_default_currency: string;
  artist_is_active: boolean;
  member_count: number;
  active_booking_sources: number;
  enabled_integrations: number;
  workspace_id: string;
  workspace_display_name: string;
  workspace_type: 'solo' | 'studio';
  viewer_can_administer: boolean;
  viewer_has_artist_membership: boolean;
  viewer_can_manage_team: boolean;
}

export interface ControlPlaneCapability {
  capability: string;
  domain: string;
  is_write: boolean;
  description: string;
  granted: boolean;
}

export const STUDIO_WORKSPACE_ID = 'w1111111-1111-4111-8111-111111111111';
export const NEW_ARTIST_ID = 'a9999999-9999-4999-8999-999999999999';

const DENIED = { code: '42501', message: 'permission denied' };

/**
 * A query builder that behaves like PostgREST's chainable API and resolves to
 * the rows the corresponding role would actually be able to read.
 */
function tableResult(
  table: string,
  role: CrmRole | null,
  failTable?: string,
  enquiryStatus?: EnquiryStatus,
  extraSessions: Record<string, unknown>[] = [],
  emailMessages: Record<string, unknown>[] = [],
  gmailMetadataSnapshots: Record<string, unknown>[] = [],
  conversations: Record<string, unknown>[] = CONVERSATIONS as unknown as Record<string, unknown>[],
  extraEnquiries: Record<string, unknown>[] = [],
  projectFinanceRows?: unknown[]
) {
  if (failTable === table) return { data: null, error: { code: 'PGRST000', message: 'boom' } };

  const canManage = role === 'owner' || role === 'booking_manager';

  switch (table) {
    case 'profiles':
      // Mirrors `profiles_select_self`, which is gated on `is_active`. A
      // deactivated account therefore cannot read even its own row — the same
      // reason it can read nothing else.
      return { data: role ? PROFILES[role] : null, error: null };
    case 'clients':
      return { data: [CLIENT], error: null };
    case 'statistics_enquiries':
    case 'enquiries':
      return {
        data: [
          { ...ENQUIRY, status: enquiryStatus ?? ENQUIRY.status },
          ...extraEnquiries.map((row) => ({ ...ENQUIRY, status: enquiryStatus ?? ENQUIRY.status, ...row })),
        ],
        error: null,
      };
    case 'enquiry_files':
      // read_only has no file policy, so the database returns nothing.
      return { data: canManage ? [ENQUIRY_FILE] : [], error: null };
    case 'enquiry_status_transitions':
      return { data: TRANSITIONS, error: null };
    case 'statistics_projects':
    case 'projects':
      return { data: [PROJECT], error: null };
    case 'projects_finance':
      // Owner-only view: a non-owner selects zero rows, not an error.
      return { data: role === 'owner' ? (projectFinanceRows ?? [PROJECT_FINANCE]) : [], error: null };
    case 'statistics_sessions':
    case 'sessions':
      return { data: [SESSION, ...extraSessions], error: null };
    case 'sessions_finance':
      return { data: role === 'owner' ? [{ session_id: SESSION_ID, artist_id: VLADIMIR_ARTIST_ID, project_id: PROJECT_ID, currency: 'GBP', price: 840, payment_status: 'unpaid' }] : [], error: null };
    case 'internal_notes':
      return { data: canManage ? [{ id: 'note-1', author_profile_id: OWNER_ID, body: 'Internal note', created_at: '2026-07-02T09:00:00Z' }] : [], error: null };
    case 'communication_conversations':
      return { data: conversations, error: null };
    case 'communication_messages':
      return { data: CONVERSATION_MESSAGES, error: null };
    case 'email_messages':
      // The policy is can_manage_artist, so a read-only account genuinely sees
      // nothing here rather than an empty list by accident.
      return { data: canManage ? emailMessages : [], error: null };
    case 'gmail_client_metadata_snapshots':
      // Snapshot rows are already known-client metadata and remain artist/client
      // scoped by RLS in production. Tests supply only rows the signed-in
      // operator is allowed to read.
      return { data: canManage ? gmailMetadataSnapshots : [], error: null };
    case 'follow_ups':
      return { data: [{ id: 'fu-1', artist_id: VLADIMIR_ARTIST_ID, status: 'open', due_at: '2026-07-05T09:00:00Z', subject: 'Chase references', details: null, client_id: CLIENT_ID, enquiry_id: ENQUIRY_ID, project_id: null, assigned_to: null }], error: null };
    case 'activity_log':
      return { data: canManage ? ACTIVITY : [], error: null };
    case 'statistics_payment_transactions':
    case 'payment_transactions':
      // RLS is can_view_artist_finance(artist_id): a viewer without finance
      // access reads zero rows, not an error.
      return { data: role === 'owner' ? PAYMENT_TRANSACTIONS : [], error: null };
    case 'statistics_payment_requests':
    case 'payment_requests':
      return { data: role === 'owner' ? PAYMENT_REQUESTS : [], error: null };
    case 'integration_outbox':
      return { data: role === 'owner' ? [{ id: 'job-1', artist_id: VLADIMIR_ARTIST_ID, kind: 'telegram_notification', status: 'failed', attempt_count: 3, max_attempts: 8, next_attempt_at: '2026-07-01T10:00:00Z', last_error_code: 'telegram_rejected', updated_at: '2026-07-01T09:30:00Z' }] : [], error: null };
    default:
      return { data: [], error: null };
  }
}

/** One window of statistics_core, synthetic and aggregate-only. */
export function statisticsCore(overrides: Record<string, unknown> = {}) {
  return {
    enquiries: 12,
    unique_clients: 11,
    discovery: { instagram: 5, ai: 4, not_recorded: 3 },
    bookings_made: { tattoo: 3, tattoo_cancelled: 1, consultations: 2 },
    conversion: { cohort: 12, mature: 9, converted: 3, pending: 3, pending_converted: 1, median_days_to_booking: 4.5 },
    funnel: { enquiries: 12, answered: 10, consultations: 2, booked: 4, completed: 1 },
    reply: { median_first_reply_hours: 6.5, timed: 7, answered_without_time: 3, unanswered: 2 },
    channels: [
      { key: 'paid:meta', kind: 'paid', value: 'meta', enquiries: 9, consulted: 1, booked: 0, matured: 8, matured_booked: 0 },
      { key: 'manual', kind: 'manual', value: null, enquiries: 3, consulted: 1, booked: 3, matured: 1, matured_booked: 1 },
    ],
    sessions: { booked: 4, completed: 2, planned: 1, cancelled: 1, no_show: 0, hours: 12, consultations_held: 2, consultations_no_show: 0, consultations_unverified: 0, consultations_cancelled: 0 },
    consultations_awaiting_outcome: 0,
    returning_clients: { active: 2, returning: 1 },
    upcoming: {
      weeks: Array.from({ length: 12 }, (_, index) => ({
        week_start: new Date(Date.UTC(2026, 6, 20 + index * 7)).toISOString().slice(0, 10),
        tattoo_sessions: index < 3 ? 2 : 0,
        tattoo_hours: index < 3 ? 12 : 0,
        consultations: index === 1 ? 1 : 0,
      })),
      tattoo_sessions_later: 4,
    },
    finance: null,
    ...overrides,
  };
}

export const STATISTICS_FINANCE = {
  received: [{ currency: 'GBP', amount: 500, count: 2 }],
  refunded: [],
  open: [{ currency: 'GBP', amount: 250, count: 1 }],
  partially_paid: 0,
  // Vladimir on 2026-10-15: 6 of 19 sessions priced (£5,880); the other 13
  // estimated from £140/h and £980 per 7-hour day (£11,340).
  forecast: {
    sessions: 19,
    pricing_configured: true,
    confirmed: {
      sessions: 6,
      value: [{ currency: 'GBP', amount: 5880 }],
      remaining_after_deposits: [{ currency: 'GBP', amount: 4380 }],
    },
    estimated: {
      sessions: 13,
      full_day: 10,
      hourly: 3,
      from_project_rate: 11,
      value: [{ currency: 'GBP', amount: 11340 }],
    },
    no_basis: { sessions: 0, hours: 0 },
    expected_value: [{ currency: 'GBP', amount: 17220 }],
    deposits_paid: [{ currency: 'GBP', amount: 1500 }],
    remaining_after_deposits: [{ currency: 'GBP', amount: 15720 }],
  },
  deposits_paid_by_channel: { manual: 2 },
};

export function statisticsResult(finance: boolean, comparable = true) {
  return {
    generated_at: '2026-07-20T12:00:00Z',
    from: '2026-06-20T23:00:00Z',
    to: '2026-07-20T23:00:00Z',
    previous_from: '2026-05-21T23:00:00Z',
    maturity_days: 14,
    artists: [{
      artist_id: VLADIMIR_ARTIST_ID,
      finance,
      history_start: '2026-01-01T00:00:00Z',
      comparable,
      current: statisticsCore({ finance: finance ? STATISTICS_FINANCE : null }),
      previous: statisticsCore({
        enquiries: 6,
        bookings_made: { tattoo: 5, tattoo_cancelled: 0, consultations: 1 },
        conversion: { cohort: 6, mature: 6, converted: 2, pending: 0, pending_converted: 0, median_days_to_booking: 3 },
        finance: finance ? STATISTICS_FINANCE : null,
      }),
    }],
  };
}

export function createFakeClient(options: FakeClientOptions): CrmClient {
  const roleKey = options.role;
  const profile =
    roleKey === 'signed_out' || roleKey === 'no_profile'
      ? null
      : roleKey === 'deactivated'
        ? PROFILES.deactivated
        : PROFILES[roleKey];

  const effectiveRole: CrmRole | null = profile?.is_active ? profile.role : null;
  const rpcCalls = options.rpcCalls ?? [];
  const queryCalls = options.queryCalls ?? [];
  const accessibleArtistIds = options.accessibleArtistIds ?? (effectiveRole === 'owner'
    ? ARTISTS.map((artist) => artist.id)
    : [VLADIMIR_ARTIST_ID]);

  const workspaces = options.workspaces ?? [];
  const workspaceArtists = options.workspaceArtists ?? {};
  const workspaceTeam = options.workspaceTeam ?? {};
  const artistMemberships = options.artistMemberships ?? {};
  const capabilityPreview = options.capabilityPreview ?? [];
  const bookingSources = options.bookingSources ?? [];
  const directory = options.directory ?? [];
  const controlPlaneAccess = options.controlPlaneAccess ?? null;
  const artistContexts = options.artistContexts ?? {};
  const capabilityPreviewByProfile = options.capabilityPreviewByProfile ?? null;
  const denyRpc = options.denyRpc ?? [];
  const appointmentConflicts = options.appointmentConflicts ?? [];
  const availabilityBlocks = options.availabilityBlocks ?? [];
  const reconciliationCandidates = options.reconciliationCandidates ?? [];

  /**
   * `crm_private.user_facing_role`, modelled rather than stubbed.
   *
   * The whole point of the classification is that it comes from membership
   * rows, so a fake that returned a fixed string would let a component test
   * pass while the derivation was wrong. This is the same ordering the
   * migration applies: operator first, then the artist seat, then a manager
   * seat, then read-only, then the global role.
   */
  function userFacingRole(): string {
    if (!profile?.is_active) return 'none';
    if (profile.role === 'owner') return 'operator';
    const levels = (options.membershipOverrides ?? MEMBERSHIPS)
      .filter((membership) => membership.profile_id === profile.id && membership.is_active)
      .map((membership) => membership.access_level as string);
    if (levels.includes('artist') || levels.includes('owner')) return 'artist';
    if (levels.includes('manager')) return 'booking_manager';
    if (levels.includes('read_only')) return 'read_only';
    return profile.role === 'booking_manager' ? 'booking_manager' : 'read_only';
  }

  /**
   * Mirrors the real `artist_memberships` RLS policy
   * (`profile_id = auth.uid() AND is_active_user()`), not the RPC used
   * elsewhere: `session.tsx` reads its own scoped capabilities through this
   * table directly, without any RPC, so the fake must model it directly too.
   */
  /**
   * Mirrors `crm_private.has_artist_capability(..., 'view_finance' |
   * 'manage_finance')`: the owner always, a manager only through an active
   * membership flag, read_only never.
   */
  function financeVisibility(): { view: boolean; manage: boolean } {
    if (effectiveRole === 'owner') return { view: true, manage: true };
    if (effectiveRole !== 'booking_manager') return { view: false, manage: false };
    const mine = (options.membershipOverrides ?? MEMBERSHIPS)
      .filter((membership) => membership.profile_id === profile?.id && membership.is_active);
    return {
      view: mine.some((membership) => membership.can_view_finance || membership.can_manage_finance),
      manage: mine.some((membership) => membership.can_manage_finance),
    };
  }

  function artistMembershipsResult() {
    if (options.failTable === 'artist_memberships') {
      return { data: null, error: { code: 'PGRST000', message: 'boom' } };
    }
    const pool = options.membershipOverrides ?? MEMBERSHIPS;
    return {
      data: pool.filter((membership) => membership.profile_id === profile?.id && membership.is_active),
      error: null,
    };
  }

  function builder(table: string): any {
    const result = table === 'artist_memberships'
      ? artistMembershipsResult()
      : options.tableRows?.[table]
        ? { data: options.tableRows[table], error: null }
      : tableResult(
        table,
        effectiveRole,
        options.failTable,
        options.enquiryStatus,
        options.extraSessions,
        options.emailMessages,
        options.gmailMetadataSnapshots,
        options.conversations,
        options.extraEnquiries,
        options.projectFinanceRows
      );
    // PostgREST applies `eq` server-side, so the fake does too. Without this a
    // screen that scopes a read by client, project or status would "pass" while
    // rendering rows the database would never have returned.
    const filters: { column: string; value: unknown }[] = [];
    const bounds: { column: string; kind: 'gte' | 'gt' | 'lt' | 'lte'; value: unknown }[] = [];
    const sets: { column: string; values: unknown[] }[] = [];
    let page: { start: number; end: number } | null = null;
    let activityBefore: { occurredAt: string; id: string } | null = null;
    const chain: any = {
      select: () => chain,
      eq: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'eq', args });
        if (typeof args[0] === 'string') filters.push({ column: args[0], value: args[1] });
        return chain;
      },
      is: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'is', args });
        return chain;
      },
      in: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'in', args });
        if (typeof args[0] === 'string' && Array.isArray(args[1])) sets.push({ column: args[0], values: args[1] });
        return chain;
      },
      ilike: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'ilike', args });
        return chain;
      },
      or: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'or', args });
        if (table === 'activity_log') {
          const match = /^occurred_at\.lt\."([^"]+)",and\(occurred_at\.eq\."\1",id\.lt\.([0-9a-f-]+)\)$/i.exec(String(args[0]));
          if (!match) throw new Error('Invalid activity cursor fixture query');
          activityBefore = { occurredAt: match[1], id: match[2] };
        }
        return chain;
      },
      gte: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'gte', args });
        if (typeof args[0] === 'string') bounds.push({ column: args[0], kind: 'gte', value: args[1] });
        return chain;
      },
      gt: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'gt', args });
        if (typeof args[0] === 'string') bounds.push({ column: args[0], kind: 'gt', value: args[1] });
        return chain;
      },
      lt: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'lt', args });
        if (typeof args[0] === 'string') bounds.push({ column: args[0], kind: 'lt', value: args[1] });
        return chain;
      },
      lte: (...args: unknown[]) => {
        queryCalls.push({ table, method: 'lte', args });
        if (typeof args[0] === 'string') bounds.push({ column: args[0], kind: 'lte', value: args[1] });
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      // PostgREST pages with `range`, and a reader that pages has to be able to
      // reach the end of one. Without the slice a paging read would be handed
      // the same rows for ever.
      range: (start: number, end: number) => {
        queryCalls.push({ table, method: 'range', args: [start, end] });
        page = { start, end };
        return chain;
      },
      maybeSingle: () => {
        const read = () => {
          const filtered = applyFilters(result.data);
          return { data: Array.isArray(filtered) ? (filtered[0] ?? null) : filtered, error: result.error };
        };
        const barrier = options.tableBarrier?.[table];
        return barrier ? barrier.then(read) : Promise.resolve(read());
      },
      // Match a real thenable: a rejected controlled read must reach the
      // awaiting loader, rather than become an unhandled test rejection.
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(options.tableBarrier?.[table]).then(() => ({ data: applyFilters(result.data), error: result.error })).then(resolve, reject),
    };

    /**
     * Only columns the fixture row actually carries are filtered on. A filter
     * naming a column the fixture does not model is left alone rather than
     * silently emptying the result, so adding a column to the interface does not
     * quietly blank an unrelated screen.
     */
    function applyFilters(data: unknown): unknown {
      if (!Array.isArray(data)) return data;
      let rows = data;
      if (filters.length > 0) {
        rows = rows.filter((row: any) => filters.every(({ column, value }) => (
          row === null
          || typeof row !== 'object'
          || !(column in row)
          || row[column] === value
        )));
      }
      // Half-open date windows, applied the way the database applies them, so a
      // period-bounded read cannot "pass" by being handed every row.
      if (bounds.length > 0) {
        rows = rows.filter((row: any) => bounds.every(({ column, kind, value }) => {
          if (row === null || typeof row !== 'object' || !(column in row)) return true;
          const left = Date.parse(String(row[column]));
          const right = Date.parse(String(value));
          if (Number.isNaN(left) || Number.isNaN(right)) return true;
          if (kind === 'gte') return left >= right;
          if (kind === 'gt') return left > right;
          if (kind === 'lte') return left <= right;
          return left < right;
        }));
      }
      if (sets.length > 0) {
        rows = rows.filter((row: any) => sets.every(({ column, values }) => (
          row === null || typeof row !== 'object' || !(column in row) || values.includes(row[column])
        )));
      }
      if (activityBefore) {
        const cursor = activityBefore;
        // Default activity fixture timestamps are UTC. Preserve the fractional
        // part beyond milliseconds when modelling the tuple comparison.
        const micros = (value: string) => BigInt(Date.parse(value)) * 1000n
          + BigInt((value.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0').slice(3, 6));
        const cutoff = micros(cursor.occurredAt);
        rows = rows.filter((row: any) => {
          const time = micros(row.occurred_at);
          return time < cutoff || (time === cutoff && row.id < cursor.id);
        });
      }
      if (page) rows = rows.slice(page.start, page.end + 1);
      return rows;
    }

    return chain;
  }

  return {
    from: builder,
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      await options.rpcBarrier?.[name];

      const handler = options.rpcHandlers?.[name];
      if (handler) return await handler(args) as any;

      if (options.failRpc === name) {
        return {
          data: null,
          error: options.failRpcError
            ?? { code: '22023', message: 'artist availability blocks this time' },
        };
      }

      // Role checks live in the database. The fake enforces the same ones, so a
      // component test cannot "pass" by calling something the real RPC refuses.
      const ownerOnly = ['list_profiles', 'list_team_memberships', 'set_profile_role', 'set_profile_active', 'upsert_artist_membership', 'approve_email_draft', 'update_project_deposit', 'update_project_estimate', 'update_retention_policy'];
      const managerOrOwner = ['queue_communication_message', 'link_communication_conversation_client', 'create_client_from_communication', 'record_client_privacy_acknowledgement', 'create_enquiry_from_communication', 'set_communication_conversation_state', 'transition_enquiry_status', 'assign_enquiry', 'convert_enquiry_to_project', 'schedule_session', 'set_session_status', 'create_internal_note', 'create_follow_up', 'complete_follow_up', 'create_email_draft', 'list_assignable_profiles', 'acknowledge_attention_item', 'snooze_attention_item', 'clear_attention_acknowledgement'];

      if (ownerOnly.includes(name) && effectiveRole !== 'owner') return { data: null, error: DENIED };
      if (managerOrOwner.includes(name) && effectiveRole !== 'owner' && effectiveRole !== 'booking_manager') {
        return { data: null, error: DENIED };
      }

      if (name === 'get_privacy_notice_version') {
        return { data: options.privacyNoticeVersion ?? '2026-07-29', error: null };
      }

      if (name === 'create_client_from_communication') {
        return {
          data: { client_id: CLIENT_ID, conversation_id: (args as any)?.p_conversation_id, link_state: 'linked', replayed: false },
          error: null,
        };
      }

      if (name === 'list_communication_conversations') {
        const channel = (args as any)?.p_channel ?? null;
        const linkState = (args as any)?.p_link_state ?? null;
        const pool = (options.conversations ?? CONVERSATIONS) as any[];
        return {
          data: pool.filter(
            (conversation) => (!channel || conversation.channel === channel)
              && (!linkState || conversation.link_state === linkState),
          ),
          error: null,
        };
      }
      // Booking RPCs, shaped as the database returns them. Falling through to
      // the generic `{ ok: true }` made a conflict list look empty and hid the
      // id every success message links to.
      if (name === 'list_appointment_conflicts') {
        return { data: appointmentConflicts, error: null };
      }
      // Scheduling policy, shaped as 0120 returns it. Modelled rather than
      // stubbed with `{ ok: true }`: the booking panel derives its whole search
      // window from this, so a fake that lied here would make every slot test
      // meaningless.
      if (name === 'get_artist_scheduling_preferences') {
        return {
          data: {
            artist_id: (args as any)?.p_artist_id ?? VLADIMIR_ARTIST_ID,
            tattoo_earliest_start: '09:00',
            tattoo_latest_finish: '18:00',
            tattoo_preferred_starts: ['09:00', '10:00', '11:00'],
            consultation_earliest_start: '09:00',
            consultation_latest_finish: '20:00',
            consultation_during_tattoo: true,
            max_concurrent_consultations: 1,
            is_stored: false,
            ...(options.schedulingPreferences ?? {}),
          },
          error: null,
        };
      }
      if (name === 'set_artist_scheduling_preferences') {
        return {
          data: {
            artist_id: (args as any)?.p_artist_id ?? VLADIMIR_ARTIST_ID,
            tattoo_earliest_start: (args as any)?.p_tattoo_earliest_start,
            tattoo_latest_finish: (args as any)?.p_tattoo_latest_finish,
            tattoo_preferred_starts: (args as any)?.p_tattoo_preferred_starts ?? [],
            consultation_earliest_start: (args as any)?.p_consultation_earliest_start,
            consultation_latest_finish: (args as any)?.p_consultation_latest_finish,
            consultation_during_tattoo: (args as any)?.p_consultation_during_tattoo,
            max_concurrent_consultations: (args as any)?.p_max_concurrent_consultations,
            is_stored: true,
          },
          error: null,
        };
      }
      if (name === 'list_artist_schedule_overrides') {
        return { data: options.scheduleOverrides ?? [], error: null };
      }
      if (name === 'list_booking_conflicts') {
        // Applies the same family policy the database does, so a manual-entry
        // warning in a test means what it means in production.
        const family = (type: string) => (
          type === 'tattoo_session' || type === 'touch_up' ? 'tattoo' : 'consultation'
        );
        const wanted = family(String((args as any)?.p_appointment_type ?? 'tattoo_session'));
        const start = Date.parse(String((args as any)?.p_start_at));
        const end = Date.parse(String((args as any)?.p_end_at));
        const rows = [SESSION, ...(options.extraSessions ?? [])]
          .filter((row: any) => ['proposed', 'confirmed'].includes(row.status))
          .filter((row: any) => Date.parse(row.start_at) < end && Date.parse(row.end_at) > start)
          .map((row: any) => ({
            appointment_id: row.id,
            appointment_type: row.appointment_type,
            status: row.status,
            start_at: row.start_at,
            end_at: row.end_at,
            client_id: row.client_id,
            enquiry_id: row.enquiry_id,
            project_id: row.project_id,
            blocks: wanted === 'tattoo'
              ? family(row.appointment_type) === 'tattoo'
              : family(row.appointment_type) === 'consultation',
          }));
        return { data: rows, error: null };
      }
      if (name === 'list_artist_availability_blocks') {
        return {
          data: availabilityBlocks.filter(
            (block: any) => block.artist_id === (args as any)?.p_artist_id,
          ),
          error: null,
        };
      }
      if (name === 'schedule_appointment') {
        if (effectiveRole !== 'owner' && effectiveRole !== 'booking_manager') {
          return { data: null, error: DENIED };
        }
        return {
          data: {
            appointment_id: SCHEDULED_APPOINTMENT_ID,
            session_id: SCHEDULED_APPOINTMENT_ID,
            appointment_type: (args as any)?.p_appointment_type,
            artist_id: (args as any)?.p_artist_id,
            client_id: (args as any)?.p_client_id,
            enquiry_id: (args as any)?.p_enquiry_id ?? null,
            project_id: (args as any)?.p_project_id ?? null,
            status: (args as any)?.p_status ?? 'proposed',
          },
          error: null,
        };
      }
      // --- Invoicing -------------------------------------------------------
      // `can_view_artist_finance` is the gate on both reads, and
      // `can_manage_artist_finance` on every write, exactly as the RPCs check.
      if (name === 'list_invoices') {
        if (!financeVisibility().view) return { data: [], error: null };
        const status = (args as any)?.p_status ?? null;
        const projectId = (args as any)?.p_project_id ?? null;
        return {
          data: (options.invoices ?? []).filter((invoice: any) => (
            (!status || invoice.status === status)
            && (!projectId || invoice.project_id === projectId)
          )),
          error: null,
        };
      }
      if (name === 'get_invoice') {
        if (!financeVisibility().view) return { data: null, error: DENIED };
        return { data: options.invoiceDocument ?? null, error: null };
      }
      if (INVOICE_WRITE_RPCS.includes(name)) {
        if (!financeVisibility().manage) return { data: null, error: DENIED };
        if (name === 'create_invoice') {
          return {
            data: {
              invoice_id: INVOICE_ID,
              invoice_number: 'INV-2026-00001',
              status: 'draft',
              replayed: false,
            },
            error: null,
          };
        }
        return { data: { ok: true }, error: null };
      }

      if (name === 'list_accessible_artists') {
        return { data: ARTISTS.filter((artist) => accessibleArtistIds.includes(artist.id)), error: null };
      }
      if (name === 'refresh_my_chatgpt_plugin_auth_status') {
        return { data: [options.chatgptPluginStatus ?? { connection_state: 'not_configured', last_oauth_refresh_at: null }], error: null };
      }
      if (name === 'list_integration_status') return { data: options.integrationStatuses ?? INTEGRATION_STATUS, error: null };
      if (name === 'list_notifications') {
        const status = (args as any)?.p_status ?? null;
        return {
          data: NOTIFICATIONS.filter((row) => !status || row.status === status),
          error: null,
        };
      }
      if (name === 'mark_notification_read') return { data: true, error: null };
      if (name === 'snooze_follow_up') {
        return { data: { follow_up_id: (args as any)?.p_follow_up_id, schedule_version: 2 }, error: null };
      }
      if (name === 'list_capabilities') return { data: [], error: null };
      if (name === 'list_attention_acknowledgements') return { data: [], error: null };
      if (name === 'get_artist_session_pricing' && options.artistPricing) {
        return { data: options.artistPricing, error: null };
      }
      if (name === 'get_statistics') {
        return { data: options.statistics ?? statisticsResult(effectiveRole === 'owner'), error: null };
      }
      if (name === 'get_waiting_on_clients_count') {
        if (options.waitingCount !== undefined) return { data: options.waitingCount, error: null };
        const pulse = options.todayPulse as { enabled?: boolean; items?: { section?: string }[] } | undefined;
        return {
          data: pulse?.enabled
            ? {
              status: 'ok', generated_at: '2026-09-01T08:00:00Z', artists: [],
              count: (pulse.items ?? []).filter((item) => item.section === 'waiting_on_clients').length,
            }
            : { status: 'unavailable', reason: 'pulse_disabled' },
          error: null,
        };
      }
      if (name === 'snooze_attention_item' || name === 'clear_attention_acknowledgement') {
        return { data: { acknowledged: true }, error: null };
      }
      // Healing and review suggestions: none unless a test supplies its own handler.
      if (name === 'list_review_suggestions') {
        return { data: { artist_id: (args as any)?.p_artist_id, review_url_configured: true, suggestions: [] }, error: null };
      }
      if (name === 'list_review_followups') {
        return { data: { artist_id: (args as any)?.p_artist_id, review_url_configured: true, items: [] }, error: null };
      }
      if (name === 'get_today_pulse') {
        return {
          data: options.todayPulse ?? { generated_at: '2026-09-01T08:00:00Z', enabled: false, items: [], artists: [] },
          error: null,
        };
      }
      if (name === 'get_session_booking_card_status' && options.bookingCardReason) {
        return {
          data: {
            session_id: (args as Record<string, unknown> | undefined)?.p_session_id ?? null,
            eligible: false,
            reason: options.bookingCardReason,
            deliveries: [],
          },
          error: null,
        };
      }
      if (name === 'get_conversation_attention' && options.conversationAttention !== undefined) {
        return { data: options.conversationAttention, error: null };
      }
      if (name === 'get_conversation_link_suggestion') {
        return { data: options.linkSuggestion ?? { status: 'none' }, error: null };
      }

      // --- Control plane ---------------------------------------------------
      // Every one of these refuses rather than answering empty when the option
      // says so. The distinction matters: the screens must collapse a section
      // they are not allowed to read, and must not mistake "no rows" for
      // "not permitted".
      if (denyRpc.includes(name)) return { data: null, error: DENIED };

      if (name === 'list_workspaces') return { data: workspaces, error: null };
      if (name === 'list_workspace_artists') {
        const id = String((args as any)?.p_workspace_id ?? '');
        if (!workspaces.some((workspace) => workspace.id === id)) {
          return { data: null, error: DENIED };
        }
        return { data: workspaceArtists[id] ?? [], error: null };
      }
      if (name === 'list_workspace_team') {
        const id = String((args as any)?.p_workspace_id ?? '');
        const workspace = workspaces.find((candidate) => candidate.id === id);
        if (!workspace || !workspace.can_manage_team) return { data: null, error: DENIED };
        return { data: workspaceTeam[id] ?? [], error: null };
      }
      if (name === 'list_artist_memberships') {
        const id = String((args as any)?.p_artist_id ?? '');
        return { data: artistMemberships[id] ?? [], error: null };
      }
      if (name === 'artist_onboarding_state') {
        const id = String((args as any)?.p_artist_id ?? '');
        const members = artistMemberships[id] ?? [];
        const artist = Object.values(workspaceArtists).flat().find((row) => row.id === id);
        if (!artist) return { data: null, error: DENIED };
        return {
          data: [
            { step: 'identity', status: artist.is_active ? 'ready' : 'required',
              detail: `${artist.display_name} · ${artist.timezone}`, sort_order: 1 },
            { step: 'workspace', status: 'ready', detail: 'Studio', sort_order: 2 },
            { step: 'team',
              status: members.some((m) => m.is_active && (m.access_level === 'artist' || m.access_level === 'owner'))
                ? 'ready' : members.length > 0 ? 'recommended' : 'required',
              detail: members.length === 0 ? 'Nobody can open this artist yet' : `${members.length} with access`,
              sort_order: 3 },
            { step: 'booking',
              status: artist.active_booking_sources > 0 ? 'ready' : 'recommended',
              detail: 'No booking form or website yet', sort_order: 4 },
            { step: 'notifications', status: 'recommended', detail: 'Nobody has a destination', sort_order: 5 },
            { step: 'integrations',
              status: artist.enabled_integrations > 0 ? 'ready' : 'external',
              detail: 'Some need approval outside the CRM', sort_order: 6 },
            { step: 'automations', status: 'optional', detail: 'No studio defaults to apply', sort_order: 7 },
          ],
          error: null,
        };
      }
      if (name === 'preview_membership_capabilities') {
        // Keyed by subject when the test supplies a map, so a stale preview
        // after switching person is observable rather than invisible.
        if (capabilityPreviewByProfile) {
          const target = String((args as any)?.p_profile_id ?? '');
          return { data: capabilityPreviewByProfile[target] ?? [], error: null };
        }
        return { data: capabilityPreview, error: null };
      }
      if (name === 'control_plane_access') {
        return { data: controlPlaneAccess ? [controlPlaneAccess] : [], error: null };
      }
      if (name === 'list_directory_profiles') {
        return { data: directory, error: null };
      }
      if (name === 'artist_control_plane_context') {
        const id = String((args as any)?.p_artist_id ?? '');
        const ctx = artistContexts[id];
        return ctx ? { data: [ctx], error: null } : { data: null, error: DENIED };
      }
      if (name === 'transfer_workspace_ownership') return { data: true, error: null };
      if (name === 'list_workspace_automation_defaults') return { data: [], error: null };
      // The booking-source list is artist-scoped and manage-level. Answering
      // with the generic `{ ok: true }` fallback would hand the page a
      // non-array and hide a real contract mismatch behind a crash.
      if (name === 'list_booking_sources') return { data: bookingSources, error: null };
      if (name === 'create_workspace') return { data: STUDIO_WORKSPACE_ID, error: null };
      if (name === 'create_artist') return { data: NEW_ARTIST_ID, error: null };
      if (name === 'seat_artist_owner') return { data: 'm0000000-0000-4000-8000-000000000000', error: null };
      if (name === 'grant_workspace_artist_membership') {
        return { data: 'm0000000-0000-4000-8000-000000000001', error: null };
      }
      if (name === 'upsert_workspace_membership') {
        return { data: 'm0000000-0000-4000-8000-000000000002', error: null };
      }
      if (name === 'update_workspace' || name === 'update_artist') return { data: true, error: null };
      if (name === 'apply_workspace_automation_defaults_to_artist') return { data: 0, error: null };
      if (name === 'list_profiles') return { data: Object.values(PROFILES), error: null };
      if (name === 'account_overview') {
        if (options.failAccountOverview) {
          return { data: null, error: { code: 'PGRST000', message: 'boom' } };
        }
        if (!profile?.is_active) return { data: null, error: DENIED };
        const founder = options.selfServiceFounder === true;
        const blocked = profile.role === 'owner'
          ? 'installation_owner'
          : null;
        return {
          data: {
            profile_id: profile.id,
            email: profile.email,
            display_name: profile.display_name,
            global_role: profile.role,
            user_role: userFacingRole(),
            is_self_service_founder: founder,
            owned_artist_id: founder ? VLADIMIR_ARTIST_ID : null,
            owned_workspace_id: founder ? 'w1111111-1111-4111-8111-111111111111' : null,
            can_delete_account: blocked === null,
            delete_blocked_reason: blocked,
          },
          error: null,
        };
      }
      if (name === 'set_my_display_name') {
        const next = String((args as any)?.p_display_name ?? '').trim();
        if (!next) return { data: null, error: { code: '22023', message: 'a name is required' } };
        return { data: { display_name: next }, error: null };
      }
      if (name === 'delete_my_account') {
        // The server compares the confirmation with this account's own
        // address, so the fake does too: a component test must not be able to
        // delete an account by typing anything at all.
        const confirmation = String((args as any)?.p_confirmation ?? '').trim().toLowerCase();
        if (!profile || confirmation !== profile.email.toLowerCase()) {
          return { data: null, error: { code: '22023', message: 'type your email address exactly to confirm' } };
        }
        if (profile.role === 'owner') return { data: null, error: DENIED };
        return {
          data: {
            deleted: true,
            scope: options.selfServiceFounder ? 'tenant' : 'membership',
            artist_id: null,
            workspace_id: null,
          },
          error: null,
        };
      }
      if (name === 'list_team_memberships') return { data: MEMBERSHIPS, error: null };
      if (name === 'list_assignable_profiles') {
        return { data: [PROFILES.owner, PROFILES.booking_manager].map((p) => ({ id: p.id, display_name: p.display_name, role: p.role })), error: null };
      }
      if (name === 'convert_enquiry_to_project') return { data: { project_id: PROJECT_ID }, error: null };
      // The project deposit amount is calculated by the server. The fake mirrors
      // that contract: the browser reads a preview and never sends an amount.
      if (name === 'preview_project_deposit') {
        return {
          data: {
            project_id: PROJECT_ID,
            artist_id: VLADIMIR_ARTIST_ID,
            currency: 'GBP',
            estimate_total: 2800,
            estimated_hours: 7,
            estimated_sessions: 3,
            policy_configured: true,
            calculable: true,
            mode: 'percentage_of_estimate',
            percentage: 25,
            rounding_step: 1,
            suggested_amount: 700,
            override_amount: null,
            amount: 700,
            reusable_destination_configured: true,
            open_payment_request_id: null,
            open_payment_request_status: null,
          },
          error: null,
        };
      }
      if (name === 'get_monzo_easy_bank_transfer_settings') {
        return {
          data: {
            configured: true,
            enabled: true,
            payment_url: 'https://monzo.com/pay/r/fixture',
            deposit_amount: 250,
            deposit_policy: 'duration_tiered_v1',
            deposit_tiers: [
              { max_minutes: 60, amount: 50, currency: 'GBP' },
              { max_minutes: 180, amount: 100, currency: 'GBP' },
              { max_minutes: 300, amount: 150, currency: 'GBP' },
              { max_minutes: null, amount: 250, currency: 'GBP' },
            ],
            currency: 'GBP',
            default_delivery_channel: 'email',
            email_status: 'ready',
            sms_status: 'not_configured',
            monzo_api_status: 'connected',
          },
          error: null,
        };
      }
      if (name === 'list_monzo_payment_destinations') {
        return { data: { destinations: [] }, error: null };
      }
      if (name === 'list_monzo_reconciliation_candidates') {
        return { data: reconciliationCandidates, error: null };
      }
      // Shaped as the RPCs return them, so a confirmation flow can be followed
      // end to end rather than stopping at the generic `{ ok: true }`.
      if (name === 'match_monzo_reconciliation_candidate') {
        return {
          data: {
            candidate_id: (args as any)?.p_candidate_id,
            status: 'matched',
            payment_request_id: (args as any)?.p_payment_request_id,
            confirmed: false,
            changed: true,
          },
          error: null,
        };
      }
      if (name === 'confirm_monzo_reconciliation_candidate') {
        return {
          data: {
            candidate_id: (args as any)?.p_candidate_id,
            confirmed: true,
            payment_request_status: 'settled',
            payment_transaction_id: 'txn-1',
            replayed: false,
          },
          error: null,
        };
      }
      if (name === 'get_project_deposit_policy') {
        return {
          data: {
            configured: true,
            mode: 'fixed',
            fixed_amount: 150,
            percentage: null,
            minimum_amount: null,
            rounding_step: 1,
            currency: 'GBP',
          },
          error: null,
        };
      }
      if (name === 'request_project_deposit') {
        return {
          data: {
            payment_request_id: 'ppr-1',
            payment_link_id: 'ppl-1',
            public_path: '/pay-by-bank-transfer/11111111-1111-4111-8111-111111111111',
            amount: 700,
            currency: 'GBP',
            suggested_amount: 700,
            override_amount: null,
            destination_source: 'reusable',
            destination_ready: true,
            delivery_channel: 'copy_link',
            delivery_status: 'link_created',
            replayed: false,
          },
          error: null,
        };
      }
      return { data: { ok: true }, error: null };
    },
    storage: {
      from: () => ({
        createSignedUrl: async (path: string) =>
          effectiveRole === 'owner' || effectiveRole === 'booking_manager'
            ? { data: { signedUrl: `https://storage.example.test/signed/${path}?token=short-lived` }, error: null }
            : { data: null, error: DENIED },
      }),
    },
    auth: {
      getSession: async () => ({
        data: { session: roleKey === 'signed_out' ? null : {
          // Confirmed, because every account that reaches these screens is:
          // the invitation flow confirms the address before the profile
          // exists, and public signup refuses to create a tenant without it.
          // An unconfirmed session is its own state and has its own test.
          user: {
            id: profile?.id ?? '99999999-9999-4999-8999-999999999999',
            email: 'fixture@example.test',
            email_confirmed_at: '2026-01-01T00:00:00.000Z',
          },
          access_token: 'synthetic.browser.access.token',
        } },
        error: null,
      }),
      signInWithPassword: async () => ({ data: {}, error: null }),
      signOut: async () => ({ error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  };
}

export function renderWithSession(
  ui: ReactElement,
  // `surface` defaults to the operator environment because that is what these
  // fixtures describe: the CRM as Vladimir and Kristina use it, with the
  // installation's own administration present. The public surface is a
  // deliberate choice a test makes, and lib/surface fails closed the other way
  // for anything that renders without a provider at all.
  options: FakeClientOptions & { path?: string; surface?: CrmSurface }
): RenderResult & { rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] } {
  const rpcCalls = options.rpcCalls ?? [];
  const client = createFakeClient({ ...options, rpcCalls });

  const result = render(
    <SurfaceProvider surface={options.surface ?? 'internal'}>
      <SessionProvider client={client} teamInviteUrl={options.teamInviteUrl}>
        <RouterProvider initialPath={options.path ?? '/'}>{ui}</RouterProvider>
      </SessionProvider>
    </SurfaceProvider>
  );

  return Object.assign(result, { rpcCalls });
}
