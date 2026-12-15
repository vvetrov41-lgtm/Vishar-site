// The daily triage list.
//
// The Dashboard answered three of the eight questions an operator has when they
// open the CRM in the morning, and its visual anchor was three enquiry counters.
// A counter is not work: it tells you a number and then makes you go somewhere
// else to act on it.
//
// This module turns the records the operator can already read into a list of
// things that need them, each one carrying who it is about and where it is
// dealt with. It is deliberately not an analytics surface: nothing here counts
// anything the operator cannot act on.
//
// Pure, and given `now` explicitly, so the ordering rules are tested directly.

import type { Appointment } from './appointment-api';
import type { AttentionAcknowledgement, AttentionItemRef } from './attention-api';
import { conversationNeedsReply, type ConversationSummary } from './communications-api';
import { clientEmailThreadKey, emailThreadRouteKey, threadNeedsOperator, type EmailThread } from './email-threads';
import { isActionableConversation } from './inbox-items';
import type { MonzoReconciliationCandidate } from './payment-api';
import { integrationHealth, type IntegrationStatus } from './integration-health';
import { enquiryHeadline } from './enquiry-summary';
import type { Enquiry, FollowUp, Project } from './types';

export type TodayItemKind =
  | 'reschedule_requested'
  | 'reply'
  | 'email_send_failed'
  | 'email_draft_to_approve'
  | 'payment_to_confirm'
  | 'unconfirmed_appointment'
  | 'deposit_outstanding'
  | 'new_enquiry'
  | 'overdue_follow_up'
  | 'integration_failure'
  | 'integration_attention'
  // Only the server pulse produces these (Phase 4): they need the
  // deterministic attention layer, which the browser cannot compute.
  | 'conflict'
  | 'unmatched_inbound'
  | 'client_follow_up_due'
  | 'client_cold'
  // A visit whose actual result the artist has not confirmed yet.
  | 'visit_outcome'
  // An open project whose last session left work to do, nothing booked next.
  | 'next_session_missing';

/**
 * Client-originated work first: those are the items where the delay is visible
 * to someone outside the studio. Then money that has already arrived, then
 * commitments that are not yet firm, then triage, then the system talking about
 * itself.
 */
const KIND_ORDER: TodayItemKind[] = [
  'reschedule_requested',
  'reply',
  // A send that failed is a message the client is still waiting for and does
  // not know is stuck, so it ranks with the other client-visible delays. A
  // draft nobody approved is the same delay one step earlier.
  'email_send_failed',
  'email_draft_to_approve',
  'payment_to_confirm',
  'unconfirmed_appointment',
  'deposit_outstanding',
  'new_enquiry',
  'overdue_follow_up',
  'integration_failure',
  'integration_attention',
];

export interface TodayItem {
  key: string;
  kind: TodayItemKind;
  artistId?: string;
  clientId?: string | null;
  enquiryId?: string | null;
  /** Where the item is dealt with. Null only when nothing can be opened. */
  href: string | null;
  /** Who it is about, when the record knows. */
  subject: string | null;
  /** The time the row is anchored to, for display and ordering. */
  at: string | null;
  /** One extra fact the row renders: a channel, an amount, a due label. */
  detail: string | null;
  urgent: boolean;
  /** Present only where acknowledging this exact observed version is safe. */
  acknowledgement: AttentionItemRef | null;
  /** Server pulse only: the rule code that put this row here. */
  reason?: string;
  /** Server pulse only: an open AI next action, shown as a labelled suggestion. */
  aiSuggestion?: { id: string; action_type: string; reason: string | null } | null;
  /** Server pulse only, waiting-on-client rows: the studio's last message. */
  silence?: SilenceContext | null;
}

/** The studio message a waiting-on-client row is about. */
export interface SilenceContext {
  conversation_id: string | null;
  /** whatsapp, instagram or email. */
  channel: string | null;
  message_type: string | null;
  /** The first characters of a text message or an email subject. */
  preview: string | null;
  /** The client reacted after it, without writing back. */
  client_reacted: boolean;
}

/** Rows about a client the studio is waiting on, rather than one waiting on the studio. */
export const WAITING_ON_CLIENT_KINDS: TodayItemKind[] = ['client_follow_up_due', 'client_cold'];

export interface TodaySnapshot {
  needsYou: TodayItem[];
  /** Appointments starting today, in the operator's own timezone. */
  today: Appointment[];
  /** The next seven days after today. */
  ahead: Appointment[];
}

/** One known client waiting on an emailed reply. */
export interface GmailAwaitingReply {
  artist_id: string;
  client_id: string;
  client_name: string | null;
  subject: string;
  last_message_at: string | null;
  direction: 'inbound' | 'outbound';
}

export interface TodayInput {
  now: Date;
  appointments: Appointment[];
  enquiries: Enquiry[];
  projects: Project[];
  followUps: FollowUp[];
  conversations: ConversationSummary[];
  /** Grouped email threads, so drafts and failed sends stop being invisible. */
  emailThreads: EmailThread[];
  /**
   * Known clients whose newest Gmail message is inbound, discovered from the
   * mailbox rather than from anything the CRM stored.
   *
   * Stored email cannot contribute a "they replied" row - the CRM keeps no
   * inbound mail - so without this a client the studio knows could write in and
   * Today would stay silent. Discovery has already resolved each of these to a
   * CRM client server-side; an unknown sender never reaches this list.
   */
  gmailAwaitingReply: GmailAwaitingReply[];
  acknowledgements: AttentionAcknowledgement[];
  reconciliationCandidates: MonzoReconciliationCandidate[];
  failedJobCount: number;
  /**
   * Server-authorised integration status (list_integration_status). Only rows
   * that integrationHealth() classes as needs_attention become Today items, so
   * a revoked grant stays visible whatever the cached last success says, and an
   * intentionally disabled integration stays silent.
   */
  integrationStatuses?: IntegrationStatus[];
  /** When set, only that artist's own integrations, plus workspace-owned ones, appear. */
  artistId?: string | null;
  /** Resolves a client id to a name, so no row is identified by a uuid. */
  clientName: (clientId: string) => string | null;
}

const LIVE_STATUSES = new Set(['draft', 'proposed', 'confirmed']);

function time(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? Number.NaN : parsed;
}

function startOfDay(date: Date, dayOffset = 0): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + dayOffset).getTime();
}

/**
 * Today rows for integrations that need the operator to act. Shared by the
 * browser fallback and the server-pulse path, so both show a revoked grant the
 * same way and neither merges it into the failed-delivery row.
 */
/**
 * Latest observation time of one integration status: the newer of its last
 * error and last success. NaN when neither is a usable timestamp.
 */
function observedAt(status: IntegrationStatus): number {
  const error = Date.parse(status.last_error_at ?? '');
  const success = Date.parse(status.last_success_at ?? '');
  const values = [error, success].filter((value) => Number.isFinite(value));
  return values.length ? Math.max(...values) : Number.NaN;
}

/**
 * Pick one status per integration_id from rows already allowed for this
 * artist. Two rows are comparable only when both observation times are known:
 * the later one wins, so a cached healthy row cannot hide a newer failure.
 * Otherwise (equal, unknown or missing times) an attention row beats a healthy
 * one, so nothing is cleared by guesswork. Any remaining tie keeps the first
 * occurrence, which keeps the result deterministic.
 */
function latestObservation(rows: IntegrationStatus[]): IntegrationStatus {
  let best = rows[0];
  for (const candidate of rows.slice(1)) {
    const bestAt = observedAt(best);
    const candidateAt = observedAt(candidate);
    if (Number.isFinite(bestAt) && Number.isFinite(candidateAt) && candidateAt !== bestAt) {
      if (candidateAt > bestAt) best = candidate;
      continue;
    }
    if (integrationHealth(candidate) === 'needs_attention' && integrationHealth(best) !== 'needs_attention') {
      best = candidate;
    }
  }
  return best;
}

export function integrationAttentionItems(
  statuses: IntegrationStatus[],
  artistId?: string | null,
): TodayItem[] {
  // Master and owner filter first; only rows this artist may see are compared.
  const allowed = statuses.filter((status) =>
    !(artistId && status.owner_kind === 'artist' && status.owner_id !== artistId));
  const groups = new Map<string, IntegrationStatus[]>();
  for (const status of allowed) {
    const group = groups.get(status.integration_id);
    if (group) group.push(status); else groups.set(status.integration_id, [status]);
  }
  const items: TodayItem[] = [];
  for (const rows of groups.values()) {
    const status = latestObservation(rows);
    if (integrationHealth(status) !== 'needs_attention') continue;
    items.push({
      key: `integration-attention-${status.integration_id}`,
      kind: 'integration_attention',
      href: '/integrations',
      subject: status.display_label ?? status.provider,
      at: status.last_error_at,
      detail: null,
      urgent: false,
      acknowledgement: null,
    });
  }
  return items;
}

export function summariseToday(input: TodayInput): TodaySnapshot {
  const nowMs = input.now.getTime();
  const dayStart = startOfDay(input.now);
  // Use civil midnights: a local day may be 23 or 25 hours.
  const dayEnd = startOfDay(input.now, 1);
  const aheadEnd = startOfDay(input.now, 8);

  const live = input.appointments.filter(
    (appointment) => appointment.cancelled_at === null && LIVE_STATUSES.has(appointment.status)
  );
  const byStart = (left: Appointment, right: Appointment) => time(left.start_at) - time(right.start_at);

  const today = live
    .filter((appointment) => {
      const start = time(appointment.start_at);
      return start >= dayStart && start < dayEnd;
    })
    .sort(byStart);

  const ahead = live
    .filter((appointment) => {
      const start = time(appointment.start_at);
      return start >= dayEnd && start < aheadEnd;
    })
    .sort(byStart);

  const items: TodayItem[] = [];

  // A client asking to move a booked time is the one item that gets worse the
  // longer it sits: the slot stays held and the client stays uncertain.
  for (const appointment of live) {
    if (appointment.client_response !== 'reschedule_requested') continue;
    if (time(appointment.start_at) < nowMs) continue;
    items.push({
      key: `reschedule-${appointment.id}`,
      kind: 'reschedule_requested',
      href: `/appointments/${appointment.id}`,
      subject: input.clientName(appointment.client_id),
      at: appointment.start_at,
      detail: null,
      urgent: true,
      acknowledgement: null,
    });
  }

  // Needing a reply, not being unread: opening a thread marks it read, so an
  // unread-only rule dropped conversations the operator had looked at and not
  // answered while the client carried on waiting.
  for (const conversation of input.conversations) {
    // A message from somebody the CRM cannot name is not triage: it belongs to
    // the Inbox's own unmatched view, where deciding who they are is the work.
    if (!isActionableConversation(conversation)) continue;
    if (!conversationNeedsReply(conversation)) continue;
    items.push({
      key: `reply-${conversation.id}`,
      kind: 'reply',
      artistId: conversation.artist_id,
      clientId: conversation.client_id,
      enquiryId: conversation.enquiry_id,
      href: `/inbox/${conversation.id}`,
      subject: conversation.client_name
        ?? conversation.external_display_label
        ?? conversation.external_username,
      at: conversation.last_inbound_at ?? conversation.last_message_at,
      detail: conversation.channel,
      urgent: true,
      acknowledgement: conversation.last_inbound_at ? {
        artistId: conversation.artist_id,
        kind: 'conversation_reply',
        entityId: conversation.id,
        observedAt: conversation.last_inbound_at,
      } : null,
    });
  }

  // A known client who emailed and has not been answered. This is the same
  // "they spoke last" debt the messaging channels carry, arriving through the
  // only route email has for it.
  for (const waiting of input.gmailAwaitingReply) {
    if (waiting.direction !== 'inbound') continue;
    items.push({
      key: `gmail-${waiting.artist_id}-${waiting.client_id}`,
      kind: 'reply',
      artistId: waiting.artist_id,
      clientId: waiting.client_id,
      href: `/inbox/email/${clientEmailThreadKey(waiting.client_id, waiting.artist_id)}`,
      subject: waiting.client_name ?? input.clientName(waiting.client_id),
      at: waiting.last_message_at,
      detail: waiting.subject,
      urgent: true,
      acknowledgement: waiting.last_message_at ? {
        artistId: waiting.artist_id,
        kind: 'gmail_reply',
        entityId: waiting.client_id,
        observedAt: waiting.last_message_at,
      } : null,
    });
  }

  // Email the CRM drafted or failed to deliver. The CRM stores no inbound
  // mail, so email cannot contribute a "they replied" row; what it can
  // contribute is work that is genuinely stuck on this side.
  for (const thread of input.emailThreads) {
    if (!isActionableConversation(thread)) continue;
    if (!threadNeedsOperator(thread)) continue;
    items.push({
      key: `email-${thread.artist_id}-${thread.key}`,
      kind: thread.state === 'send_failed' ? 'email_send_failed' : 'email_draft_to_approve',
      artistId: thread.artist_id,
      clientId: thread.client_id,
      enquiryId: thread.enquiry_id,
      href: `/inbox/email/${emailThreadRouteKey(thread)}`,
      subject: (thread.client_id ? input.clientName(thread.client_id) : null) ?? thread.to_email,
      at: thread.last_activity_at,
      detail: thread.subject,
      urgent: true,
      acknowledgement: null,
    });
  }

  // Money that has already landed and only needs agreeing with. The server has
  // done the matching; this exists so the operator is told, rather than having
  // to go and look.
  for (const candidate of input.reconciliationCandidates) {
    if (candidate.confirmed) continue;
    const request = candidate.matched_payment_request ?? candidate.suggested_payment_request;
    if (!request) continue;
    items.push({
      key: `payment-${candidate.id}`,
      kind: 'payment_to_confirm',
      href: '/payments',
      subject: request.client_name,
      at: candidate.occurred_at,
      detail: `${candidate.amount} ${candidate.currency}`,
      urgent: false,
      acknowledgement: null,
    });
  }

  // A proposed appointment appears on no worklist today, so it is remembered
  // only by whoever created it.
  for (const appointment of live) {
    if (appointment.status !== 'proposed' && appointment.status !== 'draft') continue;
    if (time(appointment.start_at) < nowMs) continue;
    items.push({
      key: `unconfirmed-${appointment.id}`,
      kind: 'unconfirmed_appointment',
      href: `/appointments/${appointment.id}`,
      subject: input.clientName(appointment.client_id),
      at: appointment.start_at,
      detail: null,
      urgent: false,
      acknowledgement: null,
    });
  }

  // A booked session whose project deposit is still outstanding. Reported once
  // per project, anchored to the soonest session it affects.
  const bookedProjects = new Map<string, Appointment>();
  for (const appointment of live) {
    if (!appointment.project_id) continue;
    if (time(appointment.start_at) < nowMs) continue;
    const existing = bookedProjects.get(appointment.project_id);
    if (!existing || time(appointment.start_at) < time(existing.start_at)) {
      bookedProjects.set(appointment.project_id, appointment);
    }
  }
  for (const project of input.projects) {
    const appointment = bookedProjects.get(project.id);
    if (!appointment) continue;
    if (project.deposit_status === 'paid' || project.deposit_status === 'not_required') continue;
    // A requested deposit is a normal waiting state until the booked session
    // enters the same seven-day horizon the operator already sees below. It
    // should not make a November booking look urgent in September. Refunded or
    // forfeited deposits are exceptional and remain visible immediately.
    if (project.deposit_status === 'requested' && time(appointment.start_at) >= aheadEnd) continue;
    items.push({
      key: `deposit-${project.id}`,
      kind: 'deposit_outstanding',
      href: `/projects/${project.id}`,
      subject: input.clientName(project.client_id),
      at: appointment.start_at,
      detail: project.deposit_status,
      urgent: false,
      acknowledgement: {
        artistId: project.artist_id,
        kind: 'deposit_outstanding',
        entityId: project.id,
        observedAt: project.updated_at,
      },
    });
  }

  for (const enquiry of input.enquiries) {
    if (enquiry.status !== 'new') continue;
    if (enquiryAlreadyEngaged(enquiry, input)) continue;
    items.push({
      key: `enquiry-${enquiry.id}`,
      kind: 'new_enquiry',
      href: `/enquiries/${enquiry.id}`,
      subject: input.clientName(enquiry.client_id),
      at: enquiry.created_at,
      detail: enquiryHeadline(enquiry),
      urgent: false,
      acknowledgement: {
        artistId: enquiry.artist_id,
        kind: 'new_enquiry',
        entityId: enquiry.id,
        observedAt: enquiry.created_at,
      },
    });
  }

  for (const followUp of input.followUps) {
    if (followUp.status !== 'open') continue;
    if (time(followUp.due_at) >= nowMs) continue;
    items.push({
      key: `follow-up-${followUp.id}`,
      kind: 'overdue_follow_up',
      href: followUpTarget(followUp),
      subject: followUp.subject,
      at: followUp.due_at,
      detail: null,
      urgent: false,
      acknowledgement: null,
    });
  }

  // Integration failures are grouped into one row. The detail belongs on the
  // integrations screen; what belongs here is that something needs looking at.
  if (input.failedJobCount > 0) {
    items.push({
      key: 'integration-failures',
      kind: 'integration_failure',
      href: '/integrations',
      subject: null,
      at: null,
      detail: String(input.failedJobCount),
      urgent: false,
      acknowledgement: null,
    });
  }

  items.push(...integrationAttentionItems(input.integrationStatuses ?? [], input.artistId));

  items.sort((left, right) => {
    const kindDelta = KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind);
    if (kindDelta !== 0) return kindDelta;
    const leftAt = time(left.at);
    const rightAt = time(right.at);
    if (Number.isNaN(leftAt) && Number.isNaN(rightAt)) return 0;
    if (Number.isNaN(leftAt)) return 1;
    if (Number.isNaN(rightAt)) return -1;
    return leftAt - rightAt;
  });

  return {
    needsYou: items.filter((item) => !isAcknowledged(item, input.acknowledgements)),
    today,
    ahead,
  };
}

function atOrAfter(value: string | null | undefined, baseline: string): boolean {
  const valueTime = time(value);
  const baselineTime = time(baseline);
  return Number.isFinite(valueTime) && Number.isFinite(baselineTime) && valueTime >= baselineTime;
}

/**
 * Once this exact enquiry has produced a real conversation, outbound email,
 * project or appointment, "New enquiry" is duplicate work. The newer item
 * carries the actual next action. Machine-only paused drafts do not count as
 * engagement, otherwise an invisible AI draft could silently clear a lead.
 */
function enquiryAlreadyEngaged(enquiry: Enquiry, input: TodayInput): boolean {
  if (input.projects.some((project) => project.enquiry_id === enquiry.id)) return true;
  if (input.appointments.some((appointment) => appointment.enquiry_id === enquiry.id)) return true;
  if (input.conversations.some((conversation) => (
    conversation.artist_id === enquiry.artist_id
      && (conversation.enquiry_id === enquiry.id || conversation.client_id === enquiry.client_id)
      && atOrAfter(conversation.last_message_at, enquiry.created_at)
  ))) return true;
  if (input.gmailAwaitingReply.some((message) => (
    message.artist_id === enquiry.artist_id && message.client_id === enquiry.client_id && atOrAfter(message.last_message_at, enquiry.created_at)
  ))) return true;
  return input.emailThreads.some((thread) => (
    thread.artist_id === enquiry.artist_id
      && (thread.enquiry_id === enquiry.id || thread.client_id === enquiry.client_id)
      && atOrAfter(thread.last_activity_at, enquiry.created_at)
      && thread.messages.some((message) => (
        message.created_by_kind === 'human'
          || ['approved', 'queued', 'sent', 'failed'].includes(message.status)
      ))
  ));
}

function isAcknowledged(item: TodayItem, acknowledgements: AttentionAcknowledgement[]): boolean {
  const target = item.acknowledgement;
  if (!target) return false;
  const acknowledgement = acknowledgements.find((entry) => (
    entry.artist_id === target.artistId
      && entry.item_kind === target.kind
      && entry.entity_id === target.entityId
  ));
  return Boolean(
    acknowledgement
      && time(acknowledgement.observed_at) >= time(target.observedAt)
  );
}

function followUpTarget(followUp: FollowUp): string | null {
  if (followUp.enquiry_id) return `/enquiries/${followUp.enquiry_id}`;
  if (followUp.project_id) return `/projects/${followUp.project_id}`;
  if (followUp.client_id) return `/clients/${followUp.client_id}`;
  return null;
}
