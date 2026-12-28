// The AI line under "Does this need you?": off by default, read only, and never
// an answer about messages the assistant has not seen.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { AiReplyHint, aiReplyHintEnabled, aiReplyVerdict, messageVerdict } from '../components/AiReplyHint';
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

  it('puts a message verdict only beside that exact latest client message', () => {
    const evidence = { ai_reply_state: 'no_reply_needed' as const, ai_reply_message_id: 'm1', ai_reply_message_body: 'Thanks!' };
    const m = (id: string, body: string, message_type = 'text', direction = 'inbound') => ({ id, body, message_type, direction });
    expect(messageVerdict(evidence, [m('m1', 'Thanks!')])).toBe('no_reply_needed');
    expect(messageVerdict(evidence, [m('m1', 'Thanks!'), m('r', 'x', 'reaction')])).toBe('no_reply_needed');
    for (const shown of [[], [m('m0', 'Thanks!')], [m('m1', 'Thanks! Can we move it?')], [m('m1', 'Thanks!'), m('m2', 'And?')]]) {
      expect(messageVerdict(evidence, shown)).toBeNull();
    }
    expect(messageVerdict({ ai_reply_state: 'no_reply_needed' }, [m('m1', 'Thanks!')])).toBeNull();
  });

  it('never keeps an answer the screen can no longer vouch for', async () => {
    const NO_REPLY = 'Мнение AI по клиенту: отвечать не нужно.';
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    const hang = () => new Promise<ClientAiState>(() => {});
    const api = { getClientAiState: vi.fn()
      .mockResolvedValueOnce(ready('no_action'))
      // Same messages on screen, but another channel moved: the server says stale.
      .mockResolvedValueOnce(ready('no_action', { is_stale: true }))
      .mockResolvedValueOnce(ready('no_action'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(ready('no_action'))
      // The edited text, then the original again: neither read has returned.
      .mockImplementationOnce(hang)
      .mockImplementationOnce(hang)
      .mockResolvedValueOnce(ready('no_action'))
      .mockImplementation(hang) };
    const withVerdict = { ...api, getConversationAttention: vi.fn().mockResolvedValue({
      ai_reply_state: 'no_reply_needed', ai_reply_message_id: 'm1', ai_reply_message_body: 'Спасибо!',
    }) };
    const view = (pulse: number, body = 'Спасибо!') => (
      <AiReplyHint conversationId="v" artistId="a" clientId="c" pulse={pulse} api={withVerdict} language="ru"
        messages={[{ id: 'm1', direction: 'inbound', message_type: 'text', body }]} />
    );
    const { rerender } = render(view(0));
    expect(await screen.findByText(NO_REPLY)).toBeTruthy();
    expect(screen.getByText('Мнение AI по последнему сообщению с учётом переписки: ответ не нужен.')).toBeTruthy();
    rerender(view(1));
    expect(await screen.findByText('AI ещё не оценил последние сообщения.')).toBeTruthy();
    rerender(view(2));
    expect(await screen.findByText(NO_REPLY)).toBeTruthy();
    rerender(view(3));
    await waitFor(() => expect(screen.queryByText(NO_REPLY)).toBeNull());
    rerender(view(4));
    expect(await screen.findByText(NO_REPLY)).toBeTruthy();
    // The same message, edited: hidden before the server has answered.
    rerender(view(4, 'Спасибо! А можно перенести?'));
    expect(screen.queryByText(NO_REPLY)).toBeNull();
    // Back to the earlier text: still hidden until a new read succeeds.
    rerender(view(4));
    expect(screen.queryByText(NO_REPLY)).toBeNull();
    rerender(view(5));
    expect(await screen.findByText(NO_REPLY)).toBeTruthy();
    // A re-check that never returns does not keep the old answer alive.
    now.mockReturnValue(31_000);
    rerender(view(6));
    expect(screen.queryByText(NO_REPLY)).toBeNull();
    now.mockRestore();
  });

  it('drops the message line for a stale assessment or an acknowledgement on screen', async () => {
    const LINE = /AI opinion on the latest message here/;
    const api = {
      getClientAiState: vi.fn().mockResolvedValueOnce(ready('no_action'))
        .mockResolvedValue(ready('no_action', { is_stale: true })),
      // Read just before the other channel moved.
      getConversationAttention: vi.fn().mockResolvedValue({
        ai_reply_state: 'no_reply_needed', ai_reply_message_id: 'm1', ai_reply_message_body: 'Thanks!',
      }),
    };
    const view = (pulse: number, handledOutsideCrm = false) => (
      <AiReplyHint conversationId="v" artistId="a" clientId="c" pulse={pulse} api={api} language="en"
        handledOutsideCrm={handledOutsideCrm}
        messages={[{ id: 'm1', direction: 'inbound', message_type: 'text', body: 'Thanks!' }]} />
    );
    const { rerender } = render(view(0));
    expect(await screen.findByText(LINE)).toBeTruthy();
    rerender(view(0, true));
    expect(screen.queryByText(LINE)).toBeNull();
    rerender(view(1));
    expect(await screen.findByText('AI has not assessed the latest messages yet.')).toBeTruthy();
    expect(screen.queryByText(LINE)).toBeNull();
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
