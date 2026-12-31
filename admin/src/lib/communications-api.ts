// Communications inbox client.
//
// Every conversation, message and operator action is reached through the
// artist-scoped RPCs and the row level security on the neutral core. Nothing
// here asserts an artist, a provider account or a recipient: the browser names
// a conversation, and the database resolves everything else from it.

import { apiMessage, ApiError, type CrmClient } from './api';

export type CommunicationChannel = 'whatsapp' | 'instagram';
export type CommunicationDirection = 'inbound' | 'outbound';
export type CommunicationOrigin = 'contact' | 'crm' | 'provider_app' | 'automation';
export type CommunicationStatus =
  | 'received' | 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
export type CommunicationLinkState = 'unmatched' | 'linked';
export type CommunicationConversationState = 'open' | 'archived';

export interface ConversationSummary {
  id: string;
  artist_id: string;
  channel: CommunicationChannel;
  link_state: CommunicationLinkState;
  state: CommunicationConversationState;
  client_id: string | null;
  client_name: string | null;
  enquiry_id: string | null;
  external_username: string | null;
  external_display_label: string | null;
  last_message_at: string | null;
  last_inbound_at: string | null;
  operator_read_at: string | null;
  has_unread: boolean;
  latest_preview: string | null;
  latest_direction: CommunicationDirection | null;
  latest_message_type: string | null;
  /**
   * The server's answer (crm_private.conversation_awaiting_reply_since): the
   * newest actionable client message the studio has not answered, ignoring
   * reactions, edits, revokes and unsupported events. Absent on rows from an
   * older projection.
   */
  awaiting_reply_since?: string | null;
  needs_reply?: boolean;
  not_crm_at?: string | null;
  handled_outside_crm_at?: string | null;
}

/** What the conversation screen needs to offer the operator states. */
export interface ConversationAttention {
  conversation_id: string;
  artist_id: string;
  awaiting_reply_since: string | null;
  not_crm_at: string | null;
  handled_outside_crm_at: string | null;
  needs_reply: boolean;
  /**
   * The AI verdict on this conversation's latest client message, only while
   * nothing it read has changed. Display only. Absent before the migration.
   */
  ai_reply_state?: 'reply_required' | 'no_reply_needed' | null;
  /** The message the verdict is about, its text, and the context revision. */
  ai_reply_message_id?: string | null;
  ai_reply_message_body?: string | null;
  ai_reply_revision?: string | null;
}

export interface ConversationDetail {
  id: string;
  artist_id: string;
  channel: CommunicationChannel;
  link_state: CommunicationLinkState;
  state: CommunicationConversationState;
  client_id: string | null;
  enquiry_id: string | null;
  external_username: string | null;
  external_display_label: string | null;
  last_message_at: string | null;
  /** Read boundary: inbound after operator_read_at is unread. Optional for older fixtures. */
  last_inbound_at?: string | null;
  operator_read_at?: string | null;
}

/**
 * A client's own conversations, whatever channel they arrived on.
 *
 * The inbox RPC is keyset-paginated across every conversation the operator can
 * reach, which answers "who is waiting?" but not "what has this client said?".
 * Reading the conversation rows for one client directly is the same row level
 * security boundary the RPC enforces (`can_access_artist`), scoped by client
 * instead of by page, so the client workspace needs no new database surface.
 */
export interface ClientConversation {
  id: string;
  artist_id: string;
  channel: CommunicationChannel;
  link_state: CommunicationLinkState;
  state: CommunicationConversationState;
  client_id: string | null;
  enquiry_id: string | null;
  external_username: string | null;
  external_display_label: string | null;
  last_message_at: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  operator_read_at: string | null;
}

export interface TransferProofSummary {
  classification: 'receipt' | 'reference' | 'uncertain';
  evidence_status: 'sender_submitted' | 'verified_received' | 'rejected';
  match_status: 'auto_matched' | 'needs_manual_match' | 'manually_matched' | 'not_applicable';
  extracted_amount: number | null;
  extracted_currency: string | null;
  extracted_transfer_date: string | null;
  payment_request_id: string | null;
  recipient_evidence?: 'unverified' | 'awaiting_bank' | 'studio_account_matched';
}

export interface ProjectTransferProofRow extends TransferProofSummary {
  id: string;
  artist_id?: string;
  client_id: string | null;
  media_path: string;
  source_channel: 'whatsapp' | 'instagram' | 'email';
  created_at: string;
}

export interface OpenDepositOption {
  id: string;
  amount: number;
  currency: string;
  project_id: string | null;
  created_at: string | null;
  expires_at: string | null;
}

export interface ConversationMessage {
  id: string;
  direction: CommunicationDirection;
  origin: CommunicationOrigin;
  status: CommunicationStatus;
  message_type: string;
  body: string | null;
  attachments: { type: string }[];
  created_at: string;
  error_code: string | null;
  /** Private `communication-media` object of a stored client photo or voice note. */
  media_path?: string | null;
  /** not_ingested | pending | stored | unavailable */
  media_state?: string | null;
  /** Optional transfer-proof classification metadata (never raw OCR or bank details). */
  transfer_proof?: TransferProofSummary | null;
  /** Non-financial image category; safe for all artist roles. */
  image_category?: 'unknown' | 'reference' | 'transfer_proof' | null;
}

export const MESSAGE_MEDIA_BUCKET = 'communication-media';
const MESSAGE_MEDIA_PATH = /^artists\/[0-9a-f-]{36}\/messages\/[0-9a-f-]{36}\.(jpg|png|webp|ogg|m4a|mp3|aac|amr|wav)$/;
// A signed URL lives five minutes; the screen reuses it for four, so a
// scrolled-back photo does not re-mint and an open one never shows a dead link.
const MEDIA_URL_SECONDS = 300;
const MEDIA_URL_REUSE_MS = 240_000;

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The inbox renders provider-shaped values, so every row is checked before it
 * is trusted enough to put on screen. A malformed row is a bug worth surfacing,
 * not something to render half of.
 */
function assertConversations(value: unknown): ConversationSummary[] {
  if (!Array.isArray(value)) throw new ApiError(apiMessage('Could not load the inbox.'));
  return value.map((row: any) => {
    if (
      !row
      || typeof row !== 'object'
      || !UUID.test(row.id ?? '')
      || !UUID.test(row.artist_id ?? '')
      || (row.channel !== 'whatsapp' && row.channel !== 'instagram')
      || (row.link_state !== 'linked' && row.link_state !== 'unmatched')
      || (row.state !== 'open' && row.state !== 'archived')
      || typeof row.has_unread !== 'boolean'
    ) {
      throw new ApiError(apiMessage('Could not load the inbox.'));
    }
    return row as ConversationSummary;
  });
}

/**
 * "Who is waiting on me?"
 *
 * Unread and needing a reply are different questions, and the inbox only
 * answered the first. Opening a conversation marks it read, so a thread the
 * operator looked at and did not answer stopped being unread while the client
 * carried on waiting. Needing a reply means the client spoke last, whatever
 * anyone has read.
 *
 * The two overloads exist because the two reads carry different evidence for
 * the same fact: the inbox projection knows the direction of the newest
 * message, and a conversation row knows when each side last spoke.
 */
export type LinkSuggestion =
  | { status: 'none' | 'ambiguous' | 'linked' }
  | { status: 'suggested'; client_id: string; client_name: string | null; match: 'phone' | 'instagram' };

export function conversationNeedsReply(
  conversation: Pick<ConversationSummary, 'state' | 'latest_direction' | 'needs_reply'>,
): boolean {
  if (typeof conversation.needs_reply === 'boolean') return conversation.needs_reply;
  return conversation.state === 'open' && conversation.latest_direction === 'inbound';
}

export function clientConversationNeedsReply(
  conversation: Pick<ClientConversation, 'state' | 'last_inbound_at' | 'last_outbound_at'>,
): boolean {
  if (conversation.state !== 'open') return false;
  const inbound = conversation.last_inbound_at ? Date.parse(conversation.last_inbound_at) : Number.NaN;
  if (Number.isNaN(inbound)) return false;
  const outbound = conversation.last_outbound_at ? Date.parse(conversation.last_outbound_at) : Number.NaN;
  return Number.isNaN(outbound) || outbound < inbound;
}

/**
 * A participant label the operator can recognise.
 *
 * A linked conversation shows the client. An unmatched one shows the provider
 * handle when the connector has learned it, and otherwise says plainly that
 * the sender is unknown rather than showing a raw provider identifier.
 */
export function participantLabel(
  conversation: Pick<
    ConversationSummary,
    'client_name' | 'external_username' | 'external_display_label' | 'channel'
  >,
  unknownLabel: string,
): string {
  if (conversation.client_name) return conversation.client_name;
  if (conversation.external_display_label) return conversation.external_display_label;
  if (conversation.external_username) {
    return conversation.channel === 'instagram'
      ? `@${conversation.external_username}`
      : conversation.external_username;
  }
  return unknownLabel;
}

export function createCommunicationsApi(client: CrmClient) {
  let potentialUnavailable = false;
  // Per signed-in client: a URL minted for one operator never reaches another.
  const mediaUrlCache = new Map<string, { url: string; at: number }>();
  return {
    /**
     * A short-lived signed URL for one stored client image or voice note. Only a path of the
     * shape the database accepts is signed; storage RLS decides who may read
     * it. The URL is cached in memory only, never stored or logged.
     */
    async messageMediaUrl(path: string, fresh = false): Promise<string | null> {
      if (!MESSAGE_MEDIA_PATH.test(path)) return null;
      const cached = mediaUrlCache.get(path);
      if (!fresh && cached && Date.now() - cached.at < MEDIA_URL_REUSE_MS) return cached.url;
      const result = await client.storage.from(MESSAGE_MEDIA_BUCKET).createSignedUrl(path, MEDIA_URL_SECONDS);
      if (result.error || !result.data?.signedUrl) {
        mediaUrlCache.delete(path);
        return null;
      }
      mediaUrlCache.set(path, { url: result.data.signedUrl, at: Date.now() });
      return result.data.signedUrl;
    },

    // Scoped, provisional counts. Errors are not empty queue evidence.
    async getInboundReviewSnapshot(artistId: string): Promise<unknown> {
      const result = await client.rpc('get_muse_inbound_review_snapshot', { p_artist_id: artistId });
      if (result.error) throw new ApiError(apiMessage('Could not load the inbox.'), result.error);
      return result.data;
    },

    // Candidate paged RPC; do not enable the mounted panel before its migration.
    async getInboundReviewPage(artistId: string, channel: 'gmail' | 'whatsapp' | 'instagram', after: string | null): Promise<unknown> {
      const result = await client.rpc('get_muse_inbound_review_snapshot', {
        p_artist_id: artistId, p_channel: channel, p_after: after,
      });
      if (result.error) throw new ApiError(apiMessage('Could not load the inbox.'), result.error);
      return result.data;
    },

    async listConversations(filter: {
      channel?: CommunicationChannel;
      linkState?: CommunicationLinkState;
      limit?: number;
      before?: string;
      needsReply?: boolean;
    } = {}): Promise<ConversationSummary[]> {
      const result = await client.rpc('list_communication_conversations', {
        p_channel: filter.channel ?? null,
        p_link_state: filter.linkState ?? null,
        p_limit: filter.limit ?? 30,
        p_before: filter.before ?? null,
        p_needs_reply: filter.needsReply ?? null,
      });
      if (result.error) throw new ApiError(apiMessage('Could not load the inbox.'), result.error);
      return assertConversations(result.data ?? []);
    },

    /**
     * Which of these unmatched conversations the server can prove are a first
     * greeting or a studio-location question. Only a label: without the
     * projection, or on any error, nothing is marked and the list stays as is.
     */
    async listPotentialEnquiries(artistId: string, conversationIds: string[]): Promise<Set<string>> {
      const asked = new Set(conversationIds.slice(0, 100));
      if (potentialUnavailable || asked.size === 0) return new Set();
      const result = await client.rpc('list_unmatched_potential_enquiries', {
        p_artist_id: artistId,
        p_conversation_ids: [...asked],
      });
      // An older database has no such function: stop asking for this session.
      if ((result.error as { code?: string } | null)?.code === 'PGRST202') potentialUnavailable = true;
      if (result.error || !Array.isArray(result.data)) return new Set();
      return new Set((result.data as { conversation_id?: unknown; reason?: unknown }[])
        .filter((row) => typeof row?.conversation_id === 'string' && asked.has(row.conversation_id)
          && (row.reason === 'first_contact_greeting' || row.reason === 'first_contact_location'))
        .map((row) => row.conversation_id as string));
    },

    async getConversation(conversationId: string): Promise<ConversationDetail | null> {
      const result = await client
        .from('communication_conversations')
        .select(
          'id, artist_id, channel, link_state, state, client_id, enquiry_id, '
          + 'external_username, external_display_label, last_message_at, '
          + 'last_inbound_at, operator_read_at',
        )
        .eq('id', conversationId)
        .maybeSingle();
      if (result.error) throw new ApiError(apiMessage('Could not load that conversation.'), result.error);
      return (result.data as ConversationDetail | null) ?? null;
    },

    /**
     * Conversations belonging to one client, newest activity first.
     *
     * Bounded deliberately: a client workspace shows recent threads, not an
     * archive. Rows carry no message body — the preview is fetched per thread
     * only where one is actually rendered.
     */
    async listConversationsForClient(clientId: string, limit = 10, artistId?: string): Promise<ClientConversation[]> {
      const query = client
        .from('communication_conversations')
        .select(
          'id, artist_id, channel, link_state, state, client_id, enquiry_id, '
          + 'external_username, external_display_label, last_message_at, '
          + 'last_inbound_at, last_outbound_at, operator_read_at',
        )
        .eq('client_id', clientId);
      // An enquiry is artist-owned even when a client is shared. Scope the
      // query before limiting the rows so another artist cannot crowd it out.
      if (artistId) query.eq('artist_id', artistId);
      // DESC defaults to nulls first in PostgreSQL. Empty threads must not
      // fill a bounded page ahead of conversations with actual activity.
      const result = await query.order('last_message_at', { ascending: false, nullsFirst: false }).limit(limit);
      if (result.error) throw new ApiError(apiMessage('Could not load that client\'s conversations.'), result.error);
      return (result.data ?? []) as ClientConversation[];
    },

    /**
     * The newest page of one conversation, returned oldest-first for display.
     *
     * Ordered newest-first on the server so a long conversation (production
     * has threads of 2,000 messages) opens on its latest messages rather than
     * its first hundred. `before` pages backwards with the (created_at, id)
     * index, so "load earlier" never re-reads what is already on screen.
     */
    async listMessages(
      conversationId: string,
      limit = 60,
      before?: { created_at: string; id: string },
    ): Promise<ConversationMessage[]> {
      let query = client
        .from('communication_messages')
        .select('id, direction, origin, status, message_type, body, attachments, created_at, error_code, media_path, media_state, image_category')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit);
      if (before) {
        // Exact keyset on (created_at, id): rows sharing the boundary timestamp
        // are neither skipped nor repeated. Both values are validated first,
        // because they are interpolated into a PostgREST filter.
        // The stored value is used verbatim (microsecond precision): a value
        // rounded to milliseconds could skip rows inside the same millisecond.
        const at = before.created_at;
        if (!UUID.test(before.id) || !TIMESTAMP.test(at)) {
          throw new ApiError(apiMessage('Could not load those messages.'));
        }
        query = query.or(`created_at.lt."${at}",and(created_at.eq."${at}",id.lt.${before.id})`);
      }
      const result = await query;
      if (result.error) throw new ApiError(apiMessage('Could not load those messages.'), result.error);
      const rows = (result.data ?? []) as ConversationMessage[];
      const imageIds = rows
        .filter((row) => row.message_type === 'image' && row.direction === 'inbound' && row.media_state === 'stored')
        .map((row) => row.id)
        .filter((id) => UUID.test(id));
      if (imageIds.length > 0) {
        try {
          const proofResult = await client
            .from('communication_transfer_proofs')
            .select('communication_message_id, classification, evidence_status, match_status, extracted_amount, extracted_currency, extracted_transfer_date, payment_request_id, recipient_evidence')
            .in('communication_message_id', imageIds);
          if (!proofResult.error && Array.isArray(proofResult.data) && proofResult.data.length > 0) {
            const byMessageId = new Map<string, TransferProofSummary>();
            for (const item of proofResult.data as (TransferProofSummary & { communication_message_id?: string })[]) {
              if (typeof item.communication_message_id === 'string') {
                byMessageId.set(item.communication_message_id, {
                  classification: item.classification,
                  evidence_status: item.evidence_status,
                  match_status: item.match_status,
                  extracted_amount: item.extracted_amount,
                  extracted_currency: item.extracted_currency,
                  extracted_transfer_date: item.extracted_transfer_date,
                  payment_request_id: item.payment_request_id,
                  recipient_evidence: item.recipient_evidence,
                });
              }
            }
            return rows.map((row) => {
              const proof = byMessageId.get(row.id);
              return proof ? { ...row, transfer_proof: proof } : row;
            }).sort(compareMessages);
          }
        } catch {
          // Non-finance roles must still see conversation photos and references.
        }
      }
      return [...rows].sort(compareMessages);
    },

    /**
     * Transfer proofs attached to one project. Enforced by database RLS
     * (`can_view_artist_finance`); returns an empty list if unavailable/denied.
     */
    async listProjectTransferProofs(projectId: string): Promise<ProjectTransferProofRow[]> {
      if (!UUID.test(projectId)) return [];
      const result = await client
        .from('communication_transfer_proofs')
        .select('id, artist_id, client_id, media_path, source_channel, created_at, classification, evidence_status, match_status, extracted_amount, extracted_currency, extracted_transfer_date, payment_request_id, recipient_evidence')
        .eq('project_id', projectId)
        .eq('classification', 'receipt')
        .order('created_at', { ascending: false })
        .limit(50);
      if (result.error || !Array.isArray(result.data)) return [];
      return result.data as ProjectTransferProofRow[];
    },

    async listConversationTransferProofs(conversationId: string): Promise<ProjectTransferProofRow[]> {
      if (!UUID.test(conversationId)) return [];
      const result = await client
        .from('communication_transfer_proofs')
        .select('id, artist_id, client_id, media_path, source_channel, created_at, classification, evidence_status, match_status, extracted_amount, extracted_currency, extracted_transfer_date, payment_request_id, recipient_evidence')
        .eq('conversation_id', conversationId)
        .eq('classification', 'receipt')
        .order('created_at', { ascending: false })
        .limit(50);
      if (result.error || !Array.isArray(result.data)) return [];
      return result.data as ProjectTransferProofRow[];
    },

    async listOpenDepositRequestsForClient(clientId: string, artistId?: string): Promise<OpenDepositOption[]> {
      if (!UUID.test(clientId)) return [];
      let query = client
        .from('payment_requests')
        .select('id, amount, currency, project_id, created_at, expires_at')
        .eq('client_id', clientId)
        .eq('purpose', 'deposit')
        .eq('status', 'pending');
      if (artistId && UUID.test(artistId)) query = query.eq('artist_id', artistId);
      const result = await query.order('created_at', { ascending: false }).limit(20);
      if (result.error || !Array.isArray(result.data)) return [];
      const nowMs = Date.now();
      return (result.data as OpenDepositOption[]).filter((row) => !row.expires_at || Date.parse(row.expires_at) > nowMs);
    },

    async assignTransferProofPaymentRequest(proofId: string, paymentRequestId: string, note?: string | null) {
      const result = await client.rpc('assign_transfer_proof_payment_request', {
        p_proof_id: proofId,
        p_payment_request_id: paymentRequestId,
        p_note: note ?? null,
      });
      if (result.error) throw new ApiError(apiMessage('Could not link that deposit.'), result.error);
      return result.data;
    },

    async unlinkTransferProofPaymentRequest(proofId: string, note?: string | null) {
      const result = await client.rpc('unlink_transfer_proof_payment_request', {
        p_proof_id: proofId,
        p_note: note ?? null,
      });
      if (result.error) throw new ApiError(apiMessage('Could not unlink that transfer proof.'), result.error);
      return result.data;
    },

    async rejectTransferProof(proofId: string, note?: string | null) {
      const result = await client.rpc('reject_transfer_proof', {
        p_proof_id: proofId,
        p_note: note ?? null,
      });
      if (result.error) throw new ApiError(apiMessage('Could not reject that transfer proof.'), result.error);
      return result.data;
    },

    /**
     * Provider-reported state of the newest outbound message for each listed
     * conversation, in one bounded read. Only conversations whose newest
     * message is outbound are asked about, so the first outbound row found is
     * that newest message. A conversation the read does not reach simply shows
     * no tick, never an invented one.
     */
    async listLatestOutboundStatuses(conversationIds: string[]): Promise<Map<string, CommunicationStatus>> {
      const ids = [...new Set(conversationIds)].filter((id) => UUID.test(id)).slice(0, 100);
      const statuses = new Map<string, CommunicationStatus>();
      if (ids.length === 0) return statuses;
      const result = await client
        .from('communication_messages')
        .select('conversation_id, status, created_at')
        .in('conversation_id', ids)
        .eq('direction', 'outbound')
        .order('created_at', { ascending: false })
        .limit(Math.min(400, ids.length * 4));
      if (result.error) return statuses;
      for (const row of (result.data ?? []) as { conversation_id?: string; status?: CommunicationStatus }[]) {
        if (typeof row.conversation_id === 'string' && row.status && !statuses.has(row.conversation_id)) {
          statuses.set(row.conversation_id, row.status);
        }
      }
      return statuses;
    },

    async sendReply(conversationId: string, body: string, requestId: string) {
      const result = await client.rpc('queue_communication_message', {
        p_conversation_id: conversationId,
        p_body: body,
        p_request_id: requestId,
      });
      if (result.error) throw new ApiError(apiMessage('Could not queue that reply.'), result.error);
      return result.data;
    },

    async getConversationAttention(conversationId: string): Promise<ConversationAttention | null> {
      const result = await client.rpc('get_conversation_attention', {
        p_conversation_id: conversationId,
      });
      if (result.error) return null;
      return (result.data as ConversationAttention | null) ?? null;
    },

    /** Personal, not CRM work. Reversible; hides nothing once a client is linked. */
    async setNotCrm(conversationId: string, notCrm: boolean) {
      const result = await client.rpc('set_conversation_not_crm', {
        p_conversation_id: conversationId,
        p_not_crm: notCrm,
      });
      if (result.error) throw new ApiError(apiMessage('Could not update that conversation.'), result.error);
      return result.data;
    },

    /**
     * Handled outside the CRM: the Today acknowledgement for the exact client
     * message the operator saw. A newer real message is not covered.
     */
    async setHandledOutsideCrm(attention: ConversationAttention, handled: boolean) {
      const result = handled
        ? await client.rpc('acknowledge_attention_item', {
          p_artist_id: attention.artist_id,
          p_item_kind: 'conversation_reply',
          p_entity_id: attention.conversation_id,
          p_observed_at: attention.awaiting_reply_since,
        })
        : await client.rpc('clear_attention_acknowledgement', {
          p_artist_id: attention.artist_id,
          p_item_kind: 'conversation_reply',
          p_entity_id: attention.conversation_id,
        });
      if (result.error) throw new ApiError(apiMessage('Could not update that conversation.'), result.error);
      return result.data;
    },

    async markRead(conversationId: string) {
      const result = await client.rpc('mark_communication_conversation_read', {
        p_conversation_id: conversationId,
      });
      if (result.error) throw new ApiError(apiMessage('Could not update that conversation.'), result.error);
      return result.data;
    },

    async setState(conversationId: string, state: CommunicationConversationState) {
      const result = await client.rpc('set_communication_conversation_state', {
        p_conversation_id: conversationId,
        p_state: state,
      });
      if (result.error) throw new ApiError(apiMessage('Could not update that conversation.'), result.error);
      return result.data;
    },

    /**
     * The one known client whose phone or Instagram handle exactly matches
     * this unknown sender, when there is exactly one. Read-only: accepting it
     * is an ordinary linkClient call.
     */
    async getLinkSuggestion(conversationId: string): Promise<LinkSuggestion> {
      const result = await client.rpc('get_conversation_link_suggestion', {
        p_conversation_id: conversationId,
      });
      if (result.error) return { status: 'none' };
      const data = result.data as Partial<LinkSuggestion> | null;
      if (data?.status === 'suggested' && typeof data.client_id === 'string') {
        return {
          status: 'suggested',
          client_id: data.client_id,
          client_name: typeof data.client_name === 'string' ? data.client_name : null,
          match: data.match === 'instagram' ? 'instagram' : 'phone',
        };
      }
      return { status: data?.status === 'ambiguous' ? 'ambiguous' : 'none' };
    },

    async linkClient(conversationId: string, clientId: string) {
      const result = await client.rpc('link_communication_conversation_client', {
        p_conversation_id: conversationId,
        p_client_id: clientId,
      });
      if (result.error) throw new ApiError(apiMessage('Could not link that client.'), result.error);
      return result.data;
    },

    async createClient(conversationId: string, details: {
      fullName: string;
      email?: string;
      phone?: string;
      instagram?: string;
      privacyAcknowledged?: boolean;
    }): Promise<{ client_id: string; conversation_id: string; link_state: 'linked' }> {
      const result = await client.rpc('create_client_from_communication', {
        p_conversation_id: conversationId,
        p_full_name: details.fullName,
        p_email: details.email || null,
        p_phone: details.phone || null,
        p_instagram: details.instagram || null,
        p_privacy_acknowledged: details.privacyAcknowledged === true,
      });
      if (result.error) {
        const code = (result.error as { code?: string }).code;
        const message = String((result.error as { message?: string }).message ?? '');
        if (code === '23505') {
          throw new ApiError(apiMessage('A client with this email or phone already exists. Link that client to the conversation instead.'), result.error);
        }
        if (code === '22023' && message.includes('email')) {
          throw new ApiError(apiMessage('That email address is not valid.'), result.error);
        }
        throw new ApiError(apiMessage('Could not create that client.'), result.error);
      }
      const data = result.data as { client_id?: unknown } | null;
      if (!data || typeof data.client_id !== 'string') {
        throw new ApiError(apiMessage('Could not create that client.'));
      }
      return data as { client_id: string; conversation_id: string; link_state: 'linked' };
    },

    async createEnquiry(conversationId: string, payload: {
      idempotencyKey: string;
      client: Record<string, unknown>;
      enquiry: Record<string, unknown>;
      privacyAcknowledged: boolean;
    }) {
      const result = await client.rpc('create_enquiry_from_communication', {
        p_conversation_id: conversationId,
        p_idempotency_key: payload.idempotencyKey,
        p_client: payload.client,
        p_enquiry: payload.enquiry,
        p_privacy_acknowledged: payload.privacyAcknowledged,
      });
      if (result.error) throw new ApiError(apiMessage('Could not create that enquiry.'), result.error);
      return result.data;
    },
  };
}

export type CommunicationsApi = ReturnType<typeof createCommunicationsApi>;

/**
 * Chronological order of messages exactly as the server keys them: (created_at,
 * id). Postgres keeps microseconds, which Date.parse drops, so the fraction is
 * compared as digits; otherwise two messages in one millisecond would fall back
 * to id order and the paging cursor (the oldest row) could stop moving.
 */
export function compareMessages(
  a: { created_at: string; id: string },
  b: { created_at: string; id: string },
): number {
  const [aSeconds, aFraction] = timeParts(a.created_at);
  const [bSeconds, bFraction] = timeParts(b.created_at);
  if (aSeconds !== bSeconds) return aSeconds - bSeconds;
  if (aFraction !== bFraction) return aFraction < bFraction ? -1 : 1;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

function timeParts(value: string): [number, string] {
  const match = /^(.*?T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$/.exec(value);
  if (!match) return [Date.parse(value) || 0, ''];
  const seconds = Date.parse(`${match[1]}${match[3] || 'Z'}`);
  return [Number.isFinite(seconds) ? seconds : 0, (match[2] ?? '').padEnd(9, '0')];
}
