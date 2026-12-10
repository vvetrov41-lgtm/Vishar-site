// Offline admission boundary. Input must come only from trusted server
// authentication and registry adapters, never from the observation payload.
const deny = () => ({ ok: false, code: 'not-authorized' });
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}$/.test(value);
const time = value => Number.isSafeInteger(value) && value > 0;
const provider = 'muse';
const options = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function resolveBinding(input) {
  if (!options(input)) return deny();
  const { principal, grants, nowMs } = input;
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
      policy: structuredClone(grant.policy), expiresAt: grant.expiresMs, bindingEpoch: grant.bindingEpoch, providerAccountId: grant.providerAccountId };
  } catch {
    return deny();
  }
}

// Public offline proof without storage details.
export function resolveMuseWriteBinding(input) {
 const result = resolveBinding(input);
 if (!result.ok) return result;
 const {expiresAt, bindingEpoch, providerAccountId, ...binding} = result;
 return binding;
}

// Optional synthetic bridge to the #1539 adapter contract. accountMappings
// must be the trusted server registry's scoped pairs, not request data.
export function resolveMuseAdmissionSnapshot(value) {
 if (!options(value)) return null;
 const {accountMappings, ownership, ...input} = value;
 const binding = resolveBinding(input);
 if (!binding.ok || !Array.isArray(accountMappings)||accountMappings.length<1||accountMappings.length>32)
   return null;
 const {scope,policy,expiresAt,bindingEpoch,providerAccountId}=binding;
 const sameScope=row=>row?.provider===provider && row.artist_ref===scope.artist_ref;
 const selected=accountMappings.filter(row=>sameScope(row)&&row.account_ref===scope.account_ref);
 if (selected.length!==1 || selected[0].verified!==true || !id(selected[0].storage_account))
   return null;
 const {storage_account:account, provider_account_id:accountId}=selected[0];
 if (accountMappings.filter(row=>sameScope(row)&&row.storage_account===account).length!==1)
   return null;
 // Stable provider identity is not either scoped alias. A rebind never makes
 // an older grant valid again, even if the same artist returns.
 if (!id(providerAccountId)||providerAccountId!==accountId||!time(bindingEpoch)||!Array.isArray(ownership)||ownership.length<1||ownership.length>32)
   return null;
 const owners=ownership.filter(row=>row?.provider===provider&&row.provider_account_id===accountId);
 if (owners.length!==1) return null;
 const owner=owners[0];
 if (owner.verified!==true||owner.active!==true||owner.artist_ref!==scope.artist_ref||
     owner.account_ref!==scope.account_ref||owner.storage_account!==account||
     owner.binding_epoch!==bindingEpoch||!time(owner.effective_from_ms)||owner.effective_from_ms>input.nowMs)
   return null;
 return {
  grant: {provider,artist:scope.artist_ref,account,active:true,permission:'muse:admit',
   expires_at:expiresAt,policy},
  // Server-internal evidence for the same validated snapshot, never a client
  // field or a substitute for the atomic registry check at storage admission.
  provenance: Object.freeze({version:1,provider,providerAccountId:accountId,
   bindingEpoch,effectiveFromMs:owner.effective_from_ms,artistRef:scope.artist_ref,
   accountRef:scope.account_ref,storageAccount:account}),
 };
}

// Keep the existing strict seven-key #1539 adapter projection unchanged.
export function resolveMuseAdmissionGrant(value) {
 return resolveMuseAdmissionSnapshot(value)?.grant ?? null;
}


const receiptBindingFields = ['version','provider','providerAccountId','bindingEpoch',
 'effectiveFromMs','artistRef','accountRef','storageAccount'];
const validReceiptBinding = value => options(value)
 && Object.keys(value).length === receiptBindingFields.length
 && receiptBindingFields.every(k => Object.hasOwn(value,k))
 && value.version === 1 && value.provider === provider
 && id(value.providerAccountId) && time(value.bindingEpoch)
 && time(value.effectiveFromMs) && id(value.artistRef)
 && id(value.accountRef) && id(value.storageAccount);

// For a trusted existing record, equality is required before calling it a
// replay. False means reconcile, never overwrite, reattribute or infer absence.
// The storage transaction still owns the authoritative row and registry checks.
export function sameMuseReceiptBinding(current, stored) {
 return validReceiptBinding(current) && validReceiptBinding(stored)
   && receiptBindingFields.every(k => current[k] === stored[k]);
}
