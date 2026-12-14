import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CreativeObservationTimeline } from '../components/CreativeObservationTimeline';
import type { CreativeObservationReport, CreativeObservationScope } from '../lib/creative-observation-report';

const first: CreativeObservationScope = { account_id: 'act_111', ad_id: '901', timezone: 'Europe/London', since: '2026-12-01', until: '2026-12-01' };
// Keep the artist, ad, timezone and dates constant so only the account can reset the timeline.
const second = { ...first, account_id: 'act_222' };
const props = { artistId: 'synthetic-artist', label: (_ru: string, en: string) => en, locale: 'en-GB' };
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Show history' }));
const history = () => within(screen.getByRole('region', { name: 'Creative history 901' }));

function report(scope: CreativeObservationScope, ids: string[]): CreativeObservationReport {
  return {
    ...scope, version: 1, status: 'observations_present', history_complete: false, truncated: false,
    observations: ids.map(new_creative_id => ({
      source: 'meta_activity', event_type: 'update_ad_creative', at: '2026-12-01T12:00:00.000Z',
      attempt_started_at: null, detail: 'one_sided', old_creative_id: null, new_creative_id,
      first_observed_at: '2026-12-01T12:00:01.000Z', last_observed_at: '2026-12-01T12:00:01.000Z',
    })),
  };
}
const firstReport = report(first, ['701', '702', '703']);
const secondReport = report(second, ['801']);

it.each(['visible', 'pending'] as const)('isolates the same ad selection across accounts, first result %s', async firstState => {
  let resolveFirst!: (value: CreativeObservationReport) => void;
  const pending = new Promise<CreativeObservationReport>(resolve => { resolveFirst = resolve; });
  const load = vi.fn().mockImplementation((_artist, scope: CreativeObservationScope) =>
    scope.account_id === first.account_id ? pending : Promise.resolve(secondReport));
  const { rerender } = render(<CreativeObservationTimeline {...props} scope={first} load={load} />);
  open();
  if (firstState === 'visible') {
    await act(async () => resolveFirst(firstReport));
    expect(history().getAllByRole('listitem')).toHaveLength(3);
  } else {
    expect(history().getByText('Loading history…')).toBeInTheDocument();
  }

  rerender(<CreativeObservationTimeline {...props} scope={second} load={load} />);
  expect(history().getByRole('button', { name: 'Show history' })).toHaveAttribute('aria-expanded', 'false');
  expect(history().queryAllByRole('listitem')).toHaveLength(0);
  expect(load.mock.calls).toEqual([[props.artistId, first]]);

  open();
  expect(await history().findByText(/New ID: 801/)).toBeInTheDocument();
  if (firstState === 'pending') await act(async () => resolveFirst(firstReport));
  expect(history().queryByText(/New ID: 70[123]/)).not.toBeInTheDocument();
  expect(history().getAllByRole('listitem')).toHaveLength(1);
  expect(history().getByText(/do not establish complete history or spend/)).toBeInTheDocument();
  expect(load.mock.calls).toEqual([[props.artistId, first], [props.artistId, second]]);
});
