import { useEffect, useRef } from 'react';

/** One return to the tab fires both events, a few milliseconds apart. */
const SAME_RETURN_MS = 1000;

/** Re-read facts edited by a client, another device, or ChatGPT when returning to CRM. */
export function useAppointmentResponseRefresh(reload: () => void, enabled = true) {
  const current = useRef(reload);
  current.current = reload;
  const last = useRef(-Infinity);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      const now = performance.now();
      if (now - last.current < SAME_RETURN_MS) return;
      last.current = now;
      current.current();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled]);
}
