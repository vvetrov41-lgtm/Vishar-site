import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { App } from '../App';
import { renderWithSession } from './fixtures';
import { clearTodayCache } from '../lib/today-resource';

// The browser fallback with nothing to report, so only the sources decide
// whether Today may say so.
vi.mock('../lib/today-workspace', async (original) => {
  const actual = await original<typeof import('../lib/today-workspace')>();
  return { ...actual, summariseToday: (input: Parameters<typeof actual.summariseToday>[0]) => (
    { ...actual.summariseToday(input), needsYou: [] }) };
});

const allClear = 'Nothing needs you right now';
const base = { role: 'owner' as const, path: '/', integrationStatuses: [] };

afterEach(() => clearTodayCache());

describe('Today all clear in the browser fallback', () => {
  it('is said once every source is read', async () => {
    renderWithSession(<App />, base);
    expect(await screen.findByText(allClear)).toBeInTheDocument();
  });

  it.each(['gmail_client_metadata_snapshots', 'email_messages'])('is withheld when %s cannot be read', async (table) => {
    renderWithSession(<App />, { ...base, failTable: table });
    expect(await screen.findByText(/Nothing found in what could be read/)).toBeInTheDocument();
    expect(screen.queryByText(allClear)).not.toBeInTheDocument();
  });

  it('waits for a pending Gmail read', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    renderWithSession(<App />, { ...base, tableBarrier: { gmail_client_metadata_snapshots: barrier } });
    await screen.findByRole('heading', { level: 2, name: 'Needs you now' });
    // Everything else has had time to arrive by now.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText(allClear)).not.toBeInTheDocument();
    await act(async () => { release(); });
    expect(await screen.findByText(allClear)).toBeInTheDocument();
  });
});
