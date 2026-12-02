// Server-managed isolated test context. No normal Pixel or token fallback.
export const ISOLATED_META_DIAGNOSTIC_DATASET = '2246231750105085';
export function validDiagnosticProviderContext(env, currentMs, run) {
  const expiry=Date.parse(env?.META_DIAGNOSTIC_VERIFIED_TEST_EXPIRES_AT ?? '');
  const dataset=env?.META_DIAGNOSTIC_ISOLATED_DATASET_ID;
  const code=env?.META_DIAGNOSTIC_VERIFIED_TEST_CODE;
  return Number.isFinite(currentMs)
    && env?.META_BOOKING_DIAGNOSTICS_ENABLED==='true'
    && env?.META_DIAGNOSTIC_PROVIDER_SEND_ENABLED==='true'
    && dataset===ISOLATED_META_DIAGNOSTIC_DATASET
    && env.META_DIAGNOSTIC_VERIFIED_TEST_DATASET_ID===dataset
    && typeof code==='string' && /^TEST[0-9]{1,20}$/.test(code)
    && Number.isFinite(expiry) && expiry>currentMs+10000 && expiry<=currentMs+900000
    && typeof env.META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN==='string'
    && !!env.META_DIAGNOSTIC_ISOLATED_ACCESS_TOKEN.trim()
    && (run===undefined || (run?.datasetId===dataset && run?.testEventCode===code));
}
