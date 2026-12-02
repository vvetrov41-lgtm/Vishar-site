import { McpPluginActionError } from './mcp-plugin-actions.js';

const uuid = { type: 'string', format: 'uuid' };
const filters = {
  from: { type: 'string', format: 'date-time', description: 'Inclusive start, including time zone.' },
  to: { type: 'string', format: 'date-time', description: 'Exclusive end, including time zone.' },
  guide_id: uuid,
  source: { type: 'string', maxLength: 160 },
  campaign: { type: 'string', maxLength: 160 },
};

const views = [
  ['crm_get_marketing_overview', 'overview', 'Read counts of guide requests, recipients, subscribers, emails sent and PDF issues for the active artist.', filters, []],
  ['crm_list_lead_magnets', 'guides', 'List guides and follow-up sequence availability for the active artist.', {}, []],
  ['crm_get_lead_magnet_statistics', 'guide', 'Read request, recipient and delivery statistics for one guide from crm_list_lead_magnets.', filters, ['guide_id']],
  ['crm_list_marketing_contacts', 'contacts', 'List up to 25 guide recipients or subscribers for the active artist. Requires permission to view clients.', {
    ...filters, offset: { type: 'integer', minimum: 0, maximum: 100000 },
  }, []],
  ['crm_get_marketing_contact', 'contact', 'Read the guide, consent and email history of a contact returned by crm_list_marketing_contacts. Requires permission to view clients.', {
    ...filters, contact_id: uuid,
  }, ['contact_id']],
  ['crm_get_email_sequence_status', 'sequence', 'Read guide email sequence status for the active artist. Sent means accepted by the sender.', filters, []],
  ['crm_get_marketing_attribution', 'attribution', 'Read consented campaign and source counts for the active artist. Missing spend or booking data is unavailable.', filters, []],
];

const tools = views.map(([name, view, description, properties, required]) => ({
  view,
  definition: {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    securitySchemes: [{type: 'oauth2', scopes: ['email']}],
  },
}));

export function marketingMcpTools(env) {
  return env?.MCP_MARKETING_READS_ENABLED === 'true' ? tools : [];
}

export async function callMarketingMcpTool(entry, args, token, env, fetchImpl) {
  const body = {
    p_view: entry.view, p_since: args.from ?? null, p_until: args.to ?? null,
    p_magnet_id: args.guide_id ?? null, p_source: args.source ?? null, p_campaign: args.campaign ?? null,
    p_contact_id: args.contact_id ?? null, p_offset: args.offset ?? 0,
  };
  try {
    const result = await fetchImpl(env.SUPABASE_URL + '/rest/v1/rpc/gpt_get_marketing_hub', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: {
        authorization: 'Bearer ' + token, apikey: env.SUPABASE_PUBLISHABLE_KEY,
        accept: 'application/json', 'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (result.status === 403) throw new McpPluginActionError('permission_denied', 'Marketing access denied.', 403);
    if (result.status === 400) throw new McpPluginActionError('invalid_argument', 'The marketing filters are invalid or an artist needs to be selected.', 400);
    if (!result.ok) throw new Error('upstream');
    const value = await result.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_response');
    return value;
  } catch (error) {
    if (error instanceof McpPluginActionError) throw error;
    throw new McpPluginActionError('marketing_unavailable', 'Marketing data is temporarily unavailable.', 503);
  }
}
