// Client photos and voice-note transcripts in the chat (specs/messages-media).
// A stored photo shows as a thumbnail from a short-lived signed URL of the
// private media bucket; an arriving one shows a placeholder; a transcript is
// labelled so it is never mistaken for typed text.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { App } from '../App';
import { createCommunicationsApi } from '../lib/communications-api';
import type { CrmClient } from '../lib/api';
import { CONVERSATION_MESSAGES, LINKED_CONVERSATION_ID, renderWithSession } from './fixtures';

const ARTIST = '11111111-1111-4111-8111-111111111111';
const PHOTO_ID = 'b1111111-1111-4111-8111-111111111111';
const PHOTO_PATH = `artists/${ARTIST}/messages/${PHOTO_ID}.jpg`;
const original = [...CONVERSATION_MESSAGES];

function add(rows: Record<string, unknown>[]) {
  (CONVERSATION_MESSAGES as unknown as Record<string, unknown>[]).push(
    ...rows.map((row) => ({ ...CONVERSATION_MESSAGES[0], ...row })),
  );
}

afterEach(() => {
  CONVERSATION_MESSAGES.splice(0, CONVERSATION_MESSAGES.length, ...original);
});

describe('conversation media', () => {
  it('shows a stored photo, a pending placeholder and a labelled transcript', async () => {
    add([
      { id: PHOTO_ID, message_type: 'image', body: 'Like this one', attachments: [{ type: 'image' }],
        media_state: 'stored', media_path: PHOTO_PATH, created_at: '2026-08-18T09:06:00Z' },
      { id: 'b2222222-2222-4222-8222-222222222222', message_type: 'image', body: null, attachments: [{ type: 'image' }],
        media_state: 'pending', media_path: null, created_at: '2026-08-18T09:07:00Z' },
      { id: 'b3333333-3333-4333-8333-333333333333', message_type: 'audio', body: 'Can we move it to Friday?',
        attachments: [{ type: 'audio' }], media_state: 'stored', media_path: `artists/${ARTIST}/messages/b3333333-3333-4333-8333-333333333333.m4a`, created_at: '2026-08-18T09:08:00Z' },
      { id: 'b4444444-4444-4444-8444-444444444444', message_type: 'image', body: null, attachments: [{ type: 'image' }],
        media_state: 'unavailable', media_path: null, created_at: '2026-08-18T09:09:00Z' },
    ]);
    renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}` });

    const photo = await screen.findByRole('img', { name: 'Photo from the conversation' });
    expect(photo.getAttribute('src')).toContain(PHOTO_PATH);
    const photoBubble = photo.closest('.chat-bubble') as HTMLElement;
    expect(within(photoBubble).getByText('Like this one')).toBeInTheDocument();
    expect(within(photoBubble).queryByText('Photo')).not.toBeInTheDocument();

    expect(screen.getByText('Photo is loading…')).toBeInTheDocument();

    const transcript = screen.getByText('Can we move it to Friday?').closest('.chat-bubble') as HTMLElement;
    expect(within(transcript).getByText('Transcript')).toBeInTheDocument();
    const player=await within(transcript).findByLabelText('Open original voice note',{selector:'audio'});
    expect(player.getAttribute('src')).toContain('.m4a');
    expect(within(transcript).queryByRole('img')).not.toBeInTheDocument();

    // A photo that could not be fetched keeps its chip.
    expect(screen.getAllByText('Photo')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Open the photo' }));
    const viewer = await screen.findByRole('dialog', { name: 'Photo from the conversation' });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows a calm note when the photo cannot be signed for this operator', async () => {
    add([{ id: PHOTO_ID, message_type: 'image', body: null, attachments: [{ type: 'image' }],
      media_state: 'stored', media_path: PHOTO_PATH, created_at: '2026-08-18T09:06:00Z' }]);
    renderWithSession(<App />, { role: 'read_only', path: `/inbox/${LINKED_CONVERSATION_ID}` });
    expect(await screen.findByText('The photo could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Photo from the conversation' })).not.toBeInTheDocument();
  });
});

describe('expired photo URL', () => {
  it('signs once more when the image fails to load, then gives up', async () => {
    add([{ id: PHOTO_ID, message_type: 'image', body: null, attachments: [{ type: 'image' }],
      media_state: 'stored', media_path: PHOTO_PATH, created_at: '2026-08-18T09:06:00Z' }]);
    renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}` });
    const photo = await screen.findByRole('img', { name: 'Photo from the conversation' });
    fireEvent.error(photo);
    // Re-signed: the photo is still there, not replaced by the failure note.
    expect(await screen.findByRole('img', { name: 'Photo from the conversation' })).toBeInTheDocument();
    expect(screen.queryByText('The photo could not be loaded.')).not.toBeInTheDocument();
    fireEvent.error(screen.getByRole('img', { name: 'Photo from the conversation' }));
    expect(await screen.findByText('The photo could not be loaded.')).toBeInTheDocument();
  });
});

describe('messageMediaUrl', () => {
  function client(signed: string | null) {
    const calls: { bucket: string; path: string; seconds: number }[] = [];
    const fake = {
      storage: {
        from: (bucket: string) => ({
          createSignedUrl: async (path: string, seconds: number) => {
            calls.push({ bucket, path, seconds });
            return signed ? { data: { signedUrl: signed }, error: null } : { data: null, error: { message: 'denied' } };
          },
        }),
      },
    } as unknown as CrmClient;
    return { api: createCommunicationsApi(fake), calls };
  }

  it('signs only a media path of the accepted shape, from the media bucket', async () => {
    const { api, calls } = client('https://storage.example.test/signed');
    expect(await api.messageMediaUrl('../crm-files/x.jpg')).toBeNull();
    expect(await api.messageMediaUrl(`artists/${ARTIST}/messages/${PHOTO_ID}.gif`)).toBeNull();
    expect(calls).toHaveLength(0);

    const path = `artists/${ARTIST}/messages/c1111111-1111-4111-8111-111111111111.png`;
    expect(await api.messageMediaUrl(path)).toBe('https://storage.example.test/signed');
    expect(calls).toEqual([{ bucket: 'communication-media', path, seconds: 300 }]);

    // Reused while fresh; a deliberate open asks for a new one.
    await api.messageMediaUrl(path);
    expect(calls).toHaveLength(1);
    await api.messageMediaUrl(path, true);
    expect(calls).toHaveLength(2);
  });

  it('returns null when storage refuses', async () => {
    vi.useFakeTimers({ now: Date.now() + 3_600_000 });
    try {
      const { api } = client(null);
      expect(await api.messageMediaUrl(`artists/${ARTIST}/messages/d1111111-1111-4111-8111-111111111111.webp`)).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});
