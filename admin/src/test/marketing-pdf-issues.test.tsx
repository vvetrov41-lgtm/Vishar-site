import { render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { LeadMagnetsPage } from '../pages/LeadMagnetsPage';

const fixtures = vi.hoisted(() => ({ language: 'en', loadMarketingHub: vi.fn() }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: fixtures.language, t: (key: string) => key }) }));
vi.mock('../lib/artist-scope', () => ({ useArtistScope: () => ({ selectedArtistId: 'artist-fixture' }) }));
vi.mock('../lib/session', () => ({ useApi: () => fixtures }));

beforeEach(() => {
  fixtures.loadMarketingHub.mockReset().mockResolvedValue({
    guides: [{ id: 'guide-fixture', slug: 'cover-up-guide', artist_name: 'Fixture artist' }],
    sources: [],
    metrics: {
      requests: 11, recipients: 11, subscribers: 9, sent: 11, pdf_issues: 0,
      enquiries: 0, consultations: 0, bookings: 0, completed_tattoo: 0,
    },
  });
});

it.each([
  ['en', 'Tracked PDF link confirmations', 'Direct PDF opens are not counted.'],
  ['ru', 'Подтверждения по ссылкам на PDF', 'Открытия PDF по прямой ссылке не учитываются.'],
])('explains the limited PDF metric without changing the report (%s)', async (language, metric, note) => {
  fixtures.language = language;
  render(<LeadMagnetsPage />);
  const title = await screen.findByText(metric);
  expect(within(title.parentElement!).getByText('0')).toBeInTheDocument();
  expect(screen.getByText(note)).toBeInTheDocument();
  expect(fixtures.loadMarketingHub).toHaveBeenCalledTimes(1);
});
