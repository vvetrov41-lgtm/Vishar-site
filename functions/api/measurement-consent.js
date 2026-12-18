import { handleMeasurementConsent } from '../../lib/measurement-consent-handler.mjs';

// Pages Functions route; handler rejects non-authoritative hosts.
export function onRequest({request}) {
 return handleMeasurementConsent(request);
}
