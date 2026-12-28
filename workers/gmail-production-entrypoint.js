import { WorkerEntrypoint } from 'cloudflare:workers';
import { deliverFailedBookingMail } from './lib/booking-fallback-email.js';
import gmailWorker, { drainEmailOutbox, drainLeadMagnetOutbox } from './gmail-production.js';
import { handleCompleteGmailDiscoveryRequest } from './gmail-complete-discovery-api.js';
import {
  handleCachedGmailDiscoveryRequest,
  refreshGmailMetadataSnapshots,
} from './gmail-metadata-snapshot.js';
import { handleGmailOperatorRequest } from './gmail-operator-api.js';
import { handleGmailNewSendersRequest } from './gmail-new-senders-api.js';

function safeCount(value) {
  return Number.isInteger(value) && value >= 0 && value <= 20 ? value : 0;
}

function summarizeDrain(result) {
  const rows = Array.isArray(result?.results) ? result.results : [];
  let sent = 0;
  let deduplicated = 0;
  let failed = 0;
  for (const row of rows) {
    if (row?.outcome === 'sent') sent += 1;
    else if (row?.outcome === 'deduplicated') deduplicated += 1;
    else if (['failed', 'uncertain', 'rejected'].includes(row?.outcome)) failed += 1;
  }
  const processed = safeCount(result?.processed);
  return {
    skipped: result?.skipped === true,
    processed,
    sent: Math.min(sent, processed),
    deduplicated: Math.min(deduplicated, processed),
    failed: Math.min(failed, processed),
  };
}

export default class GmailProductionEntrypoint extends WorkerEntrypoint {
  async fetch(request) {
    const newSendersResponse = await handleGmailNewSendersRequest(request, this.env);
    if (newSendersResponse) return newSendersResponse;
    // The operator discovery route is now snapshot-only. Keep the legacy live
    // handler behind it during rollout so other Gmail routes retain their exact
    // behavior while the browser stops scanning the provider on page load.
    const cachedDiscoveryResponse = await handleCachedGmailDiscoveryRequest(request, this.env);
    if (cachedDiscoveryResponse) return cachedDiscoveryResponse;
    const discoveryResponse = await handleCompleteGmailDiscoveryRequest(request, this.env);
    if (discoveryResponse) return discoveryResponse;
    const operatorResponse = await handleGmailOperatorRequest(request, this.env);
    if (operatorResponse) return operatorResponse;
    return gmailWorker.fetch(request, this.env);
  }

  async deliverFailedBooking(payload) {
    // Callable only over same-account Cloudflare Service Binding; not in fetch().
    try {
      return await deliverFailedBookingMail(this.env, payload);
    } catch (error) {
      const code = error instanceof Error && /^booking_fallback_[a-z0-9_]{2,60}$/.test(error.message)
        ? error.message : 'booking_fallback_delivery_failed';
      console.error(JSON.stringify({ event: 'booking_fallback.failed', code }));
      return { accepted: false, errorCode: code };
    }
  }

  async drainApprovedEmailOutbox() {
    const result = await drainEmailOutbox(this.env);
    return summarizeDrain(result);
  }

  async drainLeadMagnetOutbox() {
    const result = await drainLeadMagnetOutbox(this.env);
    const rows = Array.isArray(result.results) ? result.results : [];
    const processed = safeCount(result.processed);
    const sent = rows.filter(r=>r.outcome==='sent').length;
    const attention = rows.filter(r=>['uncertain','acknowledgement_unknown','retry_before_send'].includes(r.outcome)).length;
    if (attention) console.error('lead_magnet.delivery_attention', JSON.stringify({processed,attention}));
    return {skipped:result.skipped===true,processed,sent,attention};
  }

  async refreshClientMetadataSnapshot() {
    return refreshGmailMetadataSnapshots(this.env);
  }
}