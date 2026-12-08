import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ScheduledCheckinCard, type ScheduledCheckin, type CheckinCancelOutcome } from '../components/ScheduledCheckinCard';

const message: ScheduledCheckin = {
  jobId: 'job-fixture', sessionId: 'session-fixture', artistId: 'artist-fixture',
  scheduledAt: '2026-12-08T18:00:00Z', channel: 'unresolved', state: 'scheduled', canCancel: true,
};

describe('ScheduledCheckinCard (isolated candidate)', () => {
  it('requires explicit confirmation and sends exact occurrence identity only once', async () => {
    const onCancel = vi.fn(async (): Promise<CheckinCancelOutcome> => 'cancelled');
    render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} />);
    expect(screen.getByText(/Channel not resolved/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep message' }));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    expect(await screen.findByText('Cancelled', { exact: true })).toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith({ jobId: message.jobId, sessionId: message.sessionId, artistId: message.artistId });
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
  });
  it('does not offer cancellation when server denies it or delivery is queued', () => {
    const onCancel = vi.fn();
    const { rerender } = render(<ScheduledCheckinCard message={{ ...message, canCancel: false }} language="en" onCancel={onCancel} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    rerender(<ScheduledCheckinCard message={{ ...message, state: 'queued' }} language="en" onCancel={onCancel} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
  });
  it('never reports uncertain delivery as cancelled and requires refreshed server state', async () => {
    const onCancel = vi.fn(async (): Promise<CheckinCancelOutcome> => 'too_late_or_uncertain');
    render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    expect(await screen.findByText('Cancellation not confirmed')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Delivery may already have started');
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
  });
  it('clears confirmation when switching artist or session', () => {
    const onCancel = vi.fn();
    const { rerender } = render(<ScheduledCheckinCard message={message} language="ru" onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Отменить сообщение' }));
    rerender(<ScheduledCheckinCard message={{ ...message, artistId: 'other-artist', sessionId: 'other-session', jobId: 'other-job' }} language="ru" onCancel={onCancel} />);
    expect(screen.queryByRole('button', { name: 'Подтвердить отмену сообщения' })).not.toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
