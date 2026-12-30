// When an Auth event is news, and when a failed access check is only the network.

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

const TRANSIENT_CODES = /^(57014|08...|53...|PGRST00[0-3])$/;
const TRANSIENT_TEXT = /failed to fetch|load failed|networkerror|network request failed|fetch failed|timeout|timed out/i;

/**
 * A timeout or a lost connection says nothing about access. A refusal, or
 * anything not recognised here, is still read as "no access".
 */
export function isTransientFailure(cause: unknown): boolean {
  const error = (cause as { cause?: unknown } | null)?.cause ?? cause;
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (typeof code === 'string' && code !== '') return TRANSIENT_CODES.test(code);
  return typeof message === 'string' && TRANSIENT_TEXT.test(message);
}
