// Pure consent contract. No network, SDKs, identifiers or legacy-grant migration.
export const VERSION = 'v1';
export const COOKIE = '__Host-vishar-measurement';
export const ORIGINS = Object.freeze(['https://vishartattoo.com', 'https://booking.vishartattoo.com']);
export const PURPOSES = Object.freeze(['analytics', 'linkedSource', 'meta', 'openai']);
export function allowedOrigin(origin) {
  return ORIGINS.includes(origin);
}
export function validate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).length !== PURPOSES.length + 1 || value.version !== VERSION) return null;
  if (!PURPOSES.every(key => Object.hasOwn(value, key) && typeof value[key] === 'boolean')) return null;
  if (value.linkedSource && !value.analytics) return null;
  return { version: VERSION, ...Object.fromEntries(PURPOSES.map(key => [key, value[key]])) };
}
export function denied() {
  return { version: VERSION, analytics: false, linkedSource: false, meta: false, openai: false };
}
export function readCookie(header) {
  const matches = String(header || '').split(';').map(s => s.trim()).filter(s => s.startsWith(COOKIE + '='));
  if (matches.length !== 1) return null;
  try { return validate(JSON.parse(decodeURIComponent(matches[0].slice(COOKIE.length + 1)))); }
  catch { return null; }
}
export function writeCookie(value) {
  const choice = validate(value);
  if (!choice) throw new TypeError('Invalid consent');
  return COOKIE + '=' + encodeURIComponent(JSON.stringify(choice)) + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=15552000';
}
