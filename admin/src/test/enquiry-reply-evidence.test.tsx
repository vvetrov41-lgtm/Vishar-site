// The enquiry page says whether the client was answered and from what
// evidence, and lets the operator record a reply the CRM could not see.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EnquiryReplyEvidence } from '../components/EnquiryReplyEvidence';
import { App } from '../App';
import { ENQUIRY_ID, renderWithSession } from './fixtures';
import type { EnquiryReplyState } from '../lib/api';

const ENQUIRY = '7683e435-fcc2-4e25-b29b-d9b1f53b9a5b';

function state(overrides: Partial<EnquiryReplyState>): EnquiryReplyState {
  return {
    enquiry_id: ENQUIRY,
    answered: false,
    first_reply_at: null,
    first_reply_source: null,
    attestation_source: null,
    outside_crm_channel: null,
    outside_crm_recorded_at: null,
    ...overrides,
  };
}

describe('EnquiryReplyEvidence', () => {
  it('recovers after a successful attestation write whose readback fails, without repeating the write', async () => {
    const api = {
      getEnquiryReplyState: vi.fn()
        .mockResolvedValueOnce(state({}))
        .mockRejectedValueOnce(new Error('Synthetic readback failure'))
        .mockResolvedValueOnce(state({ answered: true, outside_crm_channel: 'instagram' })),
      setEnquiryReplyOutsideCrm: vi.fn().mockResolvedValue({}),
    };
    render(<EnquiryReplyEvidence enquiryId={ENQUIRY} role="owner" api={api} language="en" />);
    fireEvent.click(await screen.findByRole('button', { name: 'I already replied outside the CRM' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Save outcome could not be confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Retry verification' }));
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(api.setEnquiryReplyOutsideCrm).toHaveBeenCalledTimes(1);
    expect(api.getEnquiryReplyState).toHaveBeenCalledTimes(3);
  });

  it('allows verification retry after a rejected attestation write', async () => {
    const api = {
      getEnquiryReplyState: vi.fn().mockResolvedValue(state({})),
      setEnquiryReplyOutsideCrm: vi.fn().mockRejectedValueOnce(new Error('Synthetic write refusal')),
    };
    render(<EnquiryReplyEvidence enquiryId={ENQUIRY} role="owner" api={api} language="en" />);
    fireEvent.click(await screen.findByRole('button', { name: 'I already replied outside the CRM' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry verification' }));
    expect(await screen.findByRole('button', { name: 'I already replied outside the CRM' })).toBeEnabled();
    expect(api.setEnquiryReplyOutsideCrm).toHaveBeenCalledTimes(1);
  });

  it('records an Instagram reply sent outside the CRM and shows it', async () => {
    const api = {
      getEnquiryReplyState: vi.fn()
        .mockResolvedValueOnce(state({}))
        .mockResolvedValueOnce(state({
          answered: true, attestation_source: 'operator_recorded_reply', outside_crm_channel: 'instagram',
        })),
      setEnquiryReplyOutsideCrm: vi.fn().mockResolvedValue({}),
    };
    render(<EnquiryReplyEvidence enquiryId={ENQUIRY} role="owner" api={api} language="ru" />);

    expect(await screen.findByText('Ответа клиенту не видно ни в одном канале.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Я уже ответил вне CRM' }));

    await waitFor(() => expect(api.setEnquiryReplyOutsideCrm).toHaveBeenCalledWith(ENQUIRY, 'instagram'));
    expect(await screen.findByText('Ответ был, время первого ответа неизвестно.')).toBeTruthy();
    expect(screen.getByText(/Отмечено: ответ отправлен вне CRM \(Instagram\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Я уже ответил вне CRM' })).toBeNull();
  });

  it('shows the first reply time and its source, with nothing to record', async () => {
    const api = {
      getEnquiryReplyState: vi.fn().mockResolvedValue(state({
        answered: true, first_reply_at: '2026-09-23T19:36:35Z', first_reply_source: 'gmail_mailbox',
      })),
      setEnquiryReplyOutsideCrm: vi.fn(),
    };
    render(<EnquiryReplyEvidence enquiryId={ENQUIRY} role="owner" api={api} language="en" />);
    expect(await screen.findByText(/First reply: .*\(email in Gmail\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I already replied outside the CRM' })).toBeNull();
  });

  it('a read-only operator sees the state but cannot record a reply', async () => {
    const api = {
      getEnquiryReplyState: vi.fn().mockResolvedValue(state({})),
      setEnquiryReplyOutsideCrm: vi.fn(),
    };
    render(<EnquiryReplyEvidence enquiryId={ENQUIRY} role="read_only" api={api} language="en" />);
    expect(await screen.findByText('No reply to the client is visible on any channel.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I already replied outside the CRM' })).toBeNull();
  });
});


describe('reply evidence drives the current enquiry recommendation', () => {
  it.each([
    [true, 'a review of the conversation before deciding the next step'],
    [false, 'your first reply'],
  ] as const)('uses known first-reply evidence answered=%s', async (answered, expected) => {
    const { rpcCalls } = renderWithSession(<App />, {
      role: 'owner', path: `/enquiries/${ENQUIRY_ID}`,
      enquiryStatus: 'reviewing', tableRows: { sessions: [] },
      rpcHandlers: { get_enquiry_reply_state: () => ({
        data: state({ enquiry_id: ENQUIRY_ID, answered }), error: null,
      }) },
    });
    await waitFor(() => expect(screen.getByText(new RegExp(expected))).toBeInTheDocument());
    expect(rpcCalls.filter(call => call.name === 'get_enquiry_reply_state')).toHaveLength(1);
  });

  it('does not recommend a first reply when verification is unavailable', async () => {
    renderWithSession(<App />, {
      role: 'owner', path: `/enquiries/${ENQUIRY_ID}`,
      enquiryStatus: 'reviewing', tableRows: { sessions: [] },
      rpcHandlers: { get_enquiry_reply_state: () => ({ data: null, error: { message: 'Synthetic denial' } }) },
    });
    expect(await screen.findByText('Could not verify whether the client was answered.')).toBeInTheDocument();
    expect(screen.getByText(/verification of the reply history/)).toBeInTheDocument();
    expect(screen.queryByText(/your first reply/)).not.toBeInTheDocument();
  });
});
