// One broken screen keeps the menu and the rest of the CRM usable.

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RouteErrorBoundary } from '../components/RouteErrorBoundary';

let path = '/broken';
vi.mock('../lib/router', () => ({ useRouter: () => ({ path }) }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: 'en' }) }));

function Screen() {
  if (path === '/broken') throw new Error('synthetic render failure');
  return <p>Working screen</p>;
}

describe('RouteErrorBoundary', () => {
  it('shows the failure beside the menu and recovers on another screen', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = () => (
      <>
        <nav>Menu</nav>
        <RouteErrorBoundary><Screen /></RouteErrorBoundary>
      </>
    );
    const { rerender } = render(view());
    expect(screen.getByRole('alert').textContent).toContain('This screen could not be shown.');
    expect(screen.getByText('Menu')).toBeTruthy();
    path = '/inbox';
    rerender(view());
    expect(screen.getByText('Working screen')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    quiet.mockRestore();
  });
});
