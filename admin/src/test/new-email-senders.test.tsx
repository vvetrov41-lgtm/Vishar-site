import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NewEmailSendersPanel } from '../components/NewEmailSenders';

const artistId = 'a1111111-1111-4111-8111-111111111111';
const sender = {
  email: 'first@example.test', name: 'New Person', subject: 'Raven on forearm',
  received_at: '2026-12-20T10:00:00Z', message_count: 2,
  original_url: 'https://mail.google.com/mail/?authuser=studio%40example.test#search/from%3Afirst%40example.test',
};

describe('email from new people', () => {
  it('reads Gmail only when opened and creates an enquiry only after confirmation', async () => {
    const read = vi.fn(async () => ({ artist_id: artistId, senders: [sender], unread: 0, automated_hidden: 0, next_page_token: null }));
    const create = vi.fn(async () => ({
      enquiry_id: 'e', client_id: 'c', reference_number: 'VT-1001', intake_state: 'complete' as const,
      replayed: false, client_conflict: false, client_match_method: 'new',
    }));
    render(<NewEmailSendersPanel artistId={artistId} language="en" canCreate read={read} create={create} />);
    expect(read).not.toHaveBeenCalled();

    const details = screen.getByText('Email from new people').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    fireEvent.click(await screen.findByRole('button', { name: 'Create enquiry' }));
    expect(screen.getByRole('link', { name: 'Open the email in Gmail' }).getAttribute('href')).toBe(sender.original_url);
    expect(create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm enquiry' }));
    expect(await screen.findByText(/VT-1001/)).toBeTruthy();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      artistId, fullName: 'New Person', email: sender.email, idea: sender.subject,
    }));
    expect(screen.queryByText(sender.email)).toBeNull();
  });

  it('never reports an unread mailbox as empty', async () => {
    const read = vi.fn(async () => { throw new Error('gmail_provider_unavailable'); });
    render(<NewEmailSendersPanel artistId={artistId} language="en" canCreate read={read} create={vi.fn()} />);
    const details = screen.getByText('Email from new people').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not be checked/);
    expect(screen.queryByText(/No unknown senders/)).toBeNull();
  });
});
