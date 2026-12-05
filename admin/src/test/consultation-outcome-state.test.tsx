import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationOutcomes } from '../components/ConsultationOutcomes';

const { api } = vi.hoisted(() => ({ api: {
  listConsultationsAwaitingOutcome: vi.fn(),
  listClientsByIds: vi.fn(),
  listTattooBookingsForClients: vi.fn(),
  setAppointmentStatus: vi.fn(),
} }));
vi.mock('../lib/session', () => ({ useApi: () => api }));

describe('consultation outcome read state', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.listClientsByIds.mockResolvedValue([]);
    api.listTattooBookingsForClients.mockResolvedValue([]);
  });

  it('shows a failed read and retries without recording an outcome', async () => {
    api.listConsultationsAwaitingOutcome.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    render(<ConsultationOutcomes artistId="artist-a" mayManage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Consultations awaiting an outcome could not be loaded.');
    fireEvent.click(alert.querySelector('button')!);
    await waitFor(() => expect(api.listConsultationsAwaitingOutcome).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Consultations: did they take place?' })).not.toBeInTheDocument());
    expect(api.setAppointmentStatus).not.toHaveBeenCalled();
  });

  it('hides previous artist outcome buttons while a new scope loads', async () => {
    let finish!: (rows: unknown[]) => void;
    api.listConsultationsAwaitingOutcome.mockResolvedValueOnce([{
      id: 'consultation-a', artist_id: 'artist-a', client_id: 'client-a',
      start_at: '2026-09-08T10:00:00Z',
    }]).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(<ConsultationOutcomes artistId="artist-a" mayManage />);
    expect(await screen.findByRole('button', { name: /^Took place:/ })).toBeEnabled();
    rerender(<ConsultationOutcomes artistId="artist-b" mayManage />);
    expect(screen.queryByRole('button', { name: /^Took place:/ })).not.toBeInTheDocument();
    await waitFor(() => expect(api.listConsultationsAwaitingOutcome).toHaveBeenCalledWith({ artistId: 'artist-b' }));
    await act(async () => finish([{
      id: 'wrong-artist', artist_id: 'artist-a', client_id: 'client-a',
      start_at: '2026-09-08T10:00:00Z',
    }]));
    expect(screen.queryByRole('button', { name: /^Took place:/ })).not.toBeInTheDocument();
    expect(api.setAppointmentStatus).not.toHaveBeenCalled();
  });
});
