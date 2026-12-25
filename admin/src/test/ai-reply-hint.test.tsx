// The AI line under "Does this need you?": off by default, read only, and never
// an answer about messages the assistant has not seen.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { AiReplyHint, aiReplyHintEnabled, aiReplyVerdict } from '../components/AiReplyHint';
import { createAiIntakeApi, type ClientAiState } from '../lib/ai-intake-api';

function ready(action_type: string | null, overrides: Partial<Extract<ClientAiState, { status: 'ready' }>> = {}): ClientAiState {
  return {
    status: 'ready', enabled: true, summary: 'Synthetic brief.', is_stale: false,
    next_action: action_type === null ? null : { action_type, reason: 'Synthetic reason.', is_stale: false },
    ...overrides,
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('AI reply hint', () => {
  it('is off unless the build turns it on', () => {
    expect(aiReplyHintEnabled()).toBe(false);
    vi.stubEnv('VITE_CRM_AI_REPLY_HINT_ENABLED', 'true');
    expect(aiReplyHintEnabled()).toBe(true);
  });

  it('says no reply is needed only for a current waiting or no-action result', () => {
    expect(aiReplyVerdict(ready('await_client'))?.verdict).toBe('no_reply');
    expect(aiReplyVerdict(ready('no_action'))?.verdict).toBe('no_reply');
    expect(aiReplyVerdict(ready('artist_review'))?.verdict).toBe('review');
    for (const action of ['request_information', 'offer_dates', 'follow_up', 'something_new']) {
      expect(aiReplyVerdict(ready(action))?.verdict).toBe('attention');
    }
  });

  it('never presents a stale, missing or disabled result as an answer', () => {
    const staleAction = ready('no_action', {
      next_action: { action_type: 'no_action', reason: 'Old.', is_stale: true },
    });
    for (const state of [ready('no_action', { is_stale: true }), staleAction, ready(null),
      { status: 'not_generated', enabled: true } as const]) {
      expect(aiReplyVerdict(state)).toEqual({ verdict: 'unrated', reason: '' });
    }
    expect(aiReplyVerdict(ready('no_action', { enabled: false }))).toBeNull();
  });

  it('drops the previous answer as soon as the messages on screen change', async () => {
    let answer: (state: ClientAiState) => void = () => {};
    const api = { getClientAiState: vi.fn()
      .mockResolvedValueOnce(ready('no_action'))
      .mockImplementationOnce(() => new Promise<ClientAiState>((resolve) => { answer = resolve; })) };
    const view = (revision: string) => (
      <AiReplyHint artistId="a" clientId="c" revision={revision} api={api} language="ru" />
    );
    const { rerender } = render(view('m1'));
    expect(await screen.findByText('Мнение AI по клиенту: отвечать не нужно.')).toBeTruthy();
    rerender(view('m1,m2'));
    expect(screen.queryByText('Мнение AI по клиенту: отвечать не нужно.')).toBeNull();
    answer(ready('no_action', { is_stale: true }));
    expect(await screen.findByText('AI ещё не оценил последние сообщения.')).toBeTruthy();
    await waitFor(() => expect(api.getClientAiState).toHaveBeenCalledTimes(2));
  });

  it('reads the recommendation from the existing state call and ignores a malformed one', async () => {
    const row = { status: 'ready', enabled: true, summary: 'S', is_stale: false };
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: { ...row, next_action: { action_type: 'no_action', reason: ' R ', is_stale: false } }, error: null })
      .mockResolvedValueOnce({ data: { ...row, next_action: { action_type: 'no_action' } }, error: null });
    const api = createAiIntakeApi({ rpc } as never);
    await expect(api.getClientAiState('a', 'c')).resolves.toMatchObject({ next_action: { action_type: 'no_action', reason: 'R' } });
    await expect(api.getClientAiState('a', 'c')).resolves.toMatchObject({ next_action: null });
    expect(rpc).toHaveBeenCalledWith('get_client_ai_state', { p_artist_id: 'a', p_client_id: 'c' });
  });
});
