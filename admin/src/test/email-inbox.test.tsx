// Email inside the unified Inbox.
//
// Email joins the same work queue without pretending to be a messaging channel.
// The Inbox itself is driven by stored CRM delivery state; live Gmail history is
// fetched only when the operator opens one linked email conversation.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import {
  CLIENT_ID,
  ENQUIRY_ID,
  KRISTINA_ARTIST_ID,
  PROJECT_ID,
  VLADIMIR_ARTIST_ID,
  renderWithSession,
} from './fixtures';

const DRAFT_ID = 'd1111111-1111-4111-8111-111111111111';
const FAILED_ID = 'd2222222-2222-4222-8222-222222222222';
const SENT_ID = 'd3333333-3333-4333-8333-333333333333';

function email(overrides: Record<string, unknown> = {}) {
  return {
    id: DRAFT_ID,
    artist_id: VLADIMIR_ARTIST_ID,
    status: 'draft',
    to_email: 'diana@example.com',
    subject: 'Your deposit for the raven sleeve',
    body: 'Hi Diana, here is the deposit link for your first session.',
    created_by_kind: 'system',
    created_at: '2026-07-01T09:00:00Z',
    client_id: CLIENT_ID,
    enquiry_id: ENQUIRY_ID,
    project_id: PROJECT_ID,
    approved_at: null,
    sent_at: null,
    failed_at: null,
    error_code: null,
    ...overrides,
  };
}

describe('email in the inbox list', () => {
  it('puts an unapproved draft in the same queue as an unanswered message', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: '/inbox',
      emailMessages: [email({ created_by_kind: 'human' })],
    });

    // The messaging conversation and the email thread are both present, each
    // labelled with the channel it actually came from.
    expect(await screen.findByText('Can we move Friday?')).toBeInTheDocument();
    expect(screen.getByText('Your deposit for the raven sleeve')).toBeInTheDocument();
    expect(screen.getAllByText('Email').length).toBeGreaterThan(0);
    expect(screen.getByText('Draft to approve')).toBeInTheDocument();
  });

  it('names the client rather than the address when the CRM knows them', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/inbox', emailMessages: [email()] });
    await screen.findByText('Your deposit for the raven sleeve');
    expect(screen.getAllByText('Fixture Client').length).toBeGreaterThan(0);
  });

  it('keeps an address the CRM has never seen out of the working queue', async () => {
    // The same boundary as messaging, applied to the other family. An email
    // with neither a client nor an enquiry has not reached a CRM record, so it
    // is not a job the operator is behind on.
    //
    // The CRM writes its own drafts against a client or an enquiry, so this
    // costs no real outbound work; what it excludes is mail that arrived
    // without context.
    renderWithSession(<App />, {
      role: 'owner',
      path: '/inbox',
      emailMessages: [
        email(),
        email({
          id: FAILED_ID,
          client_id: null,
          enquiry_id: null,
          project_id: null,
          to_email: 'stranger@example.com',
          subject: 'Unrecognised correspondence',
        }),
      ],
    });
    await screen.findByText('Your deposit for the raven sleeve');
    expect(screen.queryByText('stranger@example.com')).not.toBeInTheDocument();
    expect(screen.queryByText('Unrecognised correspondence')).not.toBeInTheDocument();
  });

  it('never labels an email as a reply the client is waiting on', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: '/inbox',
      emailMessages: [email({ created_by_kind: 'human' })],
    });
    const row = (await screen.findByText('Your deposit for the raven sleeve')).closest('a');
    expect(row).not.toBeNull();
    // Inbox prioritisation is based on CRM delivery state. Live Gmail is loaded
    // only in the conversation detail, so the list never guesses direction.
    expect(within(row as HTMLElement).queryByText('Needs reply')).not.toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('Draft to approve')).toBeInTheDocument();
  });

  it('shows both families together under Needs reply, and only those waiting', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: '/inbox',
      emailMessages: [
        email({ created_by_kind: 'human' }),
        email({
          id: SENT_ID,
          status: 'sent',
          sent_at: '2026-07-01T10:00:00Z',
          client_id: null,
          enquiry_id: null,
          project_id: null,
          to_email: 'done@example.com',
          subject: 'Your appointment is confirmed',
        }),
      ],
    });
    await screen.findByText('Your deposit for the raven sleeve');

    fireEvent.click(screen.getByRole('button', { name: /^Needs reply/ }));

    await waitFor(() => expect(screen.queryByText('Thanks, see you then')).not.toBeInTheDocument());
    // The unanswered Instagram thread and the unapproved draft, together.
    expect(screen.getByText('Can we move Friday?')).toBeInTheDocument();
    expect(screen.getByText('Your deposit for the raven sleeve')).toBeInTheDocument();
    // A sent email is finished work and drops out.
    expect(screen.queryByText('Your appointment is confirmed')).not.toBeInTheDocument();
  });

  it('keeps a paused machine draft out of the Needs reply queue', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/inbox', emailMessages: [email()] });
    await screen.findByText('Your deposit for the raven sleeve');

    fireEvent.click(screen.getByRole('button', { name: /^Needs reply/ }));

    await waitFor(() => {
      expect(screen.queryByText('Your deposit for the raven sleeve')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Can we move Friday?')).toBeInTheDocument();
  });

  it('leaves a retired AI reply draft out of the inbox entirely', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: '/inbox',
      emailMessages: [
        email({ created_by_kind: 'ai', ai_intake_job_id: 'job-1' }),
        email({ id: 'ai-cancelled', created_by_kind: 'ai', status: 'cancelled', ai_intake_job_id: 'job-2' }),
      ],
    });
    await screen.findByText('Can we move Friday?');
    expect(screen.queryByText('Your deposit for the raven sleeve')).not.toBeInTheDocument();
  });

  it('filters to email alone without losing the messaging channels from the tabs', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/inbox', emailMessages: [email()] });
    await screen.findByText('Can we move Friday?');

    fireEvent.click(screen.getByRole('tab', { name: 'Email' }));
    await waitFor(() => expect(screen.queryByText('Can we move Friday?')).not.toBeInTheDocument());
    expect(screen.getByText('Your deposit for the raven sleeve')).toBeInTheDocument();
  });

  it('keeps the inbox usable when email cannot be read at all', async () => {
    // A revoked Gmail integration, a policy change or an outage must not take
    // the messaging queue down with it.
    renderWithSession(<App />, {
      role: 'owner',
      path: '/inbox',
      failTable: 'email_messages',
    });

    expect(await screen.findByText('Can we move Friday?')).toBeInTheDocument();
    expect(screen.getByText('Email conversations could not be loaded.')).toBeInTheDocument();
  });

  it('scopes email to the selected artist like every other row', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: '/inbox',
      accessibleArtistIds: [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID],
      emailMessages: [email({ artist_id: KRISTINA_ARTIST_ID, to_email: 'kristina-client@example.com', client_id: null, enquiry_id: null })],
    });
    await screen.findByText('Can we move Friday?');

    const scope = await screen.findByRole('combobox', { name: 'Artist' });
    fireEvent.change(scope, { target: { value: VLADIMIR_ARTIST_ID } });

    await waitFor(() => {
      expect(screen.queryByText('kristina-client@example.com')).not.toBeInTheDocument();
    });
  });
});

describe('an email conversation', () => {
  it('offers mailbox history from an enquiry without a stored outbound email', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/enquiries/${ENQUIRY_ID}`, emailMessages: [] });
    expect(await screen.findByRole('link', { name: 'Open email conversation' }))
      .toHaveAttribute('href', `#/inbox/email/client-${CLIENT_ID}-artist-${VLADIMIR_ARTIST_ID}`);
  });
  it('does not request provider history for an inaccessible client', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderWithSession(<App />, { role: 'owner', path: '/inbox/email/client-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
      expect(await screen.findByText('That email conversation is not here')).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it.each(['enquiry-linked', 'gmail-only'])('opens a client key with %s correspondence', async (source) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json({
      client_id: CLIENT_ID, threads: [{ subject: 'About your tattoo design', message_count: 1,
        messages: [{ from: 'diana@example.com', to: 'studio@example.test',
          subject: 'About your tattoo design', timestamp: '2026-10-02T08:34:56Z',
          body: 'Happy to simplify the concept.', direction: 'inbound', untrusted_content: true }],
        untrusted_content: true }], untrusted_content: true,
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderWithSession(<App />, { role: 'owner', path: `/inbox/email/client-${CLIENT_ID}`,
        emailMessages: source === 'enquiry-linked' ? [email({ status: 'sent' })] : [] });
      expect(await screen.findByText('Happy to simplify the concept.')).toBeInTheDocument();
      expect(screen.queryByText('That email conversation is not here')).not.toBeInTheDocument();
      const gmailCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes('gmail.vishartattoo.com'));
      expect(gmailCalls).toHaveLength(1);
      expect(String(gmailCalls[0]?.[0])).toContain(`/clients/${CLIENT_ID}/gmail/history`);
      if (source === 'enquiry-linked') expect(screen.getAllByRole('link', { name: 'Open enquiry' })[0])
        .toHaveAttribute('href', `#/enquiries/${ENQUIRY_ID}`);
    } finally { vi.unstubAllGlobals(); }
  });
  it('keeps the client, enquiry and project context on screen', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({ created_by_kind: 'human' })],
    });

    // The header names the person; the subject stays on the letter itself.
    expect(await screen.findByRole('heading', { level: 2, name: 'Fixture Client' })).toBeInTheDocument();
    expect(screen.getAllByText('Your deposit for the raven sleeve').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Open client' })[0]).toHaveAttribute('href', `#/clients/${CLIENT_ID}`);
    expect(screen.getAllByRole('link', { name: 'Open enquiry' })[0]).toHaveAttribute('href', `#/enquiries/${ENQUIRY_ID}`);
    expect(screen.getByRole('link', { name: 'Open project' })).toHaveAttribute('href', `#/projects/${PROJECT_ID}`);
  });

  it('hides an automatically generated approval card while the AI consultant is paused', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email()],
    });

    expect(await screen.findByRole('heading', { level: 2, name: 'Fixture Client' })).toBeInTheDocument();
    expect(screen.queryByText('Waiting for your approval')).not.toBeInTheDocument();
    expect(screen.queryByText('Hi Diana, here is the deposit link for your first session.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve and send' })).not.toBeInTheDocument();
  });

  it('offers approval for a human draft rather than a direct-send composer', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({ created_by_kind: 'human' })],
    });

    expect(await screen.findByText('Waiting for your approval')).toBeInTheDocument();
    expect(screen.getByText('Hi Diana, here is the deposit link for your first session.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check before sending' })).toBeInTheDocument();
    // The CRM has no direct-send path, so this screen must not grow one.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('approves a human draft through the audited RPC, once the operator agrees', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    // The API captures its fetch implementation when SessionProvider is built.
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, issues: [] })));
    renderWithSession(<App />, {
      role: 'owner',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({ created_by_kind: 'human' })],
      rpcCalls,
    });

    // First click only checks the draft; the owner has not approved it.
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Check before sending' }));
      expect(rpcCalls.find((entry) => entry.name === 'approve_email_draft')).toBeUndefined();
      fireEvent.click(await screen.findByRole('button', { name: 'Approve and send' }));
    } finally { vi.unstubAllGlobals(); }
    // Approval is still a separate consequential action in a dialog.
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve and send' }));

    await waitFor(() => {
      expect(rpcCalls).toContainEqual({
        name: 'approve_email_draft',
        args: { p_email_message_id: DRAFT_ID },
      });
    });
  });

  it('explains a failed send instead of offering approval again', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({
        id: FAILED_ID,
        status: 'failed',
        failed_at: '2026-07-01T09:30:00Z',
        error_code: 'gmail_oauth_expired',
      })],
    });

    const failed = await screen.findByText('This did not send');
    const page = failed.closest('.card, section') ?? document.body;
    expect(within(page as HTMLElement).queryByRole('button', { name: 'Approve and send' }))
      .not.toBeInTheDocument();
    // The raw provider code stays out of the operator's way, as it does on the
    // calendar row.
    expect(screen.queryByText(/gmail_oauth_expired/)).not.toBeInTheDocument();
  });

  it('tells a booking manager a human-draft approval is not theirs, rather than failing on press', async () => {
    renderWithSession(<App />, {
      role: 'booking_manager',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({ created_by_kind: 'human' })],
    });

    const notice = await screen.findByText('Only the studio owner can approve an email for sending.');
    const page = notice.closest('.card, section') ?? document.body;
    expect(within(page as HTMLElement).queryByRole('button', { name: 'Approve and send' }))
      .not.toBeInTheDocument();
  });

  it('is reachable from the enquiry without duplicating the approval there', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: `/enquiries/${ENQUIRY_ID}`,
      emailMessages: [email({ created_by_kind: 'human' })],
    });

    const open = await screen.findByRole('link', { name: 'Open email conversation' });
    expect(open).toHaveAttribute('href', `#/inbox/email/enquiry-${ENQUIRY_ID}`);
    // The enquiry says email exists and points at it. Approving happens in one
    // place, so there is never a second copy of the same draft to act on.
    expect(screen.queryByRole('button', { name: 'Approve and send' })).not.toBeInTheDocument();
    expect(screen.getByText('Draft to approve')).toBeInTheDocument();
  });

  it('shows live Gmail replies inside the CRM while keeping sending read-only', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      enquiry_id: ENQUIRY_ID,
      threads: [{
        thread_context_id: '96340000-0000-4000-8000-000000000001',
        subject: 'Your deposit for the raven sleeve',
        message_count: 1,
        messages: [{
          from: 'diana@example.com',
          to: 'studio@example.test',
          subject: 'Your deposit for the raven sleeve',
          timestamp: '2026-08-31T10:00:00.000Z',
          body: 'Thanks, I have received the deposit link.',
          direction: 'inbound',
          untrusted_content: true,
        }],
        untrusted_content: true,
      }],
      untrusted_content: true,
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderWithSession(<App />, {
        role: 'owner',
        path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
        emailMessages: [email()],
      });

      // One chronological conversation: the client's mailbox reply sits in
      // the same stream as the CRM's own letters.
      const reply = await screen.findByText('Thanks, I have received the deposit link.');
      expect(reply.closest('.chat-bubble-row')).toHaveClass('inbound');
      // The reply field is open under the conversation, and for the owner
      // "Send" queues the letter through the protected outbox.
      expect(screen.getByPlaceholderText('Write a letter…')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Write a letter' })).not.toBeInTheDocument();
      expect(screen.getByText(/Send queues your letter through the protected CRM outbox/)).toBeInTheDocument();
      expect(fetchMock.mock.calls.filter((call) => String((call as unknown[])[0]).includes('gmail.vishartattoo.com'))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads the mailbox once, by client, for a thread that names no enquiry', async () => {
    // This is the shape every stored email in production actually has: a
    // deposit receipt written against the client, with no enquiry on it. Those
    // threads used to show no mailbox history at all, which is why Gmail
    // correspondence appeared to exist nowhere in the CRM.
    //
    // It is read by CLIENT, exactly once. Gmail matches on the client's
    // address, so asking about each of a client's enquiries in turn would
    // return the same conversation repeatedly - and the enquiry route records
    // thread context keyed by (artist, enquiry, provider thread), so each pass
    // would bind the same Gmail thread to a different enquiry.
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === 'gmail.vishartattoo.com') calls.push(url.pathname);
      return Response.json({
        client_id: CLIENT_ID,
        threads: [{
          subject: 'Raven sleeve',
          message_count: 1,
          messages: [{
            from: 'diana@example.com',
            to: 'studio@example.test',
            subject: 'Raven sleeve',
            timestamp: '2026-08-31T10:00:00.000Z',
            body: 'Is Friday still free?',
            direction: 'inbound',
            untrusted_content: true,
          }],
          untrusted_content: true,
        }],
        untrusted_content: true,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderWithSession(<App />, {
        role: 'owner',
        path: `/inbox/email/client-${CLIENT_ID}`,
        emailMessages: [email({ enquiry_id: null })],
      });

      expect(await screen.findByText('Is Friday still free?')).toBeInTheDocument();
      expect(calls).toEqual([`/v1/operator/clients/${CLIENT_ID}/gmail/history`]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not ask the enquiry route once per enquiry when a client has several', async () => {
    // The duplication hazard, stated as a test. Three enquiries for one client,
    // and the CRM still makes exactly one mailbox request - which is not the
    // enquiry route at all, so there is no enquiry for a thread context to be
    // bound to and nothing that could bind the same conversation twice.
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === 'gmail.vishartattoo.com') calls.push(url.pathname);
      return Response.json({
        client_id: CLIENT_ID,
        threads: [{
          subject: 'Raven sleeve',
          message_count: 1,
          messages: [{
            from: 'diana@example.com',
            to: 'studio@example.test',
            subject: 'Raven sleeve',
            timestamp: '2026-08-31T10:00:00.000Z',
            body: 'Only once, please',
            direction: 'inbound',
            untrusted_content: true,
          }],
          untrusted_content: true,
        }],
        untrusted_content: true,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderWithSession(<App />, {
        role: 'owner',
        path: `/inbox/email/client-${CLIENT_ID}`,
        emailMessages: [email({ enquiry_id: null })],
        extraEnquiries: [
          { id: 'ee000000-0000-4000-8000-000000000001' },
          { id: 'ee000000-0000-4000-8000-000000000002' },
        ],
      });

      expect(await screen.findByText('Only once, please')).toBeInTheDocument();
      expect(calls).toHaveLength(1);
      expect(calls.some((path) => path.includes('/enquiries/'))).toBe(false);
      // One conversation, rendered once.
      expect(screen.getAllByText('Only once, please')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('writing an email from Messages', () => {
  const DRAFT_ID = 'd1d1d1d1-0000-4000-8000-000000000001';

  it('sends the owner\'s letter at once through draft creation and approval', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, {
      role: 'owner',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({ status: 'sent', created_by_kind: 'human' })],
      rpcCalls,
      rpcHandlers: { create_email_draft: () => ({ data: DRAFT_ID, error: null }), approve_email_draft: () => ({ data: {}, error: null }) },
    });
    expect(await screen.findByLabelText('Subject')).toHaveValue('Re: Your deposit for the raven sleeve');
    fireEvent.change(screen.getByPlaceholderText('Write a letter…'), { target: { value: 'See you on Friday.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(rpcCalls.find((call) => call.name === 'approve_email_draft')).toBeDefined());
    const create = rpcCalls.findIndex((entry) => entry.name === 'create_email_draft');
    const approve = rpcCalls.findIndex((entry) => entry.name === 'approve_email_draft');
    expect(create).toBeGreaterThanOrEqual(0);
    expect(approve).toBeGreaterThan(create);
    expect(rpcCalls[create].args).toMatchObject({
      p_subject: 'Re: Your deposit for the raven sleeve',
      p_body: 'See you on Friday.',
      p_enquiry_id: ENQUIRY_ID,
      p_created_by_kind: 'human',
    });
    expect(rpcCalls[approve].args).toEqual({ p_email_message_id: DRAFT_ID });
    expect(await screen.findByText('Letter queued for sending.')).toBeInTheDocument();
  });

  it('keeps the letter as a draft and says so when sending is refused', async () => {
    renderWithSession(<App />, {
      role: 'owner',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({ status: 'sent', created_by_kind: 'human' })],
      rpcHandlers: {
        create_email_draft: () => ({ data: DRAFT_ID, error: null }),
        approve_email_draft: () => ({ data: null, error: { code: '42501', message: 'denied' } }),
      },
    });
    fireEvent.change(await screen.findByPlaceholderText('Write a letter…'), { target: { value: 'See you on Friday.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/saved as a draft but not sent/)).toBeInTheDocument();
  });

  it('lets a booking manager only save a draft for the owner to approve', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, {
      role: 'booking_manager',
      path: `/inbox/email/enquiry-${ENQUIRY_ID}`,
      emailMessages: [email({ status: 'sent', created_by_kind: 'human' })],
      rpcCalls,
    });
    fireEvent.change(await screen.findByPlaceholderText('Write a letter…'), { target: { value: 'See you on Friday.' } });
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(rpcCalls.find((call) => call.name === 'create_email_draft')).toBeDefined());
    expect(rpcCalls.find((entry) => entry.name === 'approve_email_draft')).toBeUndefined();
    expect(screen.getByText(/Sending goes only through draft approval/)).toBeInTheDocument();
  });
});
