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

vi.mock('../components/SessionPriceSuggestion', () => ({
  useSessionPriceSuggestion: () => null,
  SessionPriceSuggestion: () => null,
}));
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
    expect(await screen.findByText('Saved: new time. Could not confirm: internal note. Could not save that note.')).toBeTruthy();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['price only', false, 'Saved: session price. Could not confirm: internal note. Could not save that note.'],
    ['time and price', true, 'Saved: new time, session price. Could not confirm: internal note. Could not save that note.'],
  ])('reports and reloads an acknowledged %s save before the note fails', async (_name, move, message) => {
    // Price only still calls reschedule (the timestamps are written differently);
    // the server answers changed: false, so no new time is claimed.
    api.rescheduleAppointment.mockReset().mockResolvedValue({ changed: move });
    api.setAppointmentPrice.mockReset().mockResolvedValue({ changed: true });
    const onSaved = vi.fn();
    render(<ProjectAppointmentEditor appointment={appointment} sessionPrice={100} projectHourlyRate={null}
      canManagePrice disabled={false} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit appointment' }));
    fireEvent.change(screen.getByLabelText('Session price (GBP)'), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText('Add internal note'), { target: { value: 'Synthetic note' } });
    if (move) {
      fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2026-10-05T09:00' } });
      fireEvent.change(screen.getByLabelText('End'), { target: { value: '2026-10-05T10:00' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(api.setAppointmentPrice).toHaveBeenCalledWith('ap-1', 150);
  });
});
