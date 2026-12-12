// Muse Inbound Message Classifier — data-plane adapter candidate (phase 3).
// Routing gate: the REAL evaluateDecision from the vendor module
// (specs/muse-inbound-classifier/vendor/decision-candidate.real.mjs,
// PR #1555 head blob 9a53e810b92fd8319e351fc3a13c46d0ef7c93b1).
// The adapter's gate IS the pinned P0 gate — not a re-implementation.
// The reference classifier is a TEST ORACLE only; harness agreement is never
// presented as Muse accuracy (see README).
import { evaluateDecision } from '../vendor/decision-candidate.real.mjs';

export { evaluateDecision };

// Adapter-side context for the gate (contract §3.3): the gate needs
// {available, current}; both are exactly the envelope's context_fresh flag.
// Stale/unavailable context -> pending_review ('unavailable' or
// 'stale_or_unverified'), never a shadow suggestion.
export function gateContext(contextFresh) {
  return { available: contextFresh === true, current: contextFresh === true };
}

// Apply the gate to a strict result. Returns the evaluateDecision verdict:
// {state: 'shadow_suggestion'|'pending_review', reason?, ...}.
export function applyGate(result, contextFresh) {
  return evaluateDecision(result, gateContext(contextFresh));
}
