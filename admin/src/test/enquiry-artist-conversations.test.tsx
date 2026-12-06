import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import {
  CLIENT_ID, CONVERSATIONS, ENQUIRY_ID, KRISTINA_ARTIST_ID,
  LINKED_CONVERSATION_ID, VLADIMIR_ARTIST_ID, renderWithSession,
} from './fixtures';

const linked = CONVERSATIONS.find((row) => row.id === LINKED_CONVERSATION_ID)!;
const otherArtist = {
  ...linked, id: 'other-artist', artist_id: KRISTINA_ARTIST_ID,
  enquiry_id: null, channel: 'instagram', last_message_at: '2026-08-20T09:00:00Z',
};
const sameArtist = {
  ...linked, id: 'same-artist', enquiry_id: null,
  last_message_at: '2026-08-19T09:00:00Z',
};

describe('artist-scoped enquiry conversations', () => {
  it('queries by client and artist and prefers the enquiry-linked thread', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID, queryCalls,
      conversations: [otherArtist, sameArtist, linked],
    });
    expect(await screen.findByRole('link', { name: 'Reply to client' }))
      .toHaveAttribute('href', '#/inbox/' + LINKED_CONVERSATION_ID);
    expect(queryCalls).toContainEqual({
      table: 'communication_conversations', method: 'eq', args: ['client_id', CLIENT_ID],
    });
    expect(queryCalls).toContainEqual({
      table: 'communication_conversations', method: 'eq', args: ['artist_id', VLADIMIR_ARTIST_ID],
    });
    expect(document.querySelector('a[href="#/inbox/other-artist"]')).toBeNull();
  });

  it('prefers an older unanswered thread on this enquiry over newer answered or unrelated threads', async () => {
    const waiting = {
      ...linked, id: 'waiting-on-enquiry', channel: 'instagram',
      last_message_at: '2026-08-17T09:00:00Z',
      last_inbound_at: '2026-08-17T09:00:00Z', last_outbound_at: null,
      operator_read_at: '2026-08-17T09:01:00Z',
    };
    const unrelated = {
      ...sameArtist, id: 'unrelated-waiting', enquiry_id: 'different-enquiry',
      last_message_at: '2026-08-21T09:00:00Z',
      last_inbound_at: '2026-08-21T09:00:00Z', last_outbound_at: null,
    };
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID,
      conversations: [unrelated, otherArtist, linked, waiting],
    });
    expect(await screen.findByRole('link', { name: 'Reply to client' }))
      .toHaveAttribute('href', '#/inbox/waiting-on-enquiry');
    expect(screen.getByText('A message on this enquiry is awaiting a reply.')).toBeInTheDocument();
  });

  it('does not assign another enquiry’s unanswered message to the current enquiry', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID,
      conversations: [linked, {
        ...sameArtist, enquiry_id: 'different-enquiry',
        last_inbound_at: '2026-08-19T09:00:00Z', last_outbound_at: null,
      }],
    });
    expect(await screen.findByRole('link', { name: 'Reply to client' }))
      .toHaveAttribute('href', '#/inbox/' + LINKED_CONVERSATION_ID);
    expect(screen.queryByText('A message on this enquiry is awaiting a reply.')).not.toBeInTheDocument();
  });

  it('falls back to a linked conversation in the same artist account', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID,
      conversations: [otherArtist, sameArtist],
    });
    expect(await screen.findByRole('link', { name: 'Reply to client' }))
      .toHaveAttribute('href', '#/inbox/same-artist');
  });

  it('does not expose another artist conversation when it is the only thread', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID, conversations: [otherArtist],
    });
    await screen.findByRole('heading', { level: 2, name: 'Fixture Client' });
    expect(document.querySelector('a[href="#/inbox/other-artist"]')).toBeNull();
  });
});


describe('partial channel history', () => {
  it('keeps known native conversations when the email read fails', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID,
      failTable: 'email_messages', conversations: [linked], queryCalls,
    });
    expect(await screen.findByText(/Email history could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reply to client' }))
      .toHaveAttribute('href', '#/inbox/' + LINKED_CONVERSATION_ID);
    expect(screen.queryByText(/WhatsApp and Instagram history could not be loaded/)).not.toBeInTheDocument();
    const before = queryCalls.filter(call => call.table === 'email_messages' && call.method === 'eq' && call.args[0] === 'enquiry_id').length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry conversation history' }));
    await waitFor(() => expect(queryCalls.filter(call => call.table === 'email_messages' && call.method === 'eq' && call.args[0] === 'enquiry_id').length).toBeGreaterThan(before));
  });

  it('marks unavailable native history rather than showing a confirmed zero', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID,
      failTable: 'communication_conversations',
    });
    expect(await screen.findByText(/WhatsApp and Instagram history could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText(/Email history could not be loaded/)).not.toBeInTheDocument();
    expect(document.querySelector('#enquiry-whatsapp .collapsed-section-count')).toHaveTextContent('?');
  });

  it('does not show an unavailable warning for a successful empty history', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries/' + ENQUIRY_ID,
      conversations: [], emailMessages: [],
    });
    await screen.findByRole('heading', { level: 2, name: 'Fixture Client' });
    expect(screen.queryByRole('button', { name: 'Retry conversation history' })).not.toBeInTheDocument();
    expect(document.querySelector('#enquiry-whatsapp .collapsed-section-count')).toHaveTextContent('0');
  });
});
