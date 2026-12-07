// Backend-only store adapter. No public route or credentials in this module.
import { runGmailInboundCapture } from './gmail-inbound-capture.js';

export function createGmailInboundStore(rpc) {
  if(typeof rpc !== 'function') throw new TypeError('gmail_inbound_rpc_missing');
  return {
    claim: scope => rpc('service_claim_muse_gmail_page',{
      p_artist:scope.artist_id,p_integration_key:scope.integration_key,p_mailbox_email:scope.mailbox_email,
    }),
    commit: p => rpc('service_finish_muse_gmail_page',{
      p_binding:p.binding_id,p_revision:p.revision,p_epoch:p.lease_epoch,
      p_cursor:p.expected.start,p_page:p.expected.page,p_next_cursor:p.next.start,
      p_next_page:p.next.page,p_refs:p.candidates,
    }),
    reportGap: p => rpc('service_record_muse_gmail_gap',{
      p_binding:p.binding_id,p_revision:p.revision,p_epoch:p.lease_epoch,
      p_cursor:p.expected.start,p_page:p.expected.page,
    }),
  };
}

export async function runScheduledGmailInboundCapture({env,mailbox,stored,profile,accessToken,fetchImpl,rpc,remaining,now=Date.now()}) {
  if(env?.VISHAR_ENVIRONMENT!=='production'||env?.GMAIL_READ_ENABLED!=='true'||env?.GMAIL_INBOUND_CAPTURE_ENABLED!=='true')
    return {state:'disabled'};
  // Claim + one provider page + commit OR gap. Do not steal the existing
  // metadata/reply budget. Deferred is not a statement that the queue is empty.
  if(!Number.isInteger(remaining)||remaining<3) return {state:'review_required',reason:'budget_deferred'};
  try {
    return await runGmailInboundCapture({enabled:true,mailbox,stored,profile,accessToken,fetchImpl,
      store:createGmailInboundStore(rpc),now});
  } catch { return {state:'review_required',reason:'capture_unavailable'}; }
}
