// Sending a reply is queued on the server under a request id. If the answer is
// lost after the commit, only the same id stops the client getting it twice.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { LINKED_CONVERSATION_ID, renderWithSession } from './fixtures';

const LOST = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
const queued = (extra: Record<string, unknown> = {}) => ({ data: { status: 'queued', replayed: false, ...extra }, error: null });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, issues: [] })));
});
afterEach(() => vi.unstubAllGlobals());

async function composer(answers: { data: unknown; error: unknown }[]) {
  const ids: string[] = [];
  renderWithSession(<App />, {
    role: 'booking_manager',
    path: `/inbox/${LINKED_CONVERSATION_ID}`,
    rpcHandlers: {
      queue_communication_message: (args) => {
        ids.push(String(args?.p_request_id));
        return answers.length > 1 ? answers.shift()! : answers[0];
      },
    },
  });
  const box = await screen.findByPlaceholderText('Write a reply…') as HTMLTextAreaElement;
  const form = box.closest('form')!;
  const idle = () => waitFor(() => expect(form.querySelector('button[type="submit"]')).toBeEnabled());
  /** The first submit asks for the review, the second sends what was reviewed. */
  const send = async (text: string) => {
    if (box.value !== text) {
      fireEvent.change(box, { target: { value: text } });
      await idle();
      fireEvent.submit(form);
    }
    await idle();
    const before = ids.length;
    fireEvent.submit(form);
    await waitFor(() => expect(ids).toHaveLength(before + 1));
  };
  return { ids, box, send };
}

describe('a reply whose answer was lost', () => {
  it('is retried under the same request id, and a later identical reply is new', async () => {
    const view = await composer([LOST, queued({ replayed: true }), queued()]);
    await view.send('See you on Friday.');
    await screen.findByRole('alert');
    expect(view.box.value).toBe('See you on Friday.');

    await view.send('See you on Friday.');
    await waitFor(() => expect(view.box.value).toBe(''));
    await view.send('See you on Friday.');
    expect(view.ids[1]).toBe(view.ids[0]);
    expect(view.ids[2]).not.toBe(view.ids[0]);
  });

  it('gives edited text its own id and keeps the first for the original words', async () => {
    const view = await composer([LOST]);
    await view.send('Friday at 3.');
    await screen.findByRole('alert');
    await view.send('Friday at 4.');
    await screen.findByRole('alert');
    await view.send('Friday at 3.');
    expect(view.ids[1]).not.toBe(view.ids[0]);
    expect(view.ids[2]).toBe(view.ids[0]);
  });

  it('keeps it after a different reply went through', async () => {
    const view = await composer([LOST, queued(), queued({ replayed: true })]);
    await view.send('Friday at 3.');
    await screen.findByRole('alert');
    await view.send('Bring a reference photo.');
    await waitFor(() => expect(view.box.value).toBe(''));
    await view.send('Friday at 3.');
    expect(view.ids[2]).toBe(view.ids[0]);
    expect(view.ids[1]).not.toBe(view.ids[0]);
  });

  it('does not treat a replay of a failed message as sent', async () => {
    const view = await composer([LOST, queued({ replayed: true, status: 'failed' }), queued()]);
    await view.send('See you on Friday.');
    await screen.findByRole('alert');
    await view.send('See you on Friday.');
    expect(await screen.findByText(/was not delivered/)).toBeInTheDocument();
    expect(view.box.value).toBe('See you on Friday.');

    await view.send('See you on Friday.');
    expect(view.ids[2]).not.toBe(view.ids[0]);
  });
});
