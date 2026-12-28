import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { App } from '../App';
import { RouterProvider } from '../lib/router';
import { SessionProvider } from '../lib/session';
import { SurfaceProvider } from '../lib/surface';
import { CLIENT, ENQUIRY, PROJECT_ID, SESSION, VLADIMIR_ARTIST_ID, createFakeClient } from './fixtures';

const OLD_CLIENT = 'c9999999-9999-4999-8999-999999999999';
const OLD_PROJECT = 'b9999999-9999-4999-8999-999999999999';
const OLD_ENQUIRY = 'e9999999-9999-4999-8999-999999999999';

const newer = <T extends object>(row: T) => Array.from({ length: 200 }, (_, index) => ({ ...row, id: `newer-${index}` }));
const project = { id: PROJECT_ID, artist_id: VLADIMIR_ARTIST_ID, client_id: OLD_CLIENT, status: 'active', title: 'Newer project', archived_at: null };

describe('an appointment opened from a notification', () => {
  it('names a client, project and enquiry older than the newest 200', async () => {
    const booking = { ...SESSION, id: 'old-booking', client_id: OLD_CLIENT, project_id: OLD_PROJECT, enquiry_id: OLD_ENQUIRY };
    const client = createFakeClient({
      role: 'owner',
      rpcCalls: [],
      extraSessions: [booking],
      tableRows: {
        clients: [...newer(CLIENT), { ...CLIENT, id: OLD_CLIENT, full_name: 'Older Client' }],
        projects: [...newer(project), { ...project, id: OLD_PROJECT, title: 'Older sleeve' }],
        enquiries: [...newer(ENQUIRY), { ...ENQUIRY, id: OLD_ENQUIRY, reference_number: 'ENQ-2020-0001', intake_state: 'complete', archived_at: null }],
      },
    });
    // The shared fake ignores `limit`; the database does not.
    const from = client.from.bind(client) as (table: string) => any;
    (client as any).from = (table: string) => {
      const chain = from(table);
      let cap: number | null = null;
      const then = chain.then?.bind(chain);
      chain.limit = (count: number) => { cap = count; return chain; };
      chain.then = (done: (value: any) => unknown, failed?: (cause: unknown) => unknown) => then(
        (value: any) => done(cap !== null && Array.isArray(value.data) ? { ...value, data: value.data.slice(0, cap) } : value), failed);
      return chain;
    };

    render(
      <SurfaceProvider surface="internal">
        <SessionProvider client={client}>
          <RouterProvider initialPath="/appointments/old-booking"><App /></RouterProvider>
        </SessionProvider>
      </SurfaceProvider>,
    );

    expect(await screen.findByRole('link', { name: 'Client: Older Client' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Older sleeve/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /ENQ-2020-0001/ })).toBeInTheDocument();
  });
});
