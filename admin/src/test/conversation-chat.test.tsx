// The conversation screen as a chat: bubbles by direction, on-request
// translation that never replaces the original, and a reply translation that
// only fills the composer. Nothing here sends anything.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { CONVERSATION_MESSAGES, LINKED_CONVERSATION_ID, renderWithSession } from './fixtures';

function stubWorker(translations: Record<string, string>) {
  const posts: { url: string; body: any }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'OPTIONS') return new Response(null, { status: 204 });
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    posts.push({ url, body });
    if (url.endsWith('/crm/message-translate')) {
      return Response.json({ ok: true, translation: translations[body.target] });
    }
    return Response.json({ ok: true, issues: [] });
  });
  vi.stubGlobal('fetch', fetchMock);
  return posts;
}

describe('conversation chat', () => {
  it('renders the client on the left and translates on request, keeping the original', async () => {
    const posts = stubWorker({ ru: 'Вы делаете перекрытия?' });
    try {
      renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}` });
      const original = await screen.findByText('Do you do cover ups?');
      expect(original.closest('.chat-bubble-row')).toHaveClass('inbound');

      fireEvent.click(await screen.findByRole('button', { name: 'Translate' }));
      expect(await screen.findByText('Вы делаете перекрытия?')).toBeInTheDocument();
      expect(screen.getByText('Do you do cover ups?')).toBeInTheDocument();

      const call = posts.find((entry) => entry.url.endsWith('/crm/message-translate'));
      expect(call?.body).toEqual({ conversation_id: LINKED_CONVERSATION_ID, target: 'ru', text: 'Do you do cover ups?' });
    } finally { vi.unstubAllGlobals(); }
  });

  it('translates the reply into the composer and can restore it, without sending', async () => {
    const posts = stubWorker({ en: 'Yes, we do cover-ups.' });
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    try {
      renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}`, rpcCalls });
      const box = await screen.findByPlaceholderText('Write a reply…');
      fireEvent.change(box, { target: { value: 'Да, делаем перекрытия.' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Translate my reply to English' }));

      await waitFor(() => expect(box).toHaveValue('Yes, we do cover-ups.'));
      expect(posts.find((entry) => entry.url.endsWith('/crm/message-translate'))?.body.target).toBe('en');
      expect(rpcCalls.find((entry) => entry.name === 'queue_communication_message')).toBeUndefined();

      fireEvent.click(screen.getByRole('button', { name: 'Restore my text' }));
      expect(box).toHaveValue('Да, делаем перекрытия.');
    } finally { vi.unstubAllGlobals(); }
  });

  it('refuses a reply translation over the composer limit instead of cutting it', async () => {
    stubWorker({ en: `See you on Friday at 3pm. ${'x'.repeat(1000)} The deposit is £100.` });
    try {
      renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}` });
      const box = await screen.findByPlaceholderText('Write a reply…');
      fireEvent.change(box, { target: { value: 'Длинный ответ.' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Translate my reply to English' }));

      expect(await screen.findByText(/longer than 1,000 characters/)).toBeInTheDocument();
      expect(box).toHaveValue('Длинный ответ.');
    } finally { vi.unstubAllGlobals(); }
  });

  it('drops a reply translation that arrives after the operator kept typing', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'OPTIONS') return new Response(null, { status: 204 });
      if (String(input).endsWith('/crm/message-translate')) {
        await gate;
        return Response.json({ ok: true, translation: 'Yes, we do cover-ups.' });
      }
      return Response.json({ ok: true, issues: [] });
    }));
    try {
      renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}` });
      const box = await screen.findByPlaceholderText('Write a reply…');
      fireEvent.change(box, { target: { value: 'Да, делаем.' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Translate my reply to English' }));
      fireEvent.change(box, { target: { value: 'Да, делаем перекрытия по пятницам.' } });
      release?.();

      await waitFor(() => expect(screen.getByRole('button', { name: 'Translate my reply to English' })).not.toBeDisabled());
      expect(box).toHaveValue('Да, делаем перекрытия по пятницам.');
      expect(screen.queryByRole('button', { name: 'Restore my text' })).not.toBeInTheDocument();
    } finally { vi.unstubAllGlobals(); }
  });

  it('hides translation when the Worker does not serve it', async () => {
    renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}` });
    await screen.findByText('Do you do cover ups?');
    expect(screen.queryByRole('button', { name: 'Translate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Translate my reply to English' })).not.toBeInTheDocument();
  });

  it('marks a new inbound message read only once the operator reaches it', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    const reads = () => rpcCalls.filter((entry) => entry.name === 'mark_communication_conversation_read').length;
    const root = document.documentElement;
    const height = Object.getOwnPropertyDescriptor(root, 'scrollHeight');
    const poll = () => document.dispatchEvent(new Event('visibilitychange'));
    const arrive = (id: string, body: string, minute: number) => {
      CONVERSATION_MESSAGES.push({ ...CONVERSATION_MESSAGES[0], id, body, created_at: `2026-08-18T09:${minute}:00Z` });
    };
    try {
      renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}`, rpcCalls });
      await screen.findByText('Do you do cover ups?');
      await waitFor(() => expect(reads()).toBe(1));

      // At the bottom: the new message is on screen, so it is read.
      arrive('b1111111-1111-4111-8111-111111111111', 'Is Friday free?', 10);
      poll();
      await screen.findByText('Is Friday free?');
      await waitFor(() => expect(reads()).toBe(2));

      // Scrolled up: the next one stays unread until the operator jumps to it.
      Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 5000 });
      fireEvent.scroll(window);
      arrive('c1111111-1111-4111-8111-111111111111', 'Or Saturday?', 20);
      poll();
      await screen.findByText('Or Saturday?');
      const jump = await screen.findByRole('button', { name: 'Jump to the latest message' });
      expect(reads()).toBe(2);
      fireEvent.click(jump);
      await waitFor(() => expect(reads()).toBe(3));
    } finally {
      CONVERSATION_MESSAGES.splice(1);
      if (height) Object.defineProperty(root, 'scrollHeight', height);
      else delete (root as { scrollHeight?: number }).scrollHeight;
    }
  });
});
