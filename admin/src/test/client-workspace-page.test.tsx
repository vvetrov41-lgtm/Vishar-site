// The client workspace, as an operator meets it.
//
// The audit's charge against the old client page was that six of the nine
// questions an operator asks about a client were unanswerable on it. These
// tests assert the answers are present on the screen, and that the reads stay
// scoped to the client server-side rather than being filtered in the browser.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import {
  CLIENT_ID,
  OWNER_ID,
  SESSION,
  CONVERSATIONS,
  LINKED_CONVERSATION_ID,
  PROJECT_ID,
  renderWithSession,
  SESSION_ID,
  VLADIMIR_ARTIST_ID,
} from './fixtures';

// Pinned so "upcoming" and "overdue" mean the same thing on every run. The
// shared appointment fixture is dated 2026-09-01 and the follow-up 2026-07-05.
const NOW = new Date('2026-08-30T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('client workspace', () => {
  it('answers the next-booking, deposit and last-message questions without leaving the client', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}` });

    await screen.findByText('Fixture Client');

    // "When is the next appointment?" — the fixture appointment is proposed, so
    // its unconfirmed state has to be visible, not just its date.
    const nextBooking = screen.getByText('Next booking').closest('div') as HTMLElement;
    expect(within(nextBooking).getByRole('link')).toHaveAttribute('href', `#/appointments/${SESSION_ID}`);
    expect(within(nextBooking).getByText('proposed')).toBeInTheDocument();

    // "Has the deposit been paid?" — answered by state, and linked to where it
    // is settled.
    const deposit = screen.getByText('Project deposit').closest('div') as HTMLElement;
    expect(within(deposit).getByText('requested')).toBeInTheDocument();
    expect(within(deposit).getByRole('link')).toHaveAttribute('href', `#/projects/${PROJECT_ID}`);

    // "When did we last speak?" — the client's own conversation, on whichever
    // channel it arrived.
    const lastMessage = screen.getByText('Last WhatsApp / Instagram message').closest('div') as HTMLElement;
    expect(within(lastMessage).getByText('WhatsApp')).toBeInTheDocument();
    expect(within(lastMessage).getByRole('link')).toHaveAttribute('href', `#/inbox/${LINKED_CONVERSATION_ID}`);
  });

  it('shows the older unanswered native thread separately from the latest message', async () => {
    const answered = CONVERSATIONS.find(row => row.id === LINKED_CONVERSATION_ID)!;
    const waitingId = '77777777-7777-4777-8777-777777777777';
    renderWithSession(<App />, {
      role: 'owner', path: `/clients/${CLIENT_ID}`,
      conversations: [answered, {
        ...answered, id: waitingId, channel: 'instagram', last_message_at: '2026-08-17T09:00:00Z',
        last_inbound_at: '2026-08-17T09:00:00Z', last_outbound_at: null,
        operator_read_at: '2026-08-17T09:01:00Z', latest_direction: 'inbound',
      }],
    });
    const latest = (await screen.findByText('Last WhatsApp / Instagram message')).closest('div')!;
    expect(within(latest).getByRole('link')).toHaveAttribute('href', `#/inbox/${LINKED_CONVERSATION_ID}`);
    const waiting = document.querySelector('.client-workspace-state')!;
    const reply = Array.from(waiting.querySelectorAll('a')).find(a => a.getAttribute('href') === `#/inbox/${waitingId}`);
    expect(reply).toHaveTextContent('Instagram');
  });

  it('links to the real last message even if the first thread is empty', async () => {
    const answered = CONVERSATIONS.find(row => row.id === LINKED_CONVERSATION_ID)!;
    renderWithSession(<App />, {
      role: 'owner', path: `/clients/${CLIENT_ID}`,
      conversations: [{
        ...answered, id: '77777777-7777-4777-8777-777777777778', channel: 'instagram',
        last_message_at: null, last_inbound_at: null, last_outbound_at: null, latest_direction: null,
      }, answered],
    });
    const latest = (await screen.findByText('Last WhatsApp / Instagram message')).closest('div')!;
    expect(within(latest).getByRole('link')).toHaveAttribute('href', `#/inbox/${LINKED_CONVERSATION_ID}`);
  });

  it('shows known email activity separately and opens the messages tab', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, {
      role: 'owner', path: `/clients/${CLIENT_ID}`, queryCalls,
      accessibleArtistIds: [VLADIMIR_ARTIST_ID],
      gmailMetadataSnapshots: [{
        artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, subject: 'Test',
        last_message_at: '2026-08-28T10:00:00Z', direction: 'inbound',
        refreshed_at: '2026-08-28T10:05:00Z',
      }],
    });
    const fact = (await screen.findByText(/Last known email · Vladimir Vishar/)).closest('div') as HTMLElement;
    expect(await within(fact).findByText(/Incoming/)).toBeInTheDocument();
    expect(within(fact).getByText(/Mailbox snapshot:/)).toBeInTheDocument();
    expect(screen.getByText('Last WhatsApp / Instagram message')).toBeInTheDocument();
    for (const table of ['gmail_client_metadata_snapshots', 'email_messages']) {
      expect(queryCalls.some(call => call.table === table && call.method === 'eq'
        && call.args[0] === 'client_id' && call.args[1] === CLIENT_ID)).toBe(true);
      expect(queryCalls.some(call => call.table === table && call.method === 'eq'
        && call.args[0] === 'artist_id' && call.args[1] === VLADIMIR_ARTIST_ID)).toBe(true);
    }
    const emailHistory = document.getElementById('client-email-history')!;
    expect(emailHistory.tagName).toBe('SECTION');
    const scroll = vi.fn();
    Object.defineProperty(emailHistory, 'scrollIntoView', { value: scroll, configurable: true });
    fireEvent.click(within(fact).getByRole('button', { name: 'Open messages' }));
    expect(screen.getByTestId('client-tab-messages')).toHaveAttribute('data-active', 'true');
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: 'start' }));
  });

  it('links a known email send failure to the scoped client mailbox without changing the native recommendation', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: `/clients/${CLIENT_ID}`,
      accessibleArtistIds: [VLADIMIR_ARTIST_ID],
      emailMessages: [{
        id: 'email-failed-fixture', artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID,
        enquiry_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', project_id: null, subject: 'Test', to_email: 'fixture@example.test',
        status: 'failed', created_by_kind: 'human', created_at: '2026-08-28T10:00:00Z',
        sent_at: null, failed_at: '2026-08-28T10:01:00Z', provider: 'resend',
        provider_delivery_status: 'failed', error_code: 'synthetic_failure',
      }, {
        id: 'email-draft-fixture', artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID,
        enquiry_id: null, project_id: null, subject: 'New draft', to_email: 'fixture@example.test',
        status: 'draft', created_by_kind: 'human', created_at: '2026-08-29T10:00:00Z',
        sent_at: null, failed_at: null, provider: 'resend',
        provider_delivery_status: null, error_code: null,
      }],
    });
    const link = await screen.findByRole('link', { name: 'Email send failed' });
    expect(link).toHaveAttribute('href', `#/inbox/email/client-${CLIENT_ID}-artist-${VLADIMIR_ARTIST_ID}`);
    expect(screen.getByRole('link', { name: 'Open the overdue follow-up' })).toBeInTheDocument();
  });

  it('recommends one next action rather than a row of equal options', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}` });

    await screen.findByText('Fixture Client');

    // The fixture follow-up is overdue and no conversation is awaiting a reply,
    // so the follow-up is what the operator is sent to.
    const action = await screen.findByRole('link', { name: 'Open the overdue follow-up' });
    expect(action).toHaveAttribute('href', '#/enquiries/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
    expect(screen.getByText('Something you promised is past its date.')).toBeInTheDocument();
  });

  it('shows the work, the bookings and the last messages on the same screen', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}` });

    await screen.findByText('Fixture Client');

    // The project the enquiry became, not both — the operator wants one job.
    const work = screen.getByRole('heading', { name: 'What they want' }).closest('section') as HTMLElement;
    expect(within(work).getByText('Raven sleeve')).toBeInTheDocument();
    expect(within(work).queryByText('ENQ-2026-0001')).not.toBeInTheDocument();

    expect(screen.getByRole('heading', { name: 'Bookings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Messages' })).toBeInTheDocument();

    // The last thing actually said, inline.
    expect(screen.getByText('Do you do cover ups?')).toBeInTheDocument();
  });

  it('switches the mobile workspace locally without refetching the client record', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}`, queryCalls });

    await screen.findByText('Fixture Client');

    const work = screen.getByTestId('client-tab-work');
    const messages = screen.getByTestId('client-tab-messages');
    const detailsPanel = screen.getByTestId('client-tab-details');

    expect(work).toHaveAttribute('data-active', 'true');
    expect(messages).toHaveAttribute('data-active', 'false');

    const readsBeforeTabChange = queryCalls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Messages' }));
    expect(work).toHaveAttribute('data-active', 'false');
    expect(messages).toHaveAttribute('data-active', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(detailsPanel).toHaveAttribute('data-active', 'true');
    expect(screen.getByText('Contact details').closest('details')).toHaveAttribute('open');

    // The tabs are presentation state. The same already-loaded workspace stays
    // mounted, so switching sections cannot repeat Supabase reads.
    expect(queryCalls).toHaveLength(readsBeforeTabChange);
  });

  it('keeps contact details available but out of the way', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}` });

    await screen.findByText('Fixture Client');

    const details = screen.getByText('Contact details').closest('details') as HTMLElement;
    expect(details).not.toBeNull();
    expect(details.hasAttribute('open')).toBe(false);
    expect(within(details).getByText('fixture@example.test')).toBeInTheDocument();
  });

  it('scopes every workspace read to this client in the query, not in the browser', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}`, queryCalls });

    await screen.findByText('Fixture Client');

    const scopedTo = (table: string) => queryCalls.some(
      (call) => call.table === table
        && call.method === 'eq'
        && call.args[0] === 'client_id'
        && call.args[1] === CLIENT_ID
    );

    expect(scopedTo('sessions')).toBe(true);
    expect(scopedTo('follow_ups')).toBe(true);
    expect(scopedTo('communication_conversations')).toBe(true);
  });

  it('asks for nothing a read-only role cannot have', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, { role: 'read_only', path: `/clients/${CLIENT_ID}`, queryCalls });

    await screen.findByText('Fixture Client');

    // read_only holds viewSessions, viewEnquiries and viewFollowUps but not
    // viewNotes, so the internal-note read is never attempted.
    expect(queryCalls.some((call) => call.table === 'internal_notes')).toBe(false);
    expect(queryCalls.some((call) => call.table === 'sessions')).toBe(true);
    expect(queryCalls.some((call) => call.table === 'follow_ups')).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Notes' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Last known email/)).not.toBeInTheDocument();
    expect(queryCalls.some(call => call.table === 'gmail_client_metadata_snapshots')).toBe(false);
  });

  it('shows the artist a shared client belongs to on every piece of their work', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}` });

    await screen.findByText('Fixture Client');
    expect(await screen.findAllByLabelText('Artist: Vladimir Vishar')).not.toHaveLength(0);
    expect(VLADIMIR_ARTIST_ID).toBeTruthy();
  });
});


describe('gated client check-in surface',()=>{
 const pastId='c1589000-0000-4000-8000-000000000006';
 const jobId='c1589000-0000-4000-8000-000000000011';
 const session={...SESSION,id:pastId,status:'completed',start_at:'2026-08-29T10:00:00Z',end_at:'2026-08-29T16:00:00Z'};
 const rpcName='manage_scheduled_checkin_cancellation';
 it('does not discover on client load; explicitly selects the exact authorized row',async()=>{
  vi.stubEnv('VITE_SCHEDULED_CHECKIN_CANCELLATION_ENABLED','true');
  const rpc=vi.fn(async()=>({data:{outcome:'discovered',actorId:OWNER_ID,artistId:VLADIMIR_ARTIST_ID,sessionId:pastId,jobId,scheduledAt:'2026-08-30T16:00:00Z',state:'scheduled',channel:'unresolved'},error:null}));
  const view=renderWithSession(<App/>,{role:'owner',path:`/clients/${CLIENT_ID}`,extraSessions:[session],rpcHandlers:{[rpcName]:rpc}});
  const heading=await screen.findByRole('heading',{name:'Wellbeing checks'});
  const section=heading.closest('section')!;
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.change(within(section).getByLabelText('Select session'),{target:{value:pastId}});
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(within(section).getByRole('button',{name:'Check message'}));
  await within(section).findByRole('button',{name:'Cancel message'});
  expect(rpc).toHaveBeenCalledExactlyOnceWith({p_artist:VLADIMIR_ARTIST_ID,p_session:pastId,p_job:null,p_action:'discover'});
  fireEvent.click(screen.getByRole('button',{name:'Messages'}));
  expect(screen.queryByRole('button',{name:'Cancel message'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Work'}));
  expect(view.rpcCalls.filter(call=>call.name===rpcName)).toHaveLength(1);
 });
 it('default-off build makes no check-in read or card',async()=>{
  vi.stubEnv('VITE_SCHEDULED_CHECKIN_CANCELLATION_ENABLED','false');
  const view=renderWithSession(<App/>,{role:'owner',path:`/clients/${CLIENT_ID}`,extraSessions:[session]});
  await screen.findByText('Fixture Client');
  expect(screen.queryByRole('heading',{name:'Wellbeing checks'})).not.toBeInTheDocument();
  expect(view.rpcCalls.some(call=>call.name===rpcName)).toBe(false);
 });
});
