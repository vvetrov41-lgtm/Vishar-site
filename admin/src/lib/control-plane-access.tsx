// Whether the signed-in profile may see the control plane, answered by the
// server.
//
// Why this exists rather than another entry in permissions.ts.
//
// That module derives everything from the legacy installation-wide `CrmRole`.
// For the older screens that is a reasonable approximation of what the database
// will allow. For the control plane it is not an approximation at all, because
// workspace authority lives in `workspace_memberships` and has no relationship
// to `CrmRole` whatsoever. Deriving it from the role got both directions wrong:
//
//   * a `read_only` profile holding genuine workspace administration was
//     refused the screen outright - a real lockout of exactly the person the
//     control plane was written for;
//   * a `booking_manager` belonging to no organization was offered a nav entry
//     that leads to an empty page.
//
// Neither is a security hole; row level security decides the data either way.
// Both are product failures, and the second kind quietly teaches people that
// the interface's affordances are noise.
//
// So the answer comes from public.control_plane_access(), which reads the same
// mirrors authorization reads. The browser still only *hides* things - the
// database remains the authority, and every screen behind this gate re-asks.

import {
  createContext, useCallback, useContext, useEffect, useMemo, useState,
  type ReactNode,
} from 'react';
import type { ControlPlaneAccess } from './control-plane-api';
import { useSession } from './session';

interface ControlPlaneAccessValue {
  access: ControlPlaneAccess | null;
  /** True until the server has answered, from the first render on: "not asked
   *  yet" must never read as "no". */
  loading: boolean;
  /** The question went unanswered. Not a refusal, and it grants nothing. */
  failed: boolean;
  retry: () => void;
  /** True once the server has answered that this profile either belongs to an
   *  organization or is allowed to found one. Never inferred from a role. */
  canOpenControlPlane: boolean;
}

const ControlPlaneAccessContext = createContext<ControlPlaneAccessValue | null>(null);

type Answer = { access: ControlPlaneAccess | null; failed: boolean };

export function ControlPlaneAccessProvider({ children }: { children: ReactNode }) {
  const { state, api } = useSession();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const asking = state === 'active' && api !== null;

  useEffect(() => {
    let cancelled = false;
    setAnswer(null);
    if (state !== 'active' || !api) return () => { cancelled = true; };
    void api.controlPlaneAccess()
      .then((access) => { if (!cancelled) setAnswer({ access, failed: false }); })
      // Fail closed: nothing is offered without an answer.
      .catch(() => { if (!cancelled) setAnswer({ access: null, failed: true }); });
    return () => { cancelled = true; };
  }, [state, api, attempt]);

  const retry = useCallback(() => {
    setAnswer(null);
    setAttempt((value) => value + 1);
  }, []);

  const access = asking ? answer?.access ?? null : null;
  const loading = asking && answer === null;
  const failed = asking && answer?.failed === true;

  const value = useMemo<ControlPlaneAccessValue>(() => ({
    access,
    loading,
    failed,
    retry,
    // Founding the first organization is a valid control-plane entry point.
    // In that state workspace_count is necessarily zero, so gating only on
    // membership would hide the very screen that performs the bootstrap.
    canOpenControlPlane: (access?.workspace_count ?? 0) > 0
      || access?.can_found_workspace === true,
  }), [access, loading, failed, retry]);

  return (
    <ControlPlaneAccessContext.Provider value={value}>
      {children}
    </ControlPlaneAccessContext.Provider>
  );
}

export function useControlPlaneAccess(): ControlPlaneAccessValue {
  const value = useContext(ControlPlaneAccessContext);
  if (!value) {
    throw new Error('useControlPlaneAccess must be used inside a ControlPlaneAccessProvider');
  }
  return value;
}
