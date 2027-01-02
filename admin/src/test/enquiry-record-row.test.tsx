import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { ENQUIRY_ID, renderWithSession } from './fixtures';

describe('shared enquiry list row', () => {
  it('shows the artist separately from staff assignment and keeps one navigation link', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/enquiries?view=list' });
    // The cached list deliberately waits for confirmed accessible artists.
    await screen.findByRole('option', { name: 'Vladimir Vishar' });
    const row = await screen.findByRole('link', { name: /Fixture Client/ });
    expect(row).toHaveClass('row', 'crm-record-row');
    expect(row).toHaveAttribute('href', `#/enquiries/${ENQUIRY_ID}`);
    expect(within(row).getByText('Artist: Vladimir Vishar')).toBeInTheDocument();
    expect(within(row).getByText('No staff assignee')).toBeInTheDocument();
    expect(within(row).queryByText('Unassigned')).not.toBeInTheDocument();
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    fireEvent.click(row);
    expect(await screen.findByRole('navigation', { name: 'Record navigation' })).toBeInTheDocument();
  });
});
