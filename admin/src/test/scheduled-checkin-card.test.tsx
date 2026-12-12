import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ScheduledCheckinCard, type ScheduledCheckin, type CheckinCancelOutcome, type CheckinReconciliation } from '../components/ScheduledCheckinCard';

const message: ScheduledCheckin = {
  jobId: 'job-fixture', sessionId: 'session-fixture', artistId: 'artist-fixture',
  revision: 'server-revision-a', scheduledAt: '2026-12-08T18:00:00Z', channel: 'unresolved', state: 'scheduled', canCancel: true, recovery: { state: 'clear' },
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
    expect(onCancel).toHaveBeenCalledWith({ jobId: message.jobId, sessionId: message.sessionId, artistId: message.artistId, revision: message.revision, operationId: expect.any(String) });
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
  it('requires matching fresh reconciliation and a second explicit confirmation', async () => {
    const onCancel = vi.fn().mockResolvedValueOnce('too_late_or_uncertain').mockResolvedValueOnce('cancelled');
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> => ({
      ...request, outcome: 'safe_to_confirm_again',
    }));
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    rerender(<ScheduledCheckinCard message={{ ...message }} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    await screen.findByRole('button', { name: 'Cancel message' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onReconcile).toHaveBeenCalledWith({ ...onCancel.mock.calls[0][0], currentRevision: message.revision, refreshId: expect.any(String) });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancelled', { exact: true });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onCancel.mock.calls[1][0].operationId).not.toBe(onCancel.mock.calls[0][0].operationId);
  });
  it('blocks retries on stale, mismatched or failed reconciliation', async () => {
    const onCancel = vi.fn().mockRejectedValueOnce(new Error('connection lost'));
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> => ({
      ...request, refreshId: 'old-refresh', outcome: 'safe_to_confirm_again',
    }));
    onReconcile.mockImplementationOnce(async request => ({ ...request, jobId: 'another-job', outcome: 'safe_to_confirm_again' }));
    onReconcile.mockRejectedValueOnce(new Error('offline'));
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    rerender(<ScheduledCheckinCard message={{ ...message, scheduledAt: '2026-12-08T19:00:00Z' }} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh message status' })).toBeEnabled());
      expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    }
    expect(onReconcile).toHaveBeenCalledTimes(3);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('does not arm a newer server revision with an in-flight receipt for the old revision', async () => {
    const onCancel = vi.fn().mockResolvedValueOnce('too_late_or_uncertain').mockResolvedValueOnce('cancelled');
    let deliver: (() => void) | undefined;
    const onReconcile = vi.fn((request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      new Promise(resolve => { deliver = () => resolve({ ...request, outcome: 'safe_to_confirm_again' }); }));
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    const revised = { ...message, revision: 'server-revision-b', scheduledAt: '2026-12-08T19:00:00Z' };
    rerender(<ScheduledCheckinCard message={revised} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    await act(async () => { deliver?.(); });
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    expect(onReconcile).toHaveBeenLastCalledWith(expect.objectContaining({
      revision: 'server-revision-a', currentRevision: 'server-revision-b',
    }));
    await act(async () => { deliver?.(); });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel message' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancelled', { exact: true });
    expect(onCancel).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 'server-revision-b' }));
  });
  it('invalidates even an accepted reconciliation when the server changes revision before confirmation', async () => {
    const onCancel = vi.fn().mockResolvedValueOnce('too_late_or_uncertain');
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      ({ ...request, outcome: 'safe_to_confirm_again' }));
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel message' }));
    rerender(<ScheduledCheckinCard message={{ ...message, revision: 'server-revision-b' }} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    expect(screen.queryByRole('button', { name: 'Confirm message cancellation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('fails closed if the caller has no authoritative recovery observation', () => {
    const onCancel = vi.fn();
    const { rerender } = render(<ScheduledCheckinCard message={{ ...message, recovery: undefined }} language="en" onCancel={onCancel} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    rerender(<ScheduledCheckinCard message={{ ...message, recovery: { state: 'unavailable' } }} language="en" onCancel={onCancel} />);
    expect(screen.getByText('Cancellation not confirmed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
  });
  it('restores the same attempt across unmount, and ordinary clear read cannot unlock it', async () => {
    const onCancel = vi.fn().mockRejectedValueOnce(new Error('lost prepare response')).mockResolvedValueOnce('cancelled');
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      ({ ...request, outcome: 'safe_to_confirm_again' }));
    const first = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    const originalAttempt = onCancel.mock.calls[0][0];
    first.unmount();
    const recovered: ScheduledCheckin = { ...message, canCancel: false, recovery: { state: 'pending', attempt: originalAttempt } };
    const second = render(<ScheduledCheckinCard message={recovered} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    second.rerender(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    await screen.findByRole('button', { name: 'Cancel message' });
    expect(onReconcile).toHaveBeenCalledWith({ ...originalAttempt, currentRevision: message.revision, refreshId: expect.any(String) });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancelled', { exact: true });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onCancel.mock.calls[1][0].operationId).not.toBe(originalAttempt.operationId);
  });
  it('does not use a recovered attempt belonging to another occurrence', () => {
    const onCancel = vi.fn();
    const onReconcile = vi.fn();
    render(<ScheduledCheckinCard message={{ ...message, recovery: { state: 'pending', attempt: {
      jobId: 'wrong-job', sessionId: message.sessionId, artistId: message.artistId,
      operationId: 'unrelated-attempt', revision: message.revision,
    } } }} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh message status' })).not.toBeInTheDocument();
    expect(onReconcile).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('never resurrects a receipt or confirmation after an A-B-A observation sequence', async () => {
    const onCancel = vi.fn().mockResolvedValue('too_late_or_uncertain');
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      ({ ...request, outcome: 'safe_to_confirm_again' }));
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel message' }));
    rerender(<ScheduledCheckinCard message={{ ...message, revision: 'revision-b' }} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    rerender(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    expect(screen.queryByRole('button', { name: 'Confirm message cancellation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('rejects an in-flight receipt across A-B-A even when the final revision matches', async () => {
    const onCancel = vi.fn().mockResolvedValue('too_late_or_uncertain');
    let deliver: (() => void) | undefined;
    const onReconcile = vi.fn((request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      new Promise(resolve => { deliver = () => resolve({ ...request, outcome: 'safe_to_confirm_again' }); }));
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    rerender(<ScheduledCheckinCard message={{ ...message, revision: 'revision-b' }} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    rerender(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    await act(async () => { deliver?.(); });
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('keeps an observed conflicting attempt blocked after ordinary clear refresh', async () => {
    const onCancel = vi.fn().mockResolvedValue('too_late_or_uncertain');
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      ({ ...request, outcome: 'safe_to_confirm_again' }));
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    await screen.findByRole('button', { name: 'Cancel message' });
    const conflict: ScheduledCheckin = { ...message, recovery: { state: 'pending', attempt: {
      ...onCancel.mock.calls[0][0], operationId: 'another-operation',
    } } };
    rerender(<ScheduledCheckinCard message={conflict} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    rerender(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh message status' })).not.toBeInTheDocument();
  });
  it('shows a pending submission without an uncertainty alert and treats unavailable as terminal', async () => {
    let finish: ((outcome: CheckinCancelOutcome) => void) | undefined;
    const onCancel = vi.fn(() => new Promise<CheckinCancelOutcome>(resolve => { finish = resolve; }));
    const onReconcile = vi.fn();
    render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    expect(screen.getByText('Cancelling message…')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => { finish?.('not_available'); });
    expect(screen.getByText('Message unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh message status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onReconcile).not.toHaveBeenCalled();
  });

  const recoveryGaps: { label: string; recovery: ScheduledCheckin['recovery'] }[] = [
    { label: 'unavailable', recovery: { state: 'unavailable' } },
    { label: 'missing', recovery: undefined },
  ];

  it.each(recoveryGaps)('invalidates accepted retry authorization across $label recovery gap', async ({ recovery }) => {
    const onCancel = vi.fn().mockResolvedValueOnce('too_late_or_uncertain').mockResolvedValueOnce('cancelled');
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      ({ ...request, outcome: 'safe_to_confirm_again' }));
    const card = (m: ScheduledCheckin) => <ScheduledCheckinCard message={m} language="en" onCancel={onCancel} onReconcile={onReconcile} />;
    const { rerender } = render(card(message));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel message' }));
    rerender(card({ ...message, recovery }));
    expect(screen.queryByRole('button', { name: 'Refresh message status' })).not.toBeInTheDocument();
    rerender(card(message));
    expect(screen.queryByRole('button', { name: 'Confirm message cancellation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    await screen.findByRole('button', { name: 'Cancel message' });
    expect(onReconcile).toHaveBeenCalledTimes(2);
    expect(onReconcile.mock.calls[1][0].operationId).toBe(onCancel.mock.calls[0][0].operationId);
    expect(onReconcile.mock.calls[1][0].refreshId).not.toBe(onReconcile.mock.calls[0][0].refreshId);
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancelled', { exact: true });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it.each(recoveryGaps)('rejects delayed receipt across $label recovery gap at unchanged revision', async ({ recovery }) => {
    const onCancel = vi.fn().mockResolvedValueOnce('too_late_or_uncertain').mockResolvedValueOnce('cancelled');
    let deliver: (() => void) | undefined;
    const onReconcile = vi.fn((request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      new Promise(resolve => { deliver = () => resolve({ ...request, outcome: 'safe_to_confirm_again' }); }));
    const card = (m: ScheduledCheckin) => <ScheduledCheckinCard message={m} language="en" onCancel={onCancel} onReconcile={onReconcile} />;
    const { rerender } = render(card(message));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancellation not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    rerender(card({ ...message, recovery }));
    rerender(card(message));
    await act(async () => { deliver?.(); });
    expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    expect(onReconcile).toHaveBeenCalledTimes(2);
    expect(onReconcile.mock.calls[1][0].operationId).toBe(onCancel.mock.calls[0][0].operationId);
    await act(async () => { deliver?.(); });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel message' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancelled', { exact: true });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('retains a fresh matching receipt across authoritative pending-to-clear recovery', async () => {
    const attempt = { jobId: message.jobId, sessionId: message.sessionId, artistId: message.artistId, operationId: 'restored-attempt', revision: message.revision };
    const onCancel = vi.fn();
    const onReconcile = vi.fn(async (request: Omit<CheckinReconciliation, 'outcome'>): Promise<CheckinReconciliation> =>
      ({ ...request, outcome: 'safe_to_confirm_again' }));
    const { rerender } = render(<ScheduledCheckinCard message={{ ...message, canCancel: false, recovery: { state: 'pending', attempt } }} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh message status' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh message status' })).toBeEnabled());
    rerender(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile} />);
    await screen.findByRole('button', { name: 'Cancel message' });
    expect(onReconcile).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

});


describe('late cancellation receipts', () => {
  for (const mode of ['revision', 'ABA', 'recovery unavailable', 'eligibility withdrawn'] as const) {
    it(`does not apply a late success after ${mode}`, async () => {
      let deliver!: (result: CheckinCancelOutcome) => void;
      const onCancel = vi.fn(() => new Promise<CheckinCancelOutcome>(resolve => { deliver = resolve; }));
      const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
      const revised: ScheduledCheckin = mode === 'recovery unavailable' ? { ...message, recovery: { state: 'unavailable' } }
        : mode === 'eligibility withdrawn' ? { ...message, canCancel: false } : { ...message, revision: 'revision-b' };
      rerender(<ScheduledCheckinCard message={revised} language="en" onCancel={onCancel} />);
      if (mode === 'ABA') rerender(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} />);
      await act(async () => deliver('cancelled'));
      expect(screen.getByRole('status')).toHaveTextContent('Cancellation not confirmed');
      expect(screen.queryByRole('button', { name: 'Cancel message' })).not.toBeInTheDocument();
      expect(onCancel).toHaveBeenCalledTimes(1);
    });
  }
  it('accepts a matched response but requires authoritative readback after context changes', async () => {
    const onCancel = vi.fn(async (): Promise<CheckinCancelOutcome> => 'cancelled');
    const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
    await screen.findByText('Cancelled', { exact: true });
    rerender(<ScheduledCheckinCard message={{ ...message, revision: 'revision-b' }} language="en" onCancel={onCancel} />);
    expect(screen.getByRole('status')).toHaveTextContent('Cancellation not confirmed');
    rerender(<ScheduledCheckinCard message={{ ...message, revision: 'revision-c', state: 'cancelled', canCancel: false }} language="en" onCancel={onCancel} />);
    expect(screen.getByRole('status')).toHaveTextContent('Cancelled');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});


describe('recovery after stale cancellation errors', () => {
  for (const mode of ['revision', 'ABA', 'recovery unavailable'] as const) {
    it(`retains uncertainty on a delayed rejection after ${mode}`, async () => {
      let reject!: (error: Error) => void;
      const onCancel = vi.fn(() => new Promise<CheckinCancelOutcome>((_, fail) => { reject = fail; }));
      const { rerender } = render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm message cancellation' }));
      const revised: ScheduledCheckin = mode === 'recovery unavailable' ? {...message,recovery:{state:'unavailable'}} : {...message,revision:'revision-b'};
      rerender(<ScheduledCheckinCard message={revised} language="en" onCancel={onCancel} />);
      if (mode === 'ABA') rerender(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} />);
      await act(async () => reject(new Error('late rejection')));
      expect(screen.getByRole('status')).toHaveTextContent('Cancellation not confirmed');
      expect(screen.queryByRole('button', { name:'Cancel message' })).not.toBeInTheDocument();
      expect(onCancel).toHaveBeenCalledTimes(1);
    });
  }
  it('rechecks a previously unavailable attempt on fresh observation without rearming',async()=>{
    const onCancel=vi.fn(async ():Promise<CheckinCancelOutcome>=>'not_available');
    const onReconcile=vi.fn(async (request:Omit<CheckinReconciliation,'outcome'>):Promise<CheckinReconciliation>=>({...request,outcome:'safe_to_confirm_again'}));
    const {rerender}=render(<ScheduledCheckinCard message={message} language="en" onCancel={onCancel} onReconcile={onReconcile}/>);
    fireEvent.click(screen.getByRole('button',{name:'Cancel message'}));
    fireEvent.click(screen.getByRole('button',{name:'Confirm message cancellation'}));
    await screen.findByText('Message unavailable');
    rerender(<ScheduledCheckinCard message={{...message,revision:'revision-b'}} language="en" onCancel={onCancel} onReconcile={onReconcile}/>);
    expect(screen.getByRole('status')).toHaveTextContent('Cancellation not confirmed');
    expect(screen.queryByRole('button',{name:'Cancel message'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Refresh message status'}));
    await screen.findByRole('button',{name:'Cancel message'});
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
