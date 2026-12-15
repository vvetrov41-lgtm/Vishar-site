import { refreshAccessToken, getProfile, mailboxAddresses } from './lib/google-gmail.js';
import { captureKnownGmailReplies } from './gmail-client-ai-background.js';
import { pollReviewEmailReplies } from './lib/review-email-reply.js';
import { runScheduledGmailInboundCapture } from './lib/gmail-inbound-store.js';

const GMAIL_API_ORIGIN = 'https://gmail.googleapis.com';
const CRM_ORIGIN = 'https://crm.vishartattoo.com';
const GMAIL_PUBLIC_HOST = 'gmail.vishartattoo.com';
const METADATA_CONCURRENCY = 5;
const PROVIDER_TIMEOUT_MS = 5000;
const SNAPSHOT_WINDOW_DAYS = 30;
const HISTORY_CLIENTS_PER_RUN = 3;
const HISTORY_MESSAGES_PER_CLIENT = 2;
const REPLY_ENQUIRIES_PER_RUN = 3;
const REPLY_LOOKUP_MAX_RESULTS = 500;
const REPLY_EXTRA_CALLS_PER_RUN = 2;
const OUTBOUND_EVIDENCE_PER_RUN = 50;
// Cloudflare caps subrequests per Worker invocation. Fetching metadata for
// every message of the last 30 days hit that cap on every run, so no snapshot
// was ever written. Each run now handles one mailbox (round robin) within a
// fixed budget: the newest messages, then either a few client history
// lookups or a few enquiry first-reply lookups, alternating run by run.
const SUBREQUEST_BUDGET = 45;
const METADATA_MESSAGES_PER_RUN = 20;
const RUN_INTERVAL_MS = 5 * 60 * 1000;

function budgetedFetch(fetchImpl, limit = SUBREQUEST_BUDGET) {
  let used = 0;
  const wrapped = (...args) => {
    if (used >= limit) return Promise.reject(new Error('gmail_subrequest_budget_exhausted'));
    used += 1;
    return fetchImpl(...args);
  };
  wrapped.used = () => used;
  return wrapped;
}

function uuid(value) {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

function safeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(email) && email.length <= 254 ? email : null;
}

function safeProviderId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{4,255}$/.test(value) ? value : null;
}

function safeHeader(value, max = 998) {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/[\r\n]+/g, ' ').trim();
  return normalized && normalized.length <= max ? normalized : null;
}

function bearer(request) {
  const match = /^Bearer ([A-Za-z0-9._~-]{16,8192})$/.exec(request.headers.get('authorization') || '');
  return match?.[1] || null;
}

function corsHeaders(request) {
  return request.headers.get('origin') === CRM_ORIGIN
    ? { 'access-control-allow-origin': CRM_ORIGIN, vary: 'Origin' }
    : {};
}

function json(request, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...corsHeaders(request),
    },
  });
}

function projectOrigin(env) {
  const value = String(env?.SUPABASE_URL || '').trim();
  let url;
  try { url = new URL(value); } catch { throw new Error('gmail_supabase_url_invalid'); }
  if (url.protocol !== 'https:' || !/^[a-z0-9]{20}\.supabase\.co$/.test(url.hostname)) {
    throw new Error('gmail_supabase_url_invalid');
  }
  return url.origin;
}

function secretKey(env) {
  const value = String(env?.SUPABASE_SECRET_KEY || '').trim();
  if (!value.startsWith('sb_secret_')) throw new Error('gmail_supabase_secret_unavailable');
  return value;
}

function publishableKey(env) {
  const value = String(env?.SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!value.startsWith('sb_publishable_')) throw new Error('gmail_supabase_publishable_unavailable');
  return value;
}

async function supabaseJson(url, init, fetchImpl = fetch) {
  const response = await fetchImpl(url, { ...init, redirect: 'manual' });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(response.status === 401 || response.status === 403
      ? 'gmail_snapshot_forbidden'
      : 'gmail_snapshot_backend_failed');
    error.status = response.status;
    throw error;
  }
  return body;
}

async function gmailJson(path, accessToken, fetchImpl = fetch) {
  const response = await fetchImpl(`${GMAIL_API_ORIGIN}${path}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error('gmail_provider_unavailable');
  return body;
}

function headerMap(headers) {
  const map = new Map();
  for (const header of Array.isArray(headers) ? headers : []) {
    const name = String(header?.name || '').toLowerCase();
    if (!map.has(name) && typeof header?.value === 'string') map.set(name, header.value);
  }
  return map;
}

function extractEmails(value) {
  const results = new Set();
  for (const candidate of String(value || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []) {
    const email = safeEmail(candidate);
    if (email) results.add(email);
  }
  return results;
}

function metadataCorrespondent(message, mailboxEmail) {
  const mailbox = safeEmail(mailboxEmail);
  if (!mailbox) return null;
  const headers = headerMap(message?.payload?.headers);
  const from = extractEmails(headers.get('from'));
  const to = extractEmails(headers.get('to'));
  let email = null;
  let direction = null;
  const owned = mailboxAddresses(mailbox);
  const fromOwned = [...from].some((email) => owned.has(email));
  const toOwned = [...to].some((email) => owned.has(email));
  if (toOwned && !fromOwned) {
    email = [...from].find((candidate) => !owned.has(candidate)) || null;
    direction = 'inbound';
  } else if (fromOwned && !toOwned) {
    email = [...to].find((candidate) => !owned.has(candidate)) || null;
    direction = 'outbound';
  } else if (fromOwned) {
    // Gmail may contain an outbound mailbox copy with the artist also in To.
    email = [...to].find((candidate) => !owned.has(candidate)) || null;
    direction = 'outbound';
  }
  if (!email) return null;
  const internal = Number(message?.internalDate);
  const parsedDate = Date.parse(headers.get('date') || '');
  const timestamp = Number.isFinite(internal)
    ? new Date(internal).toISOString()
    : Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : null;
  const row = {
    email,
    subject: safeHeader(headers.get('subject')) || '(no subject)',
    timestamp,
    direction,
  };
  // Only a message Gmail filed as SENT was really sent: never a draft or a
  // scheduled message that has not gone out yet.
  if (direction === 'outbound' && Array.isArray(message?.labelIds) && message.labelIds.includes('SENT')) {
    row.sent = true;
  }
  return row;
}

async function listRecentMetadata(accessToken, mailboxEmail, fetchImpl = fetch, maxMessages = METADATA_MESSAGES_PER_RUN, captureCandidates = null, scan = null, pageToken = null) {
  const query = `newer_than:${SNAPSHOT_WINDOW_DAYS}d -in:drafts -in:chats -in:spam -in:trash`;
  const params = new URLSearchParams({ maxResults: String(maxMessages), q: query });
  if (pageToken) params.set('pageToken', pageToken);
  const listing = await gmailJson(`/gmail/v1/users/me/messages?${params}`, accessToken, fetchImpl);
  const listed = Array.isArray(listing.messages) ? listing.messages : [];
  const ids = [...new Set(listed
    .map((item) => safeProviderId(item?.id))
    .filter(Boolean))].slice(0, maxMessages);
  // One page is one run's budget. The page is usable only when every listed id
  // is kept and every message is read; otherwise the page is retried, never
  // advanced past and never published as complete.
  let failedReads = 0;
  if (scan) {
    scan.ok = ids.length === listed.length;
    scan.nextPageToken = typeof listing.nextPageToken === 'string' && isPageToken(listing.nextPageToken)
      ? listing.nextPageToken : null;
    if (listing.nextPageToken && !scan.nextPageToken) scan.ok = false;
  }
  const rows = [];
  for (let offset = 0; offset < ids.length; offset += METADATA_CONCURRENCY) {
    const batch = ids.slice(offset, offset + METADATA_CONCURRENCY);
    const values = await Promise.all(batch.map(async (id) => {
      try {
        const message = await gmailJson(
          `/gmail/v1/users/me/messages/${encodeURIComponent(id)}`
            + '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date',
          accessToken,
          fetchImpl,
        );
        const row = metadataCorrespondent(message, mailboxEmail);
        // Provider IDs remain internal to this Worker. The public metadata
        // parser and persisted snapshot still contain no IDs or email bodies.
        if (row?.direction === 'inbound' && Array.isArray(captureCandidates)
            && safeProviderId(message?.id) && safeProviderId(message?.threadId)
            && row.timestamp && !['DRAFT', 'SENT', 'SPAM', 'TRASH'].some(
              label => Array.isArray(message.labelIds) && message.labelIds.includes(label))) {
          captureCandidates.push({ ...row,
            provider_message_id: message.id, provider_thread_id: message.threadId });
        }
        return row;
      } catch {
        failedReads += 1;
        return null;
      }
    }));
    rows.push(...values.filter(Boolean));
  }
  if (scan && failedReads > 0) scan.ok = false;
  return rows;
}

function isPageToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_+/=~.-]{1,512}$/.test(value);
}

// Resume point for a multi-run scan. A null generation means no enabled
// connection; a null pageToken means start from the first page.
async function resumeGmailScan(env, mailbox, fetchImpl = fetch) {
  const rows = await serviceRpc(env, 'service_resume_gmail_scan', {
    p_artist_id: mailbox.artist_id,
    p_integration_key: mailbox.integration_key,
  }, fetchImpl);
  const row = Array.isArray(rows) ? rows[0] : rows;
  return {
    generation: uuid(row?.binding_generation) ? row.binding_generation : null,
    pageToken: isPageToken(row?.page_token) ? row.page_token : null,
    exhausted: row?.exhausted === true,
    scanState: ['fresh', 'continue', 'exhausted'].includes(row?.scan_state) ? row.scan_state : 'fresh',
  };
}

// Returns one of: staged, committed, refused, overflow, expired. Anything else
// is treated as refused.
async function stageGmailScanChunk(env, mailbox, generation, expectedToken, nextPageToken, rows, scanDone, fetchImpl = fetch) {
  const payload = rows.map((row) => ({
    client_id: row.client_id,
    subject: row.subject ?? null,
    last_message_at: row.last_message_at ?? null,
    direction: row.direction ?? null,
  }));
  const status = await serviceRpc(env, 'service_stage_gmail_scan_chunk', {
    p_artist_id: mailbox.artist_id,
    p_integration_key: mailbox.integration_key,
    p_generation: generation,
    p_expected_token: expectedToken,
    p_next_page_token: nextPageToken,
    p_rows: payload,
    p_scan_done: scanDone,
  }, fetchImpl);
  return ['staged', 'committed', 'overflow', 'expired'].includes(status) ? status : 'refused';
}

async function serviceRpc(env, name, args, fetchImpl = fetch) {
  const origin = projectOrigin(env);
  return supabaseJson(`${origin}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: secretKey(env), 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(args || {}),
  }, fetchImpl);
}

// artist_integrations is not readable with the backend key (it never was, so
// a direct table read got 403 on every run); the backend RPC lists mailboxes.
async function listEnabledMailboxes(env, fetchImpl = fetch) {
  const rows = await serviceRpc(env, 'service_list_gmail_mailboxes', {}, fetchImpl);
  return (Array.isArray(rows) ? rows : []).filter((row) =>
    uuid(row?.artist_id) && typeof row?.integration_key === 'string' && safeEmail(row?.external_account_label));
}

async function matchKnownClients(env, artistId, metadata, fetchImpl = fetch) {
  const emails = [...new Set(metadata.map((row) => safeEmail(row?.email)).filter(Boolean))];
  const matched = [];
  for (let offset = 0; offset < emails.length; offset += 200) {
    const rows = await serviceRpc(env, 'service_match_gmail_clients', {
      p_artist_id: artistId,
      p_emails: emails.slice(offset, offset + 200),
    }, fetchImpl);
    if (Array.isArray(rows)) matched.push(...rows);
  }
  return matched;
}

function latestKnownRows(artistId, metadata, matched, refreshedAt) {
  const byEmail = new Map((Array.isArray(matched) ? matched : [])
    .filter((row) => uuid(row?.client_id) && safeEmail(row?.client_email))
    .map((row) => [safeEmail(row.client_email), row]));
  const latest = new Map();
  for (const item of metadata) {
    const client = byEmail.get(safeEmail(item?.email));
    if (!client) continue;
    const current = latest.get(client.client_id);
    const at = item.timestamp ? Date.parse(item.timestamp) : Number.NaN;
    const currentAt = current?.last_message_at ? Date.parse(current.last_message_at) : Number.NaN;
    if (!current || (Number.isFinite(at) && (!Number.isFinite(currentAt) || at > currentAt))) {
      latest.set(client.client_id, {
        artist_id: artistId,
        client_id: client.client_id,
        subject: item.subject,
        last_message_at: item.timestamp,
        direction: item.direction,
        refreshed_at: refreshedAt,
      });
    }
  }
  return [...latest.values()];
}

/**
 * Every sent message to a known client in this page, as time only. The
 * snapshot keeps the newest message per client; this keeps each reply, so an
 * answer followed by the client's next message is not forgotten.
 */
function outboundEvidenceRows(metadata, matched) {
  const byEmail = new Map((Array.isArray(matched) ? matched : [])
    .filter((row) => uuid(row?.client_id) && safeEmail(row?.client_email))
    .map((row) => [safeEmail(row.client_email), row.client_id]));
  const seen = new Set();
  const rows = [];
  for (const item of Array.isArray(metadata) ? metadata : []) {
    if (item?.direction !== 'outbound' || item?.sent !== true || !item.timestamp) continue;
    const clientId = byEmail.get(safeEmail(item.email));
    if (!clientId) continue;
    const key = `${clientId}|${item.timestamp}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ client_id: clientId, sent_at: item.timestamp });
  }
  return rows.slice(0, OUTBOUND_EVIDENCE_PER_RUN);
}

async function recordOutboundEvidence(env, artistId, rows, fetchImpl = fetch) {
  if (!rows.length) return 0;
  return serviceRpc(env, 'service_record_gmail_outbound_messages', {
    p_artist_id: artistId,
    p_messages: rows,
  }, fetchImpl);
}

async function persistSnapshot(env, artistId, rows, refreshedAt, fetchImpl = fetch) {
  const origin = projectOrigin(env);
  const headers = { apikey: secretKey(env), 'content-type': 'application/json', accept: 'application/json' };
  if (rows.length) {
    const upsert = new URL('/rest/v1/gmail_client_metadata_snapshots', origin);
    upsert.searchParams.set('on_conflict', 'artist_id,client_id');
    await supabaseJson(upsert, {
      method: 'POST',
      headers: { ...headers, prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(rows),
    }, fetchImpl);
  }
  // Incremental: each run upserts the newest messages and only forgets clients
  // whose last message left the 30-day window.
  const cutoff = new Date(Date.parse(refreshedAt) - SNAPSHOT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const stale = new URL('/rest/v1/gmail_client_metadata_snapshots', origin);
  stale.searchParams.set('artist_id', `eq.${artistId}`);
  stale.searchParams.set('last_message_at', `lt.${cutoff}`);
  await supabaseJson(stale, { method: 'DELETE', headers: { ...headers, prefer: 'return=minimal' } }, fetchImpl);
}

function gmailQueryAddress(email) {
  // safeEmail already rejects whitespace, quotes and angle brackets.
  return `"${email}"`;
}

/**
 * The newest message between the mailbox and one client address, as
 * direction and time only. Messages that are not strictly between the two
 * (for example the client only in Cc) do not count.
 */
function historyEvidence(message, mailboxEmail, clientEmail) {
  const mailbox = safeEmail(mailboxEmail);
  const client = safeEmail(clientEmail);
  const owned = mailboxAddresses(mailbox);
  if (!mailbox || !client || owned.has(client)) return null;
  const headers = headerMap(message?.payload?.headers);
  const from = extractEmails(headers.get('from'));
  const to = extractEmails(headers.get('to'));
  let direction = null;
  const fromOwned = [...from].some((email) => owned.has(email));
  const toOwned = [...to].some((email) => owned.has(email));
  if (from.has(client) && toOwned && !fromOwned) direction = 'inbound';
  else if (fromOwned && to.has(client) && !from.has(client)) direction = 'outbound';
  if (!direction) return null;
  const internal = Number(message?.internalDate);
  if (!Number.isFinite(internal) || internal <= 0) return null;
  return { direction, last_message_at: new Date(internal).toISOString() };
}

async function newestClientMessage(accessToken, mailboxEmail, clientEmail, fetchImpl = fetch) {
  const address = gmailQueryAddress(clientEmail);
  const params = new URLSearchParams({
    maxResults: String(HISTORY_MESSAGES_PER_CLIENT),
    q: `{from:${address} to:${address}} -in:drafts -in:chats -in:spam -in:trash`,
  });
  const listing = await gmailJson(`/gmail/v1/users/me/messages?${params}`, accessToken, fetchImpl);
  const ids = (Array.isArray(listing.messages) ? listing.messages : [])
    .map((item) => safeProviderId(item?.id))
    .filter(Boolean);
  let newest = null;
  for (const id of ids) {
    const message = await gmailJson(
      `/gmail/v1/users/me/messages/${encodeURIComponent(id)}`
        + '?format=metadata&metadataHeaders=From&metadataHeaders=To',
      accessToken,
      fetchImpl,
    );
    const evidence = historyEvidence(message, mailboxEmail, clientEmail);
    if (evidence && (!newest || evidence.last_message_at > newest.last_message_at)) newest = evidence;
  }
  return newest;
}

/**
 * The first SENT message from the mailbox to the client inside the enquiry's
 * reply window (from the enquiry until the client's next one), as a time
 * only, and whether that is certain.
 *
 * Gmail lists newest first, so the earliest message is the last id of the
 * last page; ids of every page are kept so a skipped oldest message falls
 * back to the next older one. The lookup pages through the whole window; extra pages and
 * extra message reads come from a small pool shared by the run, so a run
 * stays inside the subrequest budget. When the pool runs out before the
 * window is read, the answer is `complete: false`: the enquiry is answered,
 * but this is not its first reply time.
 */
async function firstSentAfter(accessToken, mailboxEmail, clientEmail, afterIso, fetchImpl = fetch, beforeIso = null,
  pool = { extra: REPLY_EXTRA_CALLS_PER_RUN }) {
  const none = { sentAt: null, complete: true };
  const mailbox = safeEmail(mailboxEmail);
  const client = safeEmail(clientEmail);
  const after = Date.parse(afterIso || '');
  const before = beforeIso ? Date.parse(beforeIso) : Number.NaN;
  if (!mailbox || !client || mailbox === client || !Number.isFinite(after)) return none;
  if (beforeIso && (!Number.isFinite(before) || before <= after)) return none;
  const q = `from:${gmailQueryAddress(mailbox)} to:${gmailQueryAddress(client)} after:${Math.floor(after / 1000)}`
    + (Number.isFinite(before) ? ` before:${Math.floor(before / 1000)}` : '')
    + ' -in:drafts -in:scheduled -in:chats -in:spam -in:trash';

  let ids = [];
  let pageToken = null;
  let complete = true;
  for (let page = 0; ; page += 1) {
    if (page > 0) {
      if (pool.extra < 1) { complete = false; break; }
      pool.extra -= 1;
    }
    const params = new URLSearchParams({ maxResults: String(REPLY_LOOKUP_MAX_RESULTS), q });
    if (pageToken) params.set('pageToken', pageToken);
    const listing = await gmailJson(`/gmail/v1/users/me/messages?${params}`, accessToken, fetchImpl);
    const pageIds = (Array.isArray(listing.messages) ? listing.messages : [])
      .map((item) => safeProviderId(item?.id))
      .filter(Boolean);
    ids = ids.concat(pageIds);
    pageToken = typeof listing.nextPageToken === 'string' && listing.nextPageToken ? listing.nextPageToken : null;
    if (!pageToken) break;
  }
  if (!ids.length) return none;

  // Oldest first. A message that is not strictly mailbox -> client, SENT and
  // inside the window is skipped; the first one that is, is the answer.
  for (let index = ids.length - 1, read = 0; index >= 0; index -= 1, read += 1) {
    if (read > 0) {
      if (pool.extra < 1) return { sentAt: null, complete: false };
      pool.extra -= 1;
    }
    const message = await gmailJson(
      `/gmail/v1/users/me/messages/${encodeURIComponent(ids[index])}`
        + '?format=metadata&metadataHeaders=From&metadataHeaders=To',
      accessToken,
      fetchImpl,
    );
    const evidence = historyEvidence(message, mailbox, client);
    if (evidence?.direction !== 'outbound') continue;
    if (!Array.isArray(message?.labelIds) || !message.labelIds.includes('SENT')) continue;
    const at = Date.parse(evidence.last_message_at);
    if (at < after || (Number.isFinite(before) && at >= before)) continue;
    return { sentAt: evidence.last_message_at, complete };
  }
  return { sentAt: null, complete };
}

/**
 * Recent enquiries without a complete Gmail lookup: find the artist's first
 * sent mail in each enquiry window, including mail written in Gmail itself
 * rather than from the CRM. Bounded: a few enquiries per run, a small shared
 * pool of extra calls, and a found-nothing lookup is repeated at most every
 * six hours by the database.
 */
async function backfillEnquiryReplies(env, artistId, accessToken, mailboxEmail, fetchImpl = fetch) {
  const candidates = await serviceRpc(env, 'service_list_gmail_reply_candidates', {
    p_artist_id: artistId,
    p_limit: REPLY_ENQUIRIES_PER_RUN,
  }, fetchImpl);
  const pool = { extra: REPLY_EXTRA_CALLS_PER_RUN };
  let checked = 0;
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const enquiryId = uuid(candidate?.enquiry_id);
    const clientEmail = safeEmail(candidate?.client_email);
    if (!enquiryId || !clientEmail) continue;
    try {
      const result = await firstSentAfter(
        accessToken, mailboxEmail, clientEmail, candidate?.created_at, fetchImpl, candidate?.closed_at ?? null, pool,
      );
      await serviceRpc(env, 'service_record_gmail_enquiry_reply_check', {
        p_artist_id: artistId,
        p_enquiry_id: enquiryId,
        p_first_sent_at: result.sentAt,
        p_complete: result.complete,
      }, fetchImpl);
      checked += 1;
    } catch {
      // Left unchecked; the next reply run retries this enquiry.
    }
  }
  return checked;
}

/**
 * Older Gmail history for clients with upcoming appointments, so an email-only
 * client is recognised without anyone opening the thread in the CRM. Bounded:
 * a few clients per run, each re-checked at most daily by the database.
 */
async function backfillClientHistory(env, artistId, accessToken, mailboxEmail, fetchImpl = fetch) {
  const candidates = await serviceRpc(env, 'service_list_gmail_history_candidates', {
    p_artist_id: artistId,
    p_limit: HISTORY_CLIENTS_PER_RUN,
  }, fetchImpl);
  let checked = 0;
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const clientId = uuid(candidate?.client_id);
    const clientEmail = safeEmail(candidate?.client_email);
    if (!clientId || !clientEmail) continue;
    try {
      const newest = await newestClientMessage(accessToken, mailboxEmail, clientEmail, fetchImpl);
      await serviceRpc(env, 'service_record_gmail_client_history', {
        p_artist_id: artistId,
        p_client_id: clientId,
        p_last_message_at: newest?.last_message_at ?? null,
        p_direction: newest?.direction ?? null,
      }, fetchImpl);
      checked += 1;
    } catch {
      // Left unchecked; the next run retries this client.
    }
  }
  return checked;
}

function safeRefreshCode(error) {
  const message = error instanceof Error ? error.message : '';
  if (/^[a-z][a-z0-9_]{2,63}$/.test(message)) return message;
  if (/too many subrequests/i.test(message)) return 'gmail_subrequest_limit';
  return 'gmail_metadata_refresh_failed';
}

export async function refreshGmailMetadataSnapshots(env, fetchImpl = fetch, now = Date.now()) {
  if (env?.VISHAR_ENVIRONMENT !== 'production' || env?.GMAIL_READ_ENABLED !== 'true') {
    return { skipped: true, artists: 0, refreshed: 0, failed: 0 };
  }
  const budgeted = budgetedFetch(fetchImpl);
  // The mailbox list is a Supabase read like every later step, so a transient
  // failure here is reported the same way: one failed run, never a thrown RPC.
  // Thrown, it rejected the Service Binding call and failed the whole shared
  // scheduler tick, taking every sibling task's outcome with it.
  let mailboxes;
  try {
    mailboxes = await listEnabledMailboxes(env, budgeted);
  } catch (error) {
    console.error('gmail metadata snapshot refresh failed', JSON.stringify({
      stage: 'list_mailboxes',
      code: safeRefreshCode(error),
    }));
    return { skipped: false, artists: 1, refreshed: 0, failed: 1 };
  }
  if (!mailboxes.length) return { skipped: false, artists: 0, refreshed: 0, failed: 0 };
  // One mailbox per run, in turn, so every run stays inside the budget. Each
  // mailbox alternates between client history and enquiry reply lookups.
  const slot = Math.floor(now / RUN_INTERVAL_MS);
  const mailbox = mailboxes[slot % mailboxes.length];
  const replyRun = Math.floor(slot / mailboxes.length) % 2 === 1;
  try {
    const { accessToken, stored } = await refreshAccessToken(env, mailbox.artist_id, budgeted);
    if (stored.integration_key !== mailbox.integration_key
        || stored.mailbox_email !== safeEmail(mailbox.external_account_label)) {
      throw new Error('gmail_token_binding_mismatch');
    }
    const profile = await getProfile(accessToken, budgeted);
    if (safeEmail(profile.emailAddress) !== safeEmail(mailbox.external_account_label)) {
      throw new Error('gmail_profile_binding_mismatch');
    }
    // Check up to two exact healing threads before optional enrichment consumes
    // the remaining mailbox request budget. No new send or public route.
    try {
      await pollReviewEmailReplies({ env, mailbox, accessToken, fetchImpl: budgeted, rpc: serviceRpc });
    } catch {
      // DB-first/Worker-first compatibility; a failed poll cannot make a
      // mailbox ready and must not interrupt the existing snapshot.
    }
    // The resume point and generation come from the backend before any Gmail
    // read. A reconnect or revoke rotates the generation, which refuses this
    // page's stage, so an old connection's rows can never be published.
    const resume = await resumeGmailScan(env, mailbox, budgeted);
    const captureCandidates = [];
    const scan = { ok: false, nextPageToken: null };
    // An exhausted window is reported, not re-read: no Gmail page is fetched and
    // nothing is staged until the connection is rotated by a reconnect.
    const metadata = resume.exhausted ? [] : await listRecentMetadata(
      accessToken, mailbox.external_account_label, budgeted,
      METADATA_MESSAGES_PER_RUN, captureCandidates, scan, resume.pageToken,
    );
    if (resume.exhausted) {
      console.log('gmail scan window exhausted', JSON.stringify({ state: 'exhausted' }));
    }
    const matched = metadata.length
      ? await matchKnownClients(env, mailbox.artist_id, metadata, budgeted) : [];
    const refreshedAt = new Date(now).toISOString();
    const rows = latestKnownRows(mailbox.artist_id, metadata, matched, refreshedAt);
    // Only a whole scan of the current generation is published, and only by the
    // final page. Partial pages are staged server-side and publish nothing, so
    // the snapshot and its freshness never describe an incomplete mailbox.
    if (resume.generation && scan.ok) {
      const status = await stageGmailScanChunk(
        env, mailbox, resume.generation, resume.pageToken, scan.nextPageToken, rows, !scan.nextPageToken, budgeted,
      );
      if (status !== 'staged' && status !== 'committed') {
        console.log('gmail scan not staged', JSON.stringify({ status }));
      }
    }
    // Independent backend gate selects only newly arrived known-client mail.
    // This path never invokes the legacy enquiry AI, sends a message, or changes
    // the metadata-only snapshot shown to the operator.
    try {
      const captured = await captureKnownGmailReplies({
        env, artistId: mailbox.artist_id,
        mailboxEmail: mailbox.external_account_label, accessToken,
        metadata: captureCandidates, matched, fetchImpl: budgeted,
        rpc: serviceRpc, gmailGet: gmailJson,
      });
      if (captured.recorded || captured.failed) console.log('gmail client ai capture', JSON.stringify({
        recorded: captured.recorded, failed: captured.failed, skipped: captured.skipped,
      }));
    } catch {
      // A failure in optional enrichment must never prevent Gmail metadata,
      // reply evidence or another scheduled CRM task from finishing.
      console.error('gmail client ai capture failed', JSON.stringify({ code: 'capture_unavailable' }));
    }
    if (replyRun) {
      await recordOutboundEvidence(env, mailbox.artist_id, outboundEvidenceRows(metadata, matched), budgeted);
      await backfillEnquiryReplies(
        env, mailbox.artist_id, accessToken, mailbox.external_account_label, budgeted,
      );
    } else {
      await backfillClientHistory(
        env, mailbox.artist_id, accessToken, mailbox.external_account_label, budgeted,
      );
    }
    // Opt-in, DB-first capture. Existing metadata and reply evidence retain
    // priority and the same request budget. No classifier or external transfer.
    const inboundCapture = await runScheduledGmailInboundCapture({
      env, mailbox, stored, profile, accessToken, fetchImpl: budgeted,
      rpc: (name, args) => serviceRpc(env, name, args, budgeted),
      remaining: SUBREQUEST_BUDGET - budgeted.used(),
    });
    if (inboundCapture.state !== 'disabled') {
      console.log('gmail inbound capture', JSON.stringify(inboundCapture));
      return { skipped: false, artists: 1, refreshed: 1, failed: 0, inbound_capture: inboundCapture };
    }
    return { skipped: false, artists: 1, refreshed: 1, failed: 0 };
  } catch (error) {
    console.error('gmail metadata snapshot refresh failed', JSON.stringify({
      artist_id: mailbox.artist_id,
      code: safeRefreshCode(error),
    }));
    return { skipped: false, artists: 1, refreshed: 0, failed: 1 };
  }
}

export async function handleCachedGmailDiscoveryRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  if (url.hostname !== GMAIL_PUBLIC_HOST) return null;
  const match = /^\/v1\/operator\/artists\/([0-9a-f-]{36})\/gmail\/inbox\/?$/i.exec(url.pathname);
  if (!match) return null;
  const origin = request.headers.get('origin');
  if (origin && origin !== CRM_ORIGIN) return json(request, 403, { error: 'origin_denied' });
  if (request.method === 'OPTIONS') {
    if (origin !== CRM_ORIGIN) return json(request, 403, { error: 'origin_denied' });
    return new Response(null, { status: 204, headers: {
      'access-control-allow-origin': CRM_ORIGIN,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '600',
      'cache-control': 'no-store',
      vary: 'Origin',
    } });
  }
  if (request.method !== 'GET') return json(request, 405, { error: 'method_not_allowed' });
  const token = bearer(request);
  const artistId = uuid(match[1]);
  if (!token) return json(request, 401, { error: 'authentication_required' });
  if (!artistId) return json(request, 400, { error: 'invalid_artist_id' });
  try {
    const snapshot = new URL('/rest/v1/gmail_client_metadata_snapshots', projectOrigin(env));
    snapshot.searchParams.set('select', 'client_id,subject,last_message_at,direction,refreshed_at,clients(full_name)');
    snapshot.searchParams.set('artist_id', `eq.${artistId}`);
    snapshot.searchParams.set('order', 'last_message_at.desc.nullslast');
    snapshot.searchParams.set('limit', '500');
    const rows = await supabaseJson(snapshot, {
      method: 'GET',
      headers: {
        apikey: publishableKey(env),
        authorization: `Bearer ${token}`,
        accept: 'application/json',
      },
    }, fetchImpl);
    return json(request, 200, {
      artist_id: artistId,
      clients: (Array.isArray(rows) ? rows : []).map((row) => ({
        client_id: row.client_id,
        client_name: typeof row.clients?.full_name === 'string' ? row.clients.full_name : null,
        subject: typeof row.subject === 'string' ? row.subject : '(no subject)',
        last_message_at: typeof row.last_message_at === 'string' ? row.last_message_at : null,
        direction: row.direction === 'outbound' ? 'outbound' : 'inbound',
        untrusted_content: true,
      })),
      untrusted_content: true,
    });
  } catch (error) {
    const status = Number(error?.status);
    if (status === 401) return json(request, 401, { error: 'authentication_required' });
    if (status === 403) return json(request, 403, { error: 'artist_scope_denied' });
    return json(request, 503, { error: 'gmail_metadata_snapshot_unavailable' });
  }
}

export const __testing = Object.freeze({
  METADATA_CONCURRENCY,
  PROVIDER_TIMEOUT_MS,
  SNAPSHOT_WINDOW_DAYS,
  HISTORY_CLIENTS_PER_RUN,
  HISTORY_MESSAGES_PER_CLIENT,
  REPLY_ENQUIRIES_PER_RUN,
  REPLY_LOOKUP_MAX_RESULTS,
  REPLY_EXTRA_CALLS_PER_RUN,
  OUTBOUND_EVIDENCE_PER_RUN,
  SUBREQUEST_BUDGET,
  METADATA_MESSAGES_PER_RUN,
  budgetedFetch,
  listRecentMetadata,
  persistSnapshot,
  resumeGmailScan,
  stageGmailScanChunk,
  metadataCorrespondent,
  latestKnownRows,
  listEnabledMailboxes,
  historyEvidence,
  backfillClientHistory,
  outboundEvidenceRows,
  recordOutboundEvidence,
  firstSentAfter,
  backfillEnquiryReplies,
});
