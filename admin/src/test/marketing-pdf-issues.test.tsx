import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { LeadMagnetsPage } from '../pages/LeadMagnetsPage';
import coverUpSequence from '../../../workers/lib/lead-magnets/sequence.json';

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

it('shows Day 21 and Day 30 with earlier sequence steps and actual delivery counts', async () => {
  fixtures.language = 'en';
  fixtures.loadMarketingHub.mockResolvedValue({
    guides: [{ id: 'guide-fixture', slug: 'cover-up-guide', artist_name: 'Fixture artist', nurture_enabled: true }],
    sources: [],
    metrics: { requests: 11, recipients: 11, subscribers: 9, sent: 11, pdf_issues: 0,
      enquiries: 0, consultations: 0, bookings: 0, completed_tattoo: 0 },
    sequence: [{ step: 14, status: 'sent', count: 5 }, { step: 21, status: 'pending', count: 4 }, { step: 30, status: 'pending', count: 3 }],
  });
  render(<LeadMagnetsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Email sequences' }));
  expect(await screen.findByText('Day 14')).toBeInTheDocument();
  const day21 = await screen.findByText('Day 21');
  const day21Row = within(day21.parentElement!);
  const template = coverUpSequence.schedule.find(item => item.step === 21)!;
  expect(day21Row.getByText('Queued 4')).toBeInTheDocument();
  expect(day21Row.getByText(`Email 4 · ${template.subject}`)).toBeInTheDocument();
  expect(day21Row.getByText('7 days after the Day 14 email was actually sent.')).toBeInTheDocument();
  expect(day21Row.getByText(template.preheader!)).toBeInTheDocument();
  expect(day21Row.getByText('Email text').parentElement?.querySelector('.marketing-email-body')?.textContent).toBe(template.body);
  const day30 = within((await screen.findByText('Day 30')).parentElement!);
  const day30Template = coverUpSequence.schedule.find(item => item.step === 30)!;
  expect(day30.getByText('Queued 3')).toBeInTheDocument();
  expect(day30.getByText(`Email 5 · ${day30Template.subject}`)).toBeInTheDocument();
  expect(day30.getByText('9 days after the Day 21 email was actually sent.')).toBeInTheDocument();
  expect(day30.getByText(day30Template.preheader!)).toBeInTheDocument();
  expect(day30.getByText('Email text').parentElement?.querySelector('.marketing-email-body')?.textContent).toBe(day30Template.body);
  expect(screen.getByText('Sent means the mail provider accepted the email, not confirmed inbox delivery.')).toBeInTheDocument();
});


it('does not label mixed guide counts as the Cover-up Guide sequence', async () => {
  fixtures.language = 'en';
  fixtures.loadMarketingHub.mockResolvedValue({
    guides: [
      { id: 'guide-fixture', slug: 'cover-up-guide', artist_name: 'Fixture artist', nurture_enabled: true },
      { id: 'other-guide', slug: 'another-guide', artist_name: 'Fixture artist', nurture_enabled: true },
    ],
    sources: [],
    metrics: { requests: 11, recipients: 11, subscribers: 9, sent: 11, pdf_issues: 0,
      enquiries: 0, consultations: 0, bookings: 0, completed_tattoo: 0 },
    sequence: [{ step: 21, status: 'pending', count: 4 }],
  });
  render(<LeadMagnetsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Email sequences' }));
  const row = within((await screen.findByText('Day 21')).parentElement!);
  expect(row.getByText('Queued 4')).toBeInTheDocument();
  expect(row.queryByText(/How much does a tattoo cover-up cost/)).not.toBeInTheDocument();
  expect(row.queryByText('Email text')).not.toBeInTheDocument();
});
