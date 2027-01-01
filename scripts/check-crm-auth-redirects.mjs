#!/usr/bin/env node
// Read only. Reads AUTH_CURRENT (the Supabase Auth config) and refuses a release
// unless both CRM hosts can still receive their Auth redirects. Changes nothing.

import { pathToFileURL } from 'node:url';

const PUBLIC_ORIGIN = 'https://crm.vishartattoo.com';
const OPERATOR_ORIGIN = 'https://app.vishartattoo.com';

export function assertAuthRedirects(config) {
  if (config?.site_url !== PUBLIC_ORIGIN) {
    throw new Error('Production Auth site_url is not the public CRM origin; this release does not change it');
  }
  const allow = new Set(String(config.uri_allow_list || '').split(',').map((value) => value.trim()).filter(Boolean));
  for (const expected of [PUBLIC_ORIGIN, `${PUBLIC_ORIGIN}/`, `${PUBLIC_ORIGIN}/**`]) {
    if (!allow.has(expected)) throw new Error(`Production Auth redirect allow-list is missing ${expected}`);
  }
  // The two links the CRM asks Auth to send (signupRedirectUrl and
  // passwordRecoveryRedirectUrl), as built on the operator host.
  if (!allow.has(`${OPERATOR_ORIGIN}/**`)) {
    for (const expected of [`${OPERATOR_ORIGIN}/?signup=1`, `${OPERATOR_ORIGIN}/?staff_invite=1`]) {
      if (!allow.has(expected)) throw new Error(`Production Auth redirect allow-list does not cover ${expected}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertAuthRedirects(JSON.parse(process.env.AUTH_CURRENT || '{}'));
  console.log('Auth redirect allow-list covers crm and app.');
}
