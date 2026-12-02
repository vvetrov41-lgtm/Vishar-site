// Temporary production safety gate for owner-controlled end-to-end tests.
// Recipient restriction, not authentication. No non-owner recipient may be
// captured or delivered. Marketing steps require a separate explicit pilot flag.
const OWNER_RECIPIENT_SHA256=Object.freeze([
 '918d8f75c40628ecfab40fbd12cb12417baf1df6f198282f0bee5cdcf5d5f88f',
 '0cc27496a8eda14eae43332b11ee85b56cc996e5e5cded076021d97034a6bd94',
]);
export async function isGuidePilotRecipient(email,digests=OWNER_RECIPIENT_SHA256){
 if(typeof email!=='string'||!Array.isArray(digests)||!digests.length||!digests.every(d=>typeof d==='string'&&/^[a-f0-9]{64}$/.test(d)))return false;
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(email.trim().toLowerCase()));
 return digests.includes(Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''));
}

export function isGuidePilotMarketingEnabled(env){
 return env?.VISHAR_ENVIRONMENT==='production' && env?.LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED==='true';
}

// Explicitly approved public release; missing or malformed flag retains the pilot restriction.
export function isGuidePublicEnabled(env){
 return env?.VISHAR_ENVIRONMENT==='production' && env?.LEAD_MAGNET_PUBLIC_ENABLED==='true';
}
