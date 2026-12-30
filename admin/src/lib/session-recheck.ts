// When an Auth event is news, what a failed read says about access, and what
// counts as the same access.

import type { ArtistMembership, Profile } from './types';

/** How long an unchanged session is trusted before a return re-checks access. */
export const ACCESS_RECHECK_MS = 5 * 60_000;

export interface CheckedAccess { userId: string; token: string | null; at: number }

/**
 * supabase-js announces SIGNED_IN every time the browser tab becomes visible,
 * and repeats it to every other open CRM tab. The same user with the same
 * access token is that echo, not a sign-in.
 */
export function isSessionEcho(
  checked: CheckedAccess | null,
  session: { access_token?: string; user?: { id?: string } } | null | undefined,
  now = Date.now(),
): boolean {
  return checked !== null && checked.token !== null
    && session?.user?.id === checked.userId && session.access_token === checked.token
    && now - checked.at < ACCESS_RECHECK_MS;
}

const TRANSIENT_CODES = /^(57014|08...|53...|40001|40P01|PGRST00[0-3])$/;
const TRANSIENT_TEXT = /failed to fetch|load failed|networkerror|network request failed|fetch failed|time-?out|timed out|bad gateway|service unavailable/i;
const DENIED_CODES = /^(42501|28...|401|403|PGRST30[0-3])$/;

/**
 * A timeout or a lost connection says nothing about access. A refusal, or
 * anything not recognised here, is still read as "no access". An explicit
 * refusal wins over whatever its text says.
 */
export function isTransientFailure(cause: unknown): boolean {
  if (isAccessDenied(cause)) return false;
  const error = (cause as { cause?: unknown } | null)?.cause ?? cause;
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (typeof code === 'string' && code !== '') return TRANSIENT_CODES.test(code);
  return typeof message === 'string' && TRANSIENT_TEXT.test(message);
}

/** The server said no: 42501, 401 or 403. */
export function isAccessDenied(cause: unknown): boolean {
  return [cause, (cause as { cause?: unknown } | null)?.cause].some((error) => {
    const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
    return DENIED_CODES.test(String(code ?? '')) || Number(status) === 401 || Number(status) === 403;
  });
}

/**
 * Everything that decides what this person may read, in one comparable value.
 * Two equal values mean what was read under the first is still theirs to see.
 */
export function accessFingerprint(profile: Profile, memberships: ArtistMembership[]): string {
  return JSON.stringify([profile.id, profile.role, profile.is_active, memberships.map((row) => [
    row.artist_id, row.access_level, row.can_view_finance, row.can_manage_finance,
    row.can_manage_sessions, row.can_manage_integrations, row.is_active,
  ].join(':')).sort()]);
}

let denied: (() => void) | null = null;
/** The session provider listens: a refused read is a reason to check access now. */
export function onAccessDenied(listener: () => void): () => void {
  denied = listener;
  return () => { if (denied === listener) denied = null; };
}
/** Call with a failed read that is otherwise swallowed. */
export function noteFailure(cause: unknown) { if (isAccessDenied(cause)) denied?.(); }
