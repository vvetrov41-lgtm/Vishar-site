// Phase 1 has no login form, callback or network request. Do not accept
// credentials/codes or show CRM data before the separate live approval.
const status = document.getElementById('review-status');
if (status) status.textContent = 'Review access is not available.';
export {};
