import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { PROJECT_ID, renderWithSession } from './fixtures';

describe('shared project list row', () => {
  it('preserves project identity, artist, deposit and search through navigation', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/projects?q=Raven' });
    const row = (await screen.findByText('Fixture Client')).closest('a') as HTMLElement;
    expect(row).toHaveClass('row', 'crm-record-row');
    expect(row).toHaveAttribute('href', `#/projects/${PROJECT_ID}`);
    expect(within(row).getByText('Raven sleeve')).toBeInTheDocument();
    expect(within(row).getByLabelText('Artist: Vladimir Vishar')).toBeInTheDocument();
    expect(within(row).getByText(/Deposit:/)).toBeInTheDocument();
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    fireEvent.click(row);
    const nav = await screen.findByRole('navigation', { name: 'Record navigation' });
    fireEvent.click(within(nav).getByRole('link'));
    expect(await screen.findByText('Fixture Client')).toBeInTheDocument();
    expect(screen.getByLabelText('Search projects')).toHaveValue('Raven');
  });
});
