// Moving an appointment: an unread schedule must not look free, and a failure
// after the move must not look like the move failed.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProjectAppointmentEditor } from '../components/ProjectAppointmentEditor';

const api = {
  listAppointmentConflicts: vi.fn().mockRejectedValue(new Error('offline')),
  rescheduleAppointment: vi.fn(),
  setAppointmentPrice: vi.fn(),
  createAppointmentInternalNote: vi.fn().mockRejectedValue(new Error('Could not save that note.')),
};

vi.mock('../lib/session', () => ({ useApi: () => api }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: 'en' }) }));

const appointment = {
  id: 'ap-1', artist_id: 'ar-1', appointment_type: 'tattoo_session', status: 'confirmed',
  start_at: '2026-10-04T09:00:00+00:00', end_at: '2026-10-04T10:00:00+00:00', currency: 'GBP', notes: null,
} as never;

describe('ProjectAppointmentEditor feedback', () => {
  it('says what was checked and what was saved', async () => {
    const onSaved = vi.fn();
    render(<ProjectAppointmentEditor appointment={appointment} sessionPrice={null} projectHourlyRate={null}
      canManagePrice={false} disabled={false} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit appointment' }));
    expect(await screen.findByText('Could not check the schedule for overlaps.')).toBeTruthy();

    // Only a note, same window: nothing moved, so nothing claims it did.
    api.rescheduleAppointment.mockResolvedValue({ changed: false });
    fireEvent.change(screen.getByLabelText('Add internal note'), { target: { value: 'Synthetic note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Could not save that note.')).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();

    api.rescheduleAppointment.mockResolvedValue({ changed: true });
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2026-10-05T09:00' } });
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '2026-10-05T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('The new time is saved. The rest was not: Could not save that note.')).toBeTruthy();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });
});
