import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { InternalNoteComposer } from '../components/InternalNotes';
import { CLIENT_ID, ENQUIRY_ID, PROJECT_ID, renderWithSession } from './fixtures';

describe('shared internal notes', () => {
  it.each([
    [`/clients/${CLIENT_ID}`, CLIENT_ID, null],
    [`/enquiries/${ENQUIRY_ID}`, null, ENQUIRY_ID],
  ])('saves only the current record scope at %s', async (path, clientId, enquiryId) => {
    const { rpcCalls } = renderWithSession(<App />, { role: 'owner', path });
    const editor = await screen.findByLabelText('Add a note');
    const disclosure = editor.closest('details');
    if (disclosure) disclosure.open = true;
    fireEvent.change(editor, { target: { value: '  Synthetic note  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(rpcCalls.filter(call => call.name === 'create_internal_note')).toEqual([
      { name: 'create_internal_note', args: {
        p_body: 'Synthetic note', p_client_id: clientId, p_enquiry_id: enquiryId, p_project_id: null,
      } },
    ]));
  });

  it.each([`/clients/${CLIENT_ID}`, `/enquiries/${ENQUIRY_ID}`])('does not read or expose notes without permission at %s', async path => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, { role: 'read_only', path, queryCalls });
    await screen.findByRole('heading', { name: 'Fixture Client' });
    expect(screen.queryByLabelText('Add a note')).not.toBeInTheDocument();
    expect(queryCalls.some(call => call.table === 'internal_notes')).toBe(false);
  });

  it('keeps the draft on failure and prevents duplicate pending saves', async () => {
    let reject!: (error: Error) => void;
    const onSave = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    render(<InternalNoteComposer id="test-note" onSave={onSave} />);
    const input = screen.getByLabelText('Add a note');
    const button = screen.getByRole('button', { name: 'Save note' });
    fireEvent.change(input, { target: { value: 'Keep me' } });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(input).toBeDisabled();
    await act(async () => reject(new Error('Synthetic refusal')));
    expect(await screen.findByRole('alert')).toHaveTextContent('Synthetic refusal');
    expect(input).toHaveValue('Keep me');
    expect(button).toBeEnabled();
  });

  it('does not carry an unsaved draft into a different record', () => {
    const onSave = vi.fn(async () => {});
    const { rerender } = render(<InternalNoteComposer key="record-a" id="test-note" onSave={onSave} />);
    fireEvent.change(screen.getByLabelText('Add a note'), { target: { value: 'Only record A' } });
    rerender(<InternalNoteComposer key="record-b" id="test-note" onSave={onSave} />);
    expect(screen.getByLabelText('Add a note')).toHaveValue('');
    expect(onSave).not.toHaveBeenCalled();
  });
});


describe('shared project note history', () => {
  it('shows only the existing read-only project note history', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    const { rpcCalls } = renderWithSession(<App />, {
      role: 'owner', path: `/projects/${PROJECT_ID}`, queryCalls,
    });
    await screen.findByText('Internal note');
    expect(document.querySelector('#project-notes')).toHaveTextContent('Internal note');
    expect(screen.queryByLabelText('Add a note')).not.toBeInTheDocument();
    expect(queryCalls).toContainEqual({
      table: 'internal_notes', method: 'eq', args: ['project_id', PROJECT_ID],
    });
    expect(rpcCalls.some(call => call.name === 'create_internal_note')).toBe(false);
  });

  it('does not request project notes without view permission', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, {
      role: 'read_only', path: `/projects/${PROJECT_ID}`, queryCalls,
    });
    await screen.findByRole('heading', { name: 'Fixture Client' });
    expect(screen.getByText('Raven sleeve')).toBeInTheDocument();
    expect(document.querySelector('#project-notes')).toBeNull();
    expect(queryCalls.some(call => call.table === 'internal_notes')).toBe(false);
  });
});
