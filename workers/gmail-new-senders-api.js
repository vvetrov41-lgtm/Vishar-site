// #1554: mail from somebody the CRM does not know yet.
//
// A mailbox may be the artist's private one as well, so only mail addressed to
// that artist's verified studio address is read. An artist without one is not
// scanned at all. Nothing here proves a forward by any other path (Bcc, or an
// envelope-only route), so such mail is left out and the CRM says so.
//
// The stored Inbox is built from known clients only, so a first enquiry by email
// never appeared anywhere. This is a live, read-only answer to "who has written
// that we cannot name?" for an operator who may manage that artist's
// communications. Nothing is stored, sent, marked or classified: an enquiry
// exists only after the operator creates it through normal manual intake.
import { getProfile, mailboxAddresses, refreshAccessToken } from './lib/google-gmail.js';
import { createGmailSupabase } from './lib/gmail-supabase.js';
import { CRM_ORIGINS } from './lib/crm-origins.js';

const GMAIL_API_ORIGIN = 'https://gmail.googleapis.com';
const PRODUCTION_SUPABASE_ORIGIN = 'https://vfjexhfdbrjmuxfdvbdx.supabase.co';
const HOST = 'gmail.vishartattoo.com';
const CAPABILITY = 'manage_communications';
const PAGE_SIZE = 25; // keeps one request inside the Worker subrequest limit
const CONCURRENCY = 5;
const WINDOW_DAYS = 30;
const PATH = /^\/v1\/operator\/artists\/([0-9a-f-]{36})\/gmail\/new-senders\/?$/i;
// Keyed by integration, so one artist's route never opens another's mailbox.
// Vladimir's is the public address on the website, forwarded into the mailbox.
const STUDIO_ROUTES = Object.freeze({ google_gmail_vladimir: 'info@vishartattoo.com' });
// Direct recipients only. Reply-To, X-Forwarded-To, Delivered-To and the like
// can be written by anyone and prove no forwarding.
const ROUTE_HEADERS = ['To', 'Cc'];
const MACHINE_LOCAL = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?)([+._-]|$)/;
const HEADERS = ['From', 'Reply-To', 'Subject', 'List-Unsubscribe', 'List-Id', 'Precedence', 'Auto-Submitted',
  ...ROUTE_HEADERS];

function json(request, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...(CRM_ORIGINS.has(request.headers.get('origin'))
        ? { 'access-control-allow-origin': request.headers.get('origin'), vary: 'Origin' } : {}),
    },
  });
}

const firstRow = (value) => (Array.isArray(value) ? value[0] : value);
const providerId = (value) => (typeof value === 'string' && /^[A-Za-z0-9_-]{4,255}$/.test(value) ? value : null);
const clean = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

// The address is the one in angle brackets when there are any: a display name
// may itself contain something that looks like a known client's address.
function parseAddress(value) {
  const text = String(value || '');
  const angled = /<([^<>]*)>\s*$/.exec(text);
  const email = (angled ? angled[1] : text).trim().toLowerCase();
  if (email.length > 254 || !/^[^@\s<>,;"]+@[^@\s<>,;"]+\.[^@\s<>,;"]+$/.test(email)) return null;
  const name = angled ? clean(text.slice(0, angled.index).replace(/^\s*"|"\s*$/g, ''), 120) : '';
  return { email, name: name || null };
}

const isMachine = (email) => MACHINE_LOCAL.test(email.split('@')[0]);

// Exact addresses only: a display name that quotes the studio address is not it.
const recipients = (value) => String(value || '').replace(/"(?:[^"\\]|\\.)*"/g, ' ').split(',')
  .map((part) => parseAddress(part)?.email).filter(Boolean);

/**
 * 'private' for mail not addressed to the studio,
 * 'own' for the studio's mail, 'automated' for bulk mail, 'unreadable' when the
 * answer cannot be trusted to say either, else the person.
 */
function classify(message, owned, route) {
  const headers = message?.payload?.headers;
  if (!Array.isArray(headers)) return { kind: 'unreadable' };
  const header = new Map();
  const reached = new Set();
  for (const item of headers) {
    const key = String(item?.name || '').toLowerCase();
    if (typeof item?.value !== 'string') continue;
    if (!header.has(key)) header.set(key, item.value);
    if (ROUTE_HEADERS.some((name) => name.toLowerCase() === key)) {
      for (const address of recipients(item.value)) reached.add(address);
    }
  }
  if (!reached.has(route)) return { kind: 'private' };
  if (!header.has('from')) return { kind: 'unreadable' };
  const from = parseAddress(header.get('from'));
  if (from && owned.has(from.email)) return { kind: 'own' };

  // A contact form writes from a no-reply address and names the person in
  // Reply-To. That person is resolved first: the form is allowed to say it is
  // automatic, though a mailing list is not.
  let sender = from && !isMachine(from.email) ? from : null;
  let viaForm = null;
  if (!sender) {
    const reply = parseAddress(header.get('reply-to'));
    if (reply && !owned.has(reply.email) && !isMachine(reply.email)) {
      sender = reply;
      viaForm = from?.email || null;
    }
  }
  const list = header.has('list-unsubscribe') || header.has('list-id');
  const auto = String(header.get('auto-submitted') || 'no').trim().toLowerCase() !== 'no'
    || /^(bulk|list|junk)$/i.test(String(header.get('precedence') || '').trim());
  if (list || (auto && !viaForm)) return { kind: 'automated' };
  if (!sender) return { kind: from ? 'automated' : 'unreadable' };

  const at = Number(message?.internalDate);
  return {
    kind: 'person',
    ...sender,
    via_form: viaForm,
    subject: clean(header.get('subject'), 200) || '(no subject)',
    received_at: Number.isFinite(at) ? new Date(at).toISOString() : null,
  };
}

// The original stays in Gmail: a search in the operator's own session opens it,
// so no body and no provider identifier passes through the CRM. A form's mail
// is not from the person, so it is found by the form's address and its second.
function originalUrl(mailboxEmail, item) {
  const second = Math.floor(Date.parse(item.received_at || '') / 1000);
  const search = !item.via_form ? `from:${item.email}`
    : `from:${item.via_form}${Number.isFinite(second) ? ` after:${second - 1} before:${second + 1}` : ''}`;
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailboxEmail)}#search/${encodeURIComponent(search)}`;
}

async function gmailGet(path, accessToken, fetchImpl) {
  const response = await fetchImpl(`${GMAIL_API_ORIGIN}${path}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}` },
    redirect: 'manual',
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error('gmail_api_error');
  return body;
}

async function listNewSenders(env, db, artistId, pageToken, fetchImpl) {
  const mailbox = firstRow(await db.backendRpc('service_resolve_gmail_mailbox', { p_artist_id: artistId }));
  if (!mailbox || mailbox.artist_id !== artistId || typeof mailbox.mailbox_email !== 'string') {
    throw new Error('gmail_target_scope_invalid');
  }
  const route = STUDIO_ROUTES[mailbox.integration_key];
  if (!route) throw new Error('gmail_studio_route_unverified');
  const { accessToken, stored } = await refreshAccessToken(env, artistId, fetchImpl);
  if (stored.integration_key !== mailbox.integration_key || stored.mailbox_email !== mailbox.mailbox_email) {
    throw new Error('gmail_token_binding_mismatch');
  }
  const profile = await getProfile(accessToken, fetchImpl);
  if (profile.emailAddress !== mailbox.mailbox_email) throw new Error('gmail_profile_binding_mismatch');

  const params = new URLSearchParams({
    maxResults: String(PAGE_SIZE),
    q: `in:inbox newer_than:${WINDOW_DAYS}d {to:${route} cc:${route}} `
      + '-category:promotions -category:social -category:forums',
  });
  if (pageToken) params.set('pageToken', pageToken);
  const listing = await gmailGet(`/gmail/v1/users/me/messages?${params}`, accessToken, fetchImpl);
  // Gmail leaves `messages` out only when it found nothing. Any other shape is
  // a failed read, never "nobody wrote".
  const listed = listing.messages === undefined && listing.resultSizeEstimate === 0 ? [] : listing.messages;
  if (!Array.isArray(listed)) throw new Error('gmail_api_error');
  const valid = listed.map((item) => providerId(item?.id));
  const ids = [...new Set(valid.filter(Boolean))].slice(0, PAGE_SIZE);

  const owned = new Set([...mailboxAddresses(mailbox.mailbox_email), route]);
  const query = `format=metadata&${HEADERS.map((name) => `metadataHeaders=${name}`).join('&')}`;
  const messages = [];
  let unread = valid.filter((id) => !id).length;
  for (let offset = 0; offset < ids.length; offset += CONCURRENCY) {
    messages.push(...await Promise.all(ids.slice(offset, offset + CONCURRENCY).map(async (id) => {
      try {
        const item = classify(await gmailGet(
          `/gmail/v1/users/me/messages/${encodeURIComponent(id)}?${query}`, accessToken, fetchImpl,
        ), owned, route);
        if (item.kind === 'unreadable') unread += 1;
        return item;
      } catch {
        unread += 1;
        return null;
      }
    })));
  }
  if (unread > 0 && !messages.some((item) => item && item.kind !== 'unreadable')) {
    throw new Error('gmail_api_error');
  }

  const people = messages.filter((item) => item?.kind === 'person');
  const emails = [...new Set(people.map((item) => item.email))];
  const matched = emails.length
    ? await db.backendRpc('service_match_gmail_clients', { p_artist_id: artistId, p_emails: emails })
    : [];
  if (!Array.isArray(matched)) throw new Error('gmail_match_invalid');
  const known = new Set(matched.map((row) => String(row?.client_email || '').toLowerCase()));

  const senders = new Map();
  for (const item of people) {
    if (known.has(item.email)) continue;
    const current = senders.get(item.email);
    const newer = !current || String(item.received_at || '') > String(current.received_at || '');
    senders.set(item.email, {
      email: item.email,
      name: (newer ? item.name : current.name) || current?.name || item.name,
      subject: newer ? item.subject : current.subject,
      received_at: newer ? item.received_at : current.received_at,
      message_count: (current?.message_count || 0) + 1,
      original_url: newer ? originalUrl(mailbox.mailbox_email, item) : current.original_url,
      untrusted_content: true,
    });
  }
  return {
    artist_id: artistId,
    senders: [...senders.values()],
    scanned: ids.length,
    automated_hidden: messages.filter((item) => item?.kind === 'automated').length,
    unread,
    next_page_token: typeof listing.nextPageToken === 'string' ? listing.nextPageToken : null,
    untrusted_content: true,
  };
}

export async function handleGmailNewSendersRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  const match = url.hostname === HOST ? PATH.exec(url.pathname) : null;
  if (!match) return null;
  const origin = request.headers.get('origin');
  if (origin && !CRM_ORIGINS.has(origin)) return json(request, 403, { error: 'origin_denied' });
  if (request.method === 'OPTIONS') {
    if (!CRM_ORIGINS.has(origin)) return json(request, 403, { error: 'origin_denied' });
    return new Response(null, { status: 204, headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '600',
      'cache-control': 'no-store',
      vary: 'Origin',
    } });
  }
  // Off until GMAIL_NEW_SENDERS_ENABLED is set to "true" through a reviewed release.
  if (env?.VISHAR_ENVIRONMENT !== 'production' || env?.SUPABASE_URL !== PRODUCTION_SUPABASE_ORIGIN
    || env?.GMAIL_READ_ENABLED !== 'true' || env?.GMAIL_NEW_SENDERS_ENABLED !== 'true') {
    return json(request, 404, { error: 'not_found' });
  }
  if (env.GMAIL_RATE_LIMIT?.limit) {
    const address = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limited = await env.GMAIL_RATE_LIMIT.limit({ key: `operator:${address}` });
    if (limited?.success === false) return json(request, 429, { error: 'rate_limited' });
  }
  if (request.method !== 'GET') return json(request, 405, { error: 'method_not_allowed' });
  const token = /^Bearer ([A-Za-z0-9._~-]{16,8192})$/.exec(request.headers.get('authorization') || '')?.[1];
  if (!token) return json(request, 401, { error: 'authentication_required' });
  const artistId = match[1].toLowerCase();
  for (const key of url.searchParams.keys()) {
    if (key !== 'page_token') return json(request, 400, { error: 'unexpected_field', field: key });
  }
  const pageToken = url.searchParams.get('page_token');
  if (pageToken !== null && !/^[A-Za-z0-9_-]{1,200}$/.test(pageToken)) {
    return json(request, 400, { error: 'invalid_page_token' });
  }

  try {
    const db = createGmailSupabase(env, fetchImpl);
    const capabilities = await db.userRpc('list_capabilities', { p_artist_id: artistId }, token);
    if (!Array.isArray(capabilities)
      || !capabilities.some((row) => row?.artist_id === artistId && row?.capability === CAPABILITY)) {
      return json(request, 403, { error: 'artist_scope_denied' });
    }
    return json(request, 200, await listNewSenders(env, db, artistId, pageToken, fetchImpl));
  } catch (error) {
    // Codes only: nothing about a sender or a message is ever logged.
    const reason = error instanceof Error ? error.message : '';
    if (reason === 'gmail_operator_token_invalid' || reason === 'gmail_operator_unauthorized') {
      return json(request, 401, { error: 'authentication_required' });
    }
    if (reason === 'gmail_studio_route_unverified') return json(request, 409, { error: 'studio_route_unverified' });
    if (/scope|forbidden|binding_mismatch/.test(reason)) return json(request, 403, { error: 'artist_scope_denied' });
    if (reason === 'gmail_refresh_token_missing' || reason === 'gmail_refresh_token_revoked') {
      return json(request, 409, { error: 'gmail_reconnect_required' });
    }
    return json(request, 502, { error: 'gmail_provider_unavailable' });
  }
}
