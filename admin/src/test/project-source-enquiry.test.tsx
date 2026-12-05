import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { ENQUIRY, PROJECT_ID, renderWithSession } from './fixtures';

describe('project keeps the original request', () => {
  it('keeps a manual estimate when planned appointments are used with an unknown rate', async () => {
    const { rpcCalls } = renderWithSession(<App />, { role: 'owner', path: `/projects/${PROJECT_ID}` });
    const edit = await screen.findByRole('button', { name: 'Edit estimate' });
    fireEvent.click(edit);
    const panel = document.getElementById('project-money')!;
    const rate = within(panel).getByLabelText('Hourly rate (GBP)');
    const total = within(panel).getByLabelText('Estimated total (GBP)');
    fireEvent.change(rate, { target: { value: '' } });
    fireEvent.change(total, { target: { value: '1234' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Use planned appointments' }));
    expect(within(panel).getByLabelText('Planned hours')).toHaveValue(6);
    expect(total).toHaveValue(1234);
    expect(within(panel).getByRole('button', { name: 'Hours × rate' })).toBeDisabled();
    expect(rpcCalls.some(call => call.name === 'update_project_estimate')).toBe(false);
    fireEvent.click(within(panel).getByRole('button', { name: 'Save estimate' }));
    await waitFor(() => expect(rpcCalls.find(call => call.name === 'update_project_estimate')?.args)
      .toMatchObject({ p_project_id: PROJECT_ID, p_hourly_rate: null, p_estimate_total: 1234, p_estimated_hours: 6 }));
  });

  it('keeps the client calculator, project estimate and recorded session price separate through an estimate edit', async () => {
    const { rpcCalls } = renderWithSession(<App />, {
      role: 'owner', path: `/projects/${PROJECT_ID}`,
      tableRows: { enquiries: [{ ...ENQUIRY, project_details: {
        schema: 'enquiry-v2', areas: [{ region: 'Arm', placements: ['Full sleeve'], work: ['New tattoo'] }],
        styles: ['Colour realism'],
        calculator_estimate: {
          schema: 'tattoo-estimate-v1', rules_version: '2026-11-25.1', non_binding: true, currency: 'GBP',
          project: { styles: ['colour'], areas: [{ region: 'arm', placements: ['full_sleeve'], work: ['new'] }] },
          result: { numeric: true, price: '£7,840–£9,800', time: '56–70 hours', visits: '8–10 sessions',
            hours: [56,70], sessions: [8,10], cost_gbp: [7840,9800], open: false, provisional: true, cover_up: false },
        },
      } }] },
    });
    const source = await screen.findByTestId('project-source-enquiry');
    expect(source).toHaveTextContent('Client calculator estimate');
    expect(source).toHaveTextContent('£7,840–£9,800');
    expect(source).toHaveTextContent('Indicative only, not an agreed price.');
    const estimate = document.getElementById('project-money')!;
    expect(estimate).not.toBeNull();
    expect(estimate).toHaveTextContent('Estimated total');
    expect(estimate).toHaveTextContent(/£2,520/);
    expect(estimate).not.toHaveTextContent('£7,840–£9,800');
    const sessions = document.getElementById('project-sessions')!;
    expect(sessions).toHaveTextContent('£840');
    expect(sessions).not.toHaveTextContent('£2,520');
    expect(sessions).not.toHaveTextContent('£7,840–£9,800');
    expect(source).not.toHaveTextContent('£840');

    fireEvent.click(within(estimate).getByRole('button', { name: 'Edit estimate' }));
    fireEvent.change(within(estimate).getByLabelText('Estimated total (GBP)'), { target: { value: '3000' } });
    expect(sessions).toHaveTextContent('£840');
    expect(source).toHaveTextContent('£7,840–£9,800');
    expect(rpcCalls.some(call => call.name === 'update_project_estimate')).toBe(false);
    fireEvent.click(within(estimate).getByRole('button', { name: 'Save estimate' }));
    await waitFor(() => expect(rpcCalls.filter(call => call.name === 'update_project_estimate')).toHaveLength(1));
    expect(rpcCalls.find(call => call.name === 'update_project_estimate')?.args)
      .toMatchObject({ p_project_id: PROJECT_ID, p_estimate_total: 3000 });
    expect(rpcCalls.some(call => call.name === 'set_appointment_price')).toBe(false);
    expect(await screen.findByTestId('project-source-enquiry')).toHaveTextContent('£7,840–£9,800');
    expect(document.getElementById('project-sessions')).toHaveTextContent('£840');
  });

  it('shows the client words and enquiry facts on the project page after conversion', async () => {
    renderWithSession(<App />, { role: 'owner', path: `/projects/${PROJECT_ID}` });
    const source = await screen.findByTestId('project-source-enquiry');
    expect(within(source).getByText('Colour realism')).toBeInTheDocument();
    expect(within(source).getByText('A realistic raven with natural lighting.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Original request' })).toBeInTheDocument();
  });
});
