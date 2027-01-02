import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../App';
import { RouterProvider } from '../lib/router';
import { SessionProvider } from '../lib/session';
import { SurfaceProvider } from '../lib/surface';
import { PROFILES, STUDIO_WORKSPACE_ID, createFakeClient } from './fixtures';

const REFUSAL = 'No organization yet';
const GRANT = {
  workspace_count: 1, administers_any: true, can_manage_any_team: true,
  can_found_workspace: false, can_browse_directory: true,
};
const WORKSPACE = {
  id: STUDIO_WORKSPACE_ID, slug: 'ink-collective', display_name: 'Ink Collective',
  workspace_type: 'studio' as const, timezone: 'Europe/London', default_currency: 'GBP',
  is_active: true, workspace_role: 'owner' as const, can_manage_workspace: true,
  can_manage_team: true, can_manage_integrations: true, artist_count: 1,
};

type Reply = 'grant' | 'deny' | 'fail';

/** The real App on /workspaces; every control_plane_access call waits until
 *  the test answers it, and the signed-in identity can be swapped in place. */
function open() {
  const client = createFakeClient({ role: 'owner', workspaces: [WORKSPACE] }) as any;
  const pending: ((reply: Reply) => Promise<void>)[] = [];
  let identity: 'owner' | 'booking_manager' = 'owner';
  let listener: (event: string) => void = () => {};

  const rpc = client.rpc.bind(client);
  client.rpc = (name: string, args: unknown) => {
    if (name !== 'control_plane_access') return rpc(name, args);
    return new Promise((resolve) => {
      pending.push(async (reply) => {
        await act(async () => resolve(
          reply === 'grant' ? { data: [GRANT], error: null }
            : reply === 'deny' ? { data: [], error: null }
              : { data: null, error: { code: 'PGRST000', message: 'gateway timeout' } }));
      });
    });
  };
  const from = client.from.bind(client);
  client.from = (table: string) => {
    if (table !== 'profiles') return from(table);
    const chain: any = {
      select: () => chain, eq: () => chain,
      maybeSingle: async () => ({ data: PROFILES[identity], error: null }),
    };
    return chain;
  };
  const getSession = client.auth.getSession;
  client.auth.getSession = async () => {
    const result = await getSession();
    result.data.session.user.id = PROFILES[identity].id;
    return result;
  };
  client.auth.onAuthStateChange = (next: (event: string) => void) => {
    listener = next;
    return { data: { subscription: { unsubscribe: () => {} } } };
  };

  // Everything ever inserted, including what a later commit replaced.
  let painted = '';
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) painted += node.textContent ?? '';
    }
  });
  observer.observe(document.body, { subtree: true, childList: true });

  render(
    <SurfaceProvider surface="internal">
      <SessionProvider client={client}>
        <RouterProvider initialPath="/workspaces"><App /></RouterProvider>
      </SessionProvider>
    </SurfaceProvider>,
  );

  return {
    pending,
    painted: async () => { await Promise.resolve(); return painted; },
    emit: (event: string) => act(async () => { listener(event); }),
    become: (next: typeof identity) => act(async () => { identity = next; listener('SIGNED_IN'); }),
    asked: async (count: number) => { await act(async () => {}); expect(pending).toHaveLength(count); },
  };
}

const navEntry = () => document.querySelector('.sidebar a[href="#/workspaces"]');

async function firstQuestion(view: ReturnType<typeof open>) {
  // The shell is up and the server has been asked.
  await screen.findAllByText('Today');
  await view.asked(1);
}

describe('control plane while the server has not answered', () => {
  it('shows neither the refusal nor the screen, from the first commit on', async () => {
    const view = open();
    await firstQuestion(view);

    expect(await view.painted()).not.toContain(REFUSAL);
    expect(screen.queryByText('Ink Collective')).not.toBeInTheDocument();
    expect(navEntry()).toBeNull();

    await view.pending[0]('grant');
    expect(await screen.findByText('Ink Collective')).toBeInTheDocument();
    expect(navEntry()).not.toBeNull();
    expect(await view.painted()).not.toContain(REFUSAL);
  });

  it('refuses only once the server has said no', async () => {
    const view = open();
    await firstQuestion(view);
    await view.pending[0]('deny');

    expect(await screen.findByText(REFUSAL)).toBeInTheDocument();
    expect(screen.queryByText('Ink Collective')).not.toBeInTheDocument();
    expect(navEntry()).toBeNull();
  });

  it('reports a failed request as a failure, grants nothing and retries', async () => {
    const view = open();
    await firstQuestion(view);
    await view.pending[0]('fail');

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check your access.');
    expect(screen.queryByText(REFUSAL)).not.toBeInTheDocument();
    expect(screen.queryByText('Ink Collective')).not.toBeInTheDocument();
    expect(navEntry()).toBeNull();

    fireEvent.click(screen.getByText('Try again'));
    await view.asked(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await view.painted()).not.toContain(REFUSAL);
    await view.pending[1]('grant');
    expect(await screen.findByText('Ink Collective')).toBeInTheDocument();
  });

  it('does not ask again when only the token is refreshed', async () => {
    const view = open();
    await firstQuestion(view);
    await view.pending[0]('grant');
    const title = await screen.findByText('Ink Collective');

    await view.emit('TOKEN_REFRESHED');

    await view.asked(1);
    expect(screen.getByText('Ink Collective')).toBe(title);
  });

  it('drops the previous profile’s answer and screen when the session is replaced', async () => {
    const view = open();
    await firstQuestion(view);
    await view.pending[0]('grant');
    await screen.findByText('Ink Collective');

    await view.become('booking_manager');

    await view.asked(2);
    expect(screen.queryByText('Ink Collective')).not.toBeInTheDocument();
    expect(navEntry()).toBeNull();
    await view.pending[1]('deny');
    expect(await screen.findByText(REFUSAL)).toBeInTheDocument();
  });

  it('ignores a late grant that was asked for the previous profile', async () => {
    const view = open();
    await firstQuestion(view);

    await view.become('booking_manager');
    await view.asked(2);
    await view.pending[1]('deny');
    await screen.findByText(REFUSAL);

    await view.pending[0]('grant');
    expect(screen.getByText(REFUSAL)).toBeInTheDocument();
    expect(screen.queryByText('Ink Collective')).not.toBeInTheDocument();
    expect(navEntry()).toBeNull();
  });
});
