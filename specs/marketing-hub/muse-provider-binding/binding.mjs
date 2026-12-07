// Offline admission boundary. Input must come only from trusted server
// authentication and registry adapters, never from the observation payload.
const deny = () => ({ ok: false, code: 'not-authorized' });
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}$/.test(value);
const time = value => Number.isSafeInteger(value) && value > 0;
const provider = 'muse';

export function resolveMuseWriteBinding({ principal, grants, nowMs } = {}) {
  if (principal?.authenticated !== true || principal.provider !== provider
      || !id(principal.credentialId) || !time(nowMs)
      || !Array.isArray(grants) || grants.length < 1 || grants.length > 32) return deny();
  // Duplicate matches are ambiguous even if only one appears active.
  const matches = grants.filter(grant => grant?.credentialId === principal.credentialId);
  if (matches.length !== 1) return deny();
  const grant = matches[0];
  if (grant.provider !== provider || grant.enabled !== true || grant.revoked !== false
      || grant.authorization !== 'owner-approved' || grant.right !== 'm08:write'
      || !time(grant.notBeforeMs) || !time(grant.expiresMs)
      || nowMs < grant.notBeforeMs || nowMs >= grant.expiresMs
      || !id(grant.artistRef) || !id(grant.accountRef)
      || typeof grant.policy !== 'object' || !grant.policy || Array.isArray(grant.policy)
      || grant.policy.account_ref !== grant.accountRef) return deny();

  // The downstream batch validator owns validation of all metric/time fields.
  // Copy the trusted registry policy without aliasing a mutable store record.
  try {
    return { ok: true, scope: { provider, artist_ref: grant.artistRef, account_ref: grant.accountRef },
      policy: structuredClone(grant.policy) };
  } catch {
    return deny();
  }
}
