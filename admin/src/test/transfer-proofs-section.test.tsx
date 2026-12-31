// Unassigned transfer proofs stay visible in the conversation view, can be
// assigned to an open deposit (showing project & date), and remain visible
// for reassignment after unlink.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TransferProofsSection } from '../components/TransferProofsSection';
import type { OpenDepositOption, ProjectTransferProofRow } from '../lib/communications-api';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const ARTIST = 'a1111111-1111-4111-8111-111111111111';
const CLIENT = 'c1111111-1111-4111-8111-111111111111';
const PROOF_ID = 'p1111111-1111-4111-8111-111111111111';
const PROJECT_ID = 'd1111111-1111-4111-8111-111111111111';
const DEPOSIT_ID = 'e1111111-1111-4111-8111-111111111111';
const MEDIA_PATH = `artists/${ARTIST}/messages/b1111111-1111-4111-8111-111111111111.png`;

let mockApi: Record<string, unknown> = {};

vi.mock('../lib/session', () => ({
  useApi: () => mockApi,
}));

vi.mock('../lib/i18n', () => ({
  useLanguage: () => ({ language: 'en' }),
}));

vi.mock('../components/MessagePhoto', () => ({
  MessagePhoto: ({ path }: { path: string }) => <div data-testid="mock-photo">{path}</div>,
}));

describe('TransferProofsSection conversation reuse', () => {
  it('shows unassigned proof, allows assign, stays visible after unlink, and allows reassign', async () => {
    let currentProof: ProjectTransferProofRow = {
      id: PROOF_ID,
      client_id: CLIENT,
      media_path: MEDIA_PATH,
      source_channel: 'whatsapp',
      created_at: '2026-12-31T15:00:00Z',
      classification: 'receipt',
      evidence_status: 'sender_submitted',
      match_status: 'needs_manual_match',
      extracted_amount: 150,
      extracted_currency: 'GBP',
      extracted_transfer_date: '2026-12-31',
      payment_request_id: null,
      recipient_evidence: 'awaiting_bank',
    };
    const deposits: OpenDepositOption[] = [{
      id: DEPOSIT_ID,
      amount: 150,
      currency: 'GBP',
      project_id: PROJECT_ID,
      created_at: '2026-12-30T10:00:00Z',
      expires_at: null,
    }];

    const assign = vi.fn(async () => {
      currentProof = { ...currentProof, payment_request_id: DEPOSIT_ID, match_status: 'manually_matched' };
    });
    const unlink = vi.fn(async () => {
      currentProof = { ...currentProof, payment_request_id: null, match_status: 'needs_manual_match' };
    });

    mockApi = {
      listConversationTransferProofs: vi.fn(async (id: string) => (id === CONV_ID ? [currentProof] : [])),
      listOpenDepositRequestsForClient: vi.fn(async () => deposits),
      assignTransferProofPaymentRequest: assign,
      unlinkTransferProofPaymentRequest: unlink,
      rejectTransferProof: vi.fn(async () => undefined),
    };

    render(<TransferProofsSection conversationId={CONV_ID} mayManage />);

    // 1. Unassigned proof is visible with deposit option showing project & date.
    expect(await screen.findByTestId('transfer-proofs-section')).toBeInTheDocument();
    expect(screen.getByTestId('mock-photo')).toHaveTextContent(MEDIA_PATH);
    const select = await screen.findByRole('combobox', { name: 'Select open deposit' });
    expect(select.textContent).toContain('d1111111');
    expect(select.textContent).toContain('2026-12-30');

    // 2. Assign links the deposit.
    fireEvent.change(select, { target: { value: DEPOSIT_ID } });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(PROOF_ID, DEPOSIT_ID));
    expect(await screen.findByRole('button', { name: 'Unlink' })).toBeInTheDocument();

    // 3. Unlink keeps the proof visible and allows reassign.
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(unlink).toHaveBeenCalledWith(PROOF_ID));
    expect(await screen.findByTestId('transfer-proofs-section')).toBeInTheDocument();
    const selectAgain = await screen.findByRole('combobox', { name: 'Select open deposit' });
    fireEvent.change(selectAgain, { target: { value: DEPOSIT_ID } });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
  });
});
