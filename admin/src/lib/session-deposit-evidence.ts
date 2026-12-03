import type { Appointment } from './appointment-api';
import type { VisitOutcomeContext } from './visit-outcome-api';

export type SessionDepositEvidence =
  | { kind: 'unavailable' }
  | { kind: 'known'; amount: number; currency: string; needsReview: boolean };

/** Use the existing server-authorized session ledger allocation, including
 * fully paid grouped deposits. Never substitute a project requirement, a
 * session payment badge or another appointment's allocation for a receipt.
 */
export function sessionDepositEvidence(
  appointment: Pick<Appointment, 'id' | 'artist_id' | 'client_id' | 'project_id' | 'currency' | 'appointment_type'>,
  context: VisitOutcomeContext | null,
): SessionDepositEvidence {
  if (!context?.can.view_finance || !context.finance || !appointment.project_id
    || !['tattoo_session', 'touch_up'].includes(appointment.appointment_type)) {
    return { kind: 'unavailable' };
  }
  const session = context.session;
  const finance = context.finance;
  if (session.id !== appointment.id || session.artist_id !== appointment.artist_id
    || session.client_id !== appointment.client_id || session.project_id !== appointment.project_id
    || session.currency !== appointment.currency || finance.currency !== appointment.currency
    || session.appointment_type !== appointment.appointment_type
    || !Number.isFinite(finance.deposit_paid) || finance.deposit_paid < 0) {
    return { kind: 'unavailable' };
  }
  return { kind: 'known', amount: finance.deposit_paid, currency: finance.currency,
    needsReview: finance.warnings.length > 0 };
}
