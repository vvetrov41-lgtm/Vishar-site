import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const accountHash = (channel, id) =>
  createHash('sha256').update(`vishar-provider-account:v1:${channel}:${id}`).digest('hex');

// A wrong argument name would 404 and fall back silently in production, so the
// wire arguments are checked against the SQL signatures.
const SQL = readFileSync(new URL('../supabase/migrations/20261228240000_clef_reply_context.sql', import.meta.url), 'utf8');
const parameters = (name) => {
  const start = SQL.indexOf(`create function public.${name}(`);
  return SQL.slice(start, SQL.indexOf(') returns jsonb', start)).match(/\bp_[a-z_]+/g);
};

// Test mocks name an RPC by what it does. The account-bound wrappers carry the
// same ingestion or acknowledgement, so they answer to the legacy name here.
// The wrapper-only arguments are moved out of sight of deep-equality checks;
// the fingerprint stays readable as args.accountFingerprint.
function asLegacy(name, args) {
  if (!args || !('p_account_fingerprint' in args)) return;
  const sent = Object.keys(JSON.parse(JSON.stringify(args)));
  assert.deepEqual(sent.filter((key) => !parameters(name).includes(key)), [], `${name} arguments`);
  assert.match(args.p_account_fingerprint, /^[0-9a-f]{64}$/);
  if (name === 'service_record_communication_inbound_with_account' && args.p_channel === 'whatsapp') {
    args.p_contact_wa_id = args.p_external_contact_id;
    delete args.p_external_contact_id;
    delete args.p_channel;
  }
  Object.defineProperty(args, 'accountFingerprint', { value: args.p_account_fingerprint });
  delete args.p_account_fingerprint;
}

export function legacyRpcName(name, args, channel) {
  const inboundWhatsapp = (args?.p_channel ?? channel) === 'whatsapp';
  asLegacy(name, args);
  if (name === 'service_record_communication_inbound_with_account') {
    return inboundWhatsapp
      ? 'record_whatsapp_inbound_message' : 'record_communication_inbound_message';
  }
  if (name === 'service_record_communication_echo_with_account') return 'record_communication_outbound_echo';
  if (name === 'service_record_outbox_result_with_account') {
    return channel === 'whatsapp' ? 'record_whatsapp_outbox_result' : 'record_communication_outbox_result';
  }
  return name;
}
