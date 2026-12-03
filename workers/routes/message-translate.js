// Operator-only translation for the CRM Messages screens.
//
// The browser names a conversation or a client it can see and sends the text
// it is showing. Before any text reaches a model, the operator's own session
// must read that record under row level security: a token that cannot see the
// conversation or client gets 403 and nothing is translated. Nothing is
// stored, queued or sent here.
import { runModelTask } from '../lib/ai/router.js';
import { MAX_MESSAGE_TRANSLATION_CHARS, messageTranslationTask } from '../lib/ai/message-translation.js';

const PATH = '/crm/message-translate';
const CRM_ORIGINS = new Set(['https://crm.vishartattoo.com', 'https://app.vishartattoo.com']);
const TOKEN_RE = /^[A-Za-z0-9._~-]{32,8192}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PAYLOAD = 16_000;
const TARGETS = new Set(['ru', 'en']);

function headers(request) {
  const origin = request.headers.get('Origin');
  return {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(CRM_ORIGINS.has(origin) ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Max-Age': '300',
      Vary: 'Origin',
    } : {}),
  };
}
const respond = (request, status, data) => Response.json(data, { status, headers: headers(request) });

export function isMessageTranslatePath(request) {
  try { return new URL(request.url).pathname === PATH; }
  catch { return false; }
}

function parseBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body).sort().join(',');
  if (keys !== 'conversation_id,target,text' && keys !== 'client_id,target,text') return null;
  if (!TARGETS.has(body.target) || typeof body.text !== 'string') return null;
  const scope = 'conversation_id' in body
    ? { table: 'communication_conversations', id: body.conversation_id }
    : { table: 'clients', id: body.client_id };
  if (!UUID_RE.test(scope.id || '')) return null;
  return { scope, target: body.target, text: body.text.trim() };
}

export async function handleMessageTranslate(request, env, deps = {}) {
  if (env.MESSAGE_TRANSLATION_ENABLED !== 'true') return respond(request, 404, { error: 'not_found' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers(request) });
  if (request.method !== 'POST') return respond(request, 405, { error: 'method_not_allowed' });
  if (!CRM_ORIGINS.has(request.headers.get('Origin'))) return respond(request, 403, { error: 'origin_denied' });
  if (!String(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json'))
    return respond(request, 415, { error: 'invalid_content_type' });
  const token = (request.headers.get('Authorization') || '').match(/^Bearer (.+)$/)?.[1];
  if (!TOKEN_RE.test(token || '')) return respond(request, 401, { error: 'authentication_required' });
  let parsed;
  try {
    const raw = await request.text();
    if (raw.length > MAX_PAYLOAD) return respond(request, 413, { error: 'text_too_long' });
    parsed = parseBody(JSON.parse(raw));
  } catch { return respond(request, 400, { error: 'invalid_json' }); }
  if (!parsed) return respond(request, 400, { error: 'invalid_request' });
  if (!parsed.text) return respond(request, 422, { error: 'nothing_to_translate' });
  if (parsed.text.length > MAX_MESSAGE_TRANSLATION_CHARS) return respond(request, 413, { error: 'text_too_long' });

  const base = String(env.SUPABASE_URL || '');
  const publishable = String(env.SUPABASE_PUBLISHABLE_KEY || '');
  let origin;
  try {
    const url = new URL(base);
    if (url.protocol !== 'https:' || !/^[a-z0-9]{20}\.supabase\.co$/.test(url.hostname)
      || url.pathname !== '/' || url.search || url.hash) throw new Error('bad_host');
    origin = url.origin;
  } catch { return respond(request, 503, { error: 'translation_unavailable' }); }
  if (!publishable.startsWith('sb_publishable_')) return respond(request, 503, { error: 'translation_unavailable' });

  // Authorisation: the operator's own token must see exactly this record.
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(
      `${origin}/rest/v1/${parsed.scope.table}?id=eq.${parsed.scope.id}&select=id`,
      {
        method: 'GET', redirect: 'manual',
        headers: { apikey: publishable, authorization: 'Bearer ' + token, accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      },
    );
    if (res.status === 401 || res.status === 403) return respond(request, 403, { error: 'access_denied' });
    if (!res.ok) return respond(request, 503, { error: 'translation_unavailable' });
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== parsed.scope.id)
      return respond(request, 403, { error: 'access_denied' });
  } catch { return respond(request, 503, { error: 'translation_unavailable' }); }

  const task = messageTranslationTask(parsed.target, parsed.text);
  let routed;
  try {
    routed = await (deps.runTask ?? runModelTask)(
      env, 'enquiry_translation', { system: task.system, input: task.input },
      { validateJson: (json) => (task.validate(json) ? true : 'translation_contract') },
    );
  } catch { return respond(request, 503, { error: 'translation_unavailable' }); }
  const translation = routed?.ok ? task.validate(routed.json) : null;
  if (!translation) return respond(request, 503, { error: 'translation_unavailable' });
  return respond(request, 200, { ok: true, translation });
}
