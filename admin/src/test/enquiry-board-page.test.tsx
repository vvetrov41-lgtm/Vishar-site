import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { ENQUIRY_BOARD_STATUSES } from '../lib/enquiry-board';
import { ENQUIRY, ENQUIRY_ID, renderWithSession } from './fixtures';

beforeEach(() => {
  window.localStorage.removeItem('vishar-crm-enquiries-view');
});

describe('enquiry board page', () => {
  it('defaults to active stages and allows explicit All and closed history', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    const closedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    renderWithSession(<App />, {
      role: 'owner', path: '/enquiries?view=list', queryCalls,
      tableRows: { enquiries: [
        { ...ENQUIRY, status: 'new', reference_number: 'ENQ-ACTIVE-TEST' },
        { ...ENQUIRY, id: closedId, status: 'closed', reference_number: 'ENQ-CLOSED-TEST' },
      ] },
    });
    const filter = await screen.findByRole('combobox', { name: 'Status' });
    expect(filter).toHaveValue('active');
    await waitFor(() => {
      expect(screen.getByText(/ENQ-ACTIVE-TEST/)).toBeInTheDocument();
      expect(screen.queryByText(/ENQ-CLOSED-TEST/)).not.toBeInTheDocument();
    });
    expect(queryCalls.some(call => call.table === 'enquiries' && call.method === 'in' &&
      call.args[0] === 'status' && JSON.stringify(call.args[1]) === JSON.stringify(ENQUIRY_BOARD_STATUSES))).toBe(true);
    fireEvent.change(filter, { target: { value: 'all' } });
    expect(await screen.findByText(/ENQ-CLOSED-TEST/)).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: 'closed' } });
    await waitFor(() => {
      expect(screen.getByText(/ENQ-CLOSED-TEST/)).toBeInTheDocument();
      expect(screen.queryByText(/ENQ-ACTIVE-TEST/)).not.toBeInTheDocument();
    });
  });

  it('distinguishes the enquiry artist from an unassigned staff member', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/enquiries?view=board' });
    const card = (await screen.findByText('No staff assignee')).closest('article') as HTMLElement;
    expect(within(card).getByText('Artist: Vladimir Vishar')).toBeInTheDocument();
    expect(within(card).queryByText('Unassigned')).not.toBeInTheDocument();
    expect(within(card).getByRole('link')).toHaveAttribute('href', `#/enquiries/${ENQUIRY_ID}`);
  });

  it('reads only active board statuses and changes state through the authoritative transition RPC', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];

    renderWithSession(<App />, {
      role: 'owner',
      path: '/enquiries',
      queryCalls,
      rpcCalls,
    });

    expect(await screen.findByText('Fixture Client')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));

    await waitFor(() => {
      const activeRead = queryCalls.find(
        (call) => call.table === 'enquiries' && call.method === 'in' && call.args[0] === 'status'
      );
      expect(activeRead?.args[1]).toEqual([...ENQUIRY_BOARD_STATUSES]);
    });

    const move = await screen.findByRole('combobox', {
      name: 'Move Fixture Client to another stage',
    });
    fireEvent.change(move, { target: { value: 'reviewing' } });

    await waitFor(() => {
      expect(rpcCalls.find((call) => call.name === 'transition_enquiry_status')?.args).toEqual({
        p_enquiry_id: ENQUIRY_ID,
        p_to_status: 'reviewing',
      });
    });
  });

  it('keeps the board useful for read-only staff without exposing a write control', async () => {
    renderWithSession(<App />, {
      role: 'read_only',
      path: '/enquiries',
    });

    await screen.findByText('Fixture Client');
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'New' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Move Fixture Client/ })).not.toBeInTheDocument();
  });
});
