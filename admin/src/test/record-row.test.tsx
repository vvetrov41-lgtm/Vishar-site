import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RecordRow } from '../components/RecordRow';
import { RouterProvider, useRouter } from '../lib/router';

function CurrentPath() {
  const { fullPath } = useRouter();
  return <output data-testid="current-path">{fullPath}</output>;
}

describe('shared CRM record row', () => {
  it('keeps grid layout more specific than the later global .row rule', () => {
    // Vitest intentionally disables CSS transforms; inspect the real source.
    const rowStyles = readFileSync(resolve(process.cwd(), 'src/components/RecordRow.css'), 'utf8');
    expect(rowStyles).toMatch(/\.row\.crm-record-row\s*\{[^}]*display:\s*grid\s*;/);
  });

  it('keeps one native link, readable identity, contextual details and existing route', () => {
    render(
      <RouterProvider initialPath="/clients?q=sample">
        <RecordRow to="/clients/example" title="Sample Client"
          summary="sample@example.invalid" context={<span>Artist: Example</span>} />
        <CurrentPath />
      </RouterProvider>,
    );
    const link = screen.getByRole('link', { name: /Sample Client/ });
    expect(link).toHaveClass('row', 'crm-record-row');
    expect(link).toHaveAttribute('href', '#/clients/example');
    expect(within(link).getByText('sample@example.invalid')).toBeVisible();
    expect(within(link).getByText('Artist: Example')).toBeVisible();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(within(link).queryByRole('button')).not.toBeInTheDocument();
    expect(link.querySelector('.crm-record-row-avatar')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(link);
    expect(screen.getByTestId('current-path')).toHaveTextContent('/clients/example');
  });

  it('omits absent details rather than rendering empty rows', () => {
    render(
      <RouterProvider initialPath="/enquiries">
        <RecordRow to="/enquiries/example" title="Тестовая заявка" />
      </RouterProvider>,
    );
    const link = screen.getByRole('link', { name: 'Тестовая заявка' });
    expect(link.querySelectorAll('.meta')).toHaveLength(0);
    expect(link).toHaveAttribute('href', '#/enquiries/example');
  });
});
