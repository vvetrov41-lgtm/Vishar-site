import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketingSpendPanel } from '../pages/LeadMagnetsPage';

const api = vi.hoisted(() => ({ loadMarketingSpend: vi.fn(), loadMarketingAdSpend: vi.fn(), loadCreativeObservations: vi.fn() }));
vi.mock('../lib/session', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/session')>(),
  useApi: () => api,
}));

const account = {
  artist_id: 'artist-a', artist_name: 'Fixture artist', account_id: 'act_1001',
  currency: 'GBP', timezone: 'Europe/London', since: '2026-11-27', until: '2026-12-03',
  status: 'complete', covered_days: 7, expected_days: 7,
  oldest_extracted_at: '2026-12-04T10:00:00Z', spend_minor: 6215,
};
const props = {
  artistId: 'artist-a', start: account.since, end: account.until, campaign: '3001',
  label: (_ru: string, en: string) => en, locale: 'en-GB',
};
const ads = {
  date_basis: 'meta_account_local', grain: 'ad', campaign_id: '3001',
  accounts: [{ ...account, grain: 'ad', ads: [
    { campaign_id: '3001', adset_id: '2001', ad_id: '1002', spend_minor: 5501 },
    { campaign_id: '3001', adset_id: '2001', ad_id: '1001', spend_minor: 714 },
  ] }],
};

beforeEach(() => {
  vi.resetAllMocks();
  api.loadMarketingSpend.mockResolvedValue({ date_basis: 'meta_account_local', campaign_id: '3001', accounts: [
    { ...account, campaigns: [{ campaign_id: '3001', campaign_name: 'Fixture campaign', spend_minor: 6215 }], cohort: null },
  ] });
  api.loadMarketingAdSpend.mockResolvedValue(ads);
});

afterEach(() => vi.unstubAllEnvs());

describe('ad spend detail', () => {
  it('explicitly identifies the initial history limitation without inventing spend or fetching history', async () => {
    vi.stubEnv('VITE_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED', 'true');
    api.loadMarketingAdSpend.mockResolvedValue({ ...ads, accounts: [{ ...account, grain: 'ad', status: 'incomplete', spend_minor: null, ads: [] }] });
    render(<MarketingSpendPanel {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show spend by ad' }));
    const section = await screen.findByRole('region', { name: 'Spend by ad' });
    expect(await within(section).findByText(/creative history is available only for ads listed in the spend breakdown/)).toBeInTheDocument();
    expect(within(section).queryByText('£0.00')).not.toBeInTheDocument();
    expect(api.loadCreativeObservations).not.toHaveBeenCalled();
  });
  it('keeps history limitation hidden during dormant release', async () => {
    vi.stubEnv('VITE_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED', 'false');
    api.loadMarketingAdSpend.mockResolvedValue({ ...ads, accounts: [{ ...account, grain: 'ad', status: 'incomplete', spend_minor: null, ads: [] }] });
    render(<MarketingSpendPanel {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show spend by ad' }));
    const section = await screen.findByRole('region', { name: 'Spend by ad' });
    await within(section).findByText('Insufficient data to calculate spend.');
    expect(within(section).queryByText(/creative history is available only/)).not.toBeInTheDocument();
    expect(api.loadCreativeObservations).not.toHaveBeenCalled();
  });
  it('loads only on request, keeps filters and preserves separate ad IDs', async () => {
    render(<MarketingSpendPanel {...props} />);
    expect(await screen.findByText('Fixture campaign')).toBeInTheDocument();
    expect(api.loadMarketingAdSpend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show spend by ad' }));
    const section = await screen.findByRole('region', { name: 'Spend by ad' });
    expect(await within(section).findByText('£55.01')).toBeInTheDocument();
    expect(within(section).getByText('Ad 1002')).toBeInTheDocument();
    expect(within(section).getByText('£7.14')).toBeInTheDocument();
    expect(api.loadMarketingAdSpend).toHaveBeenCalledWith('artist-a', account.since, account.until, '3001');
    fireEvent.click(screen.getByRole('button', { name: 'Hide ads' }));
    expect(screen.queryByRole('region', { name: 'Spend by ad' })).not.toBeInTheDocument();
  });
  it('refreshes the open breakdown together with campaign spend', async () => {
    render(<MarketingSpendPanel {...props} />);
    expect(await screen.findByText('Fixture campaign')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show spend by ad' }));
    expect(await within(screen.getByRole('region', { name: 'Spend by ad' })).findByText('£55.01')).toBeInTheDocument();
    api.loadMarketingAdSpend.mockResolvedValue({ ...ads, accounts: [{ ...account, spend_minor: 6315, grain: 'ad',
      ads: [{ ...ads.accounts[0].ads[0], spend_minor: 5601 }, ads.accounts[0].ads[1]] }] });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh spend' }));
    const region = await screen.findByRole('region', { name: 'Spend by ad' });
    expect(await within(region).findByText('£56.01')).toBeInTheDocument();
    expect(within(region).queryByText('£55.01')).not.toBeInTheDocument();
    expect(api.loadMarketingSpend).toHaveBeenCalledTimes(2);
    expect(api.loadMarketingAdSpend).toHaveBeenCalledTimes(2);
  });
  it('does not present missing data as zero', async () => {
    api.loadMarketingAdSpend.mockResolvedValue({ ...ads, accounts: [{ ...account, grain: 'ad', status: 'incomplete', spend_minor: null, ads: [] }] });
    render(<MarketingSpendPanel {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show spend by ad' }));
    const section = await screen.findByRole('region', { name: 'Spend by ad' });
    expect(await within(section).findByText('Insufficient data to calculate spend.')).toBeInTheDocument();
    expect(within(section).queryByText('£0.00')).not.toBeInTheDocument();
  });
  it('keeps the campaign panel available when the ad RPC is not deployed', async () => {
    api.loadMarketingAdSpend.mockRejectedValue(new Error('Ad spend breakdown is unavailable.'));
    render(<MarketingSpendPanel {...props} />);
    expect(await screen.findByText('Fixture campaign')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show spend by ad' }));
    const section = await screen.findByRole('region', { name: 'Spend by ad' });
    expect(await within(section).findByText('Ad spend breakdown is unavailable.')).toBeInTheDocument();
    expect(screen.getByText('Fixture campaign')).toBeInTheDocument();
  });
});

describe('ad account selection', () => {
  const newAccount = {...account, account_id: 'act_1003', status: 'unavailable', spend_minor: null, covered_days: 0};
  const otherAccount = {...account, account_id: 'act_1004', artist_id: 'artist-b', artist_name: 'Other artist'};
  const campaignRow = {campaign_id: '3001', campaign_name: 'Legacy campaign', spend_minor: 6215};
  const spendReport = (accounts = [account, newAccount]) => ({
    date_basis: 'meta_account_local', campaign_id: '3001',
    accounts: accounts.map(row => ({...row, campaigns: row.account_id === account.account_id ? [campaignRow] : [], cohort: null})),
  });

  it('requires an explicit choice for two accounts and never substitutes historical spend for missing data', async () => {
    api.loadMarketingSpend.mockResolvedValue(spendReport());
    render(<MarketingSpendPanel {...props} />);
    const select = await screen.findByRole('combobox', {name: 'Meta ad account'});
    expect(screen.queryByText('Legacy campaign')).not.toBeInTheDocument();

    fireEvent.change(select, {target: {value: 'act_1003'}});
    expect(screen.getByText('No data received', {exact: false})).toBeInTheDocument();
    expect(screen.queryByText('Legacy campaign')).not.toBeInTheDocument();
    expect(screen.queryByText('£0.00')).not.toBeInTheDocument();

    fireEvent.change(select, {target: {value: 'act_1001'}});
    expect(screen.getByText('Legacy campaign')).toBeInTheDocument();
  });

  it('does not present legacy artist-level receipts as account-level results', async () => {
    const report = spendReport();
    api.loadMarketingSpend.mockResolvedValue({...report, accounts: [
      {...report.accounts[0], cohort: {bookings: 7, confirmed_receipts_gbp: 900,
        cost_per_guide_linked_booking_gbp: 10, guide_linked_receipts_to_spend: 2}},
      report.accounts[1],
    ]});
    render(<MarketingSpendPanel {...props} />);
    const select = await screen.findByRole('combobox', {name: 'Meta ad account'});
    fireEvent.change(select, {target: {value: 'act_1001'}});
    expect(screen.getByText('Account-level linked receipts are not yet verified.')).toBeInTheDocument();
    expect(screen.queryByText('£900.00')).not.toBeInTheDocument();
    expect(screen.getByText('£62.15')).toBeInTheDocument();
  });

  it('waits for the refreshed account list before loading ads again', async () => {
    api.loadMarketingSpend.mockResolvedValue(spendReport());
    render(<MarketingSpendPanel {...props} />);
    const select = await screen.findByRole('combobox', {name: 'Meta ad account'});
    fireEvent.change(select, {target: {value: 'act_1001'}});
    fireEvent.click(screen.getByRole('button', {name: 'Show spend by ad'}));
    expect(await screen.findByText('Ad 1002')).toBeInTheDocument();
    expect(api.loadMarketingAdSpend).toHaveBeenCalledTimes(1);

    let completeRefresh!: (report: ReturnType<typeof spendReport>) => void;
    api.loadMarketingSpend.mockReturnValueOnce(new Promise(resolve => {completeRefresh = resolve;}));
    fireEvent.click(screen.getByRole('button', {name: 'Refresh spend'}));
    expect(api.loadMarketingSpend).toHaveBeenCalledTimes(2);
    expect(api.loadMarketingAdSpend).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Ad 1002')).not.toBeInTheDocument();

    completeRefresh(spendReport([newAccount]));
    expect(await screen.findByText('The selected account is no longer available.')).toBeInTheDocument();
    expect(api.loadMarketingAdSpend).toHaveBeenCalledTimes(1);
  });

  it('keeps ad breakdown scoped and does not fall back if a selected account disappears on refresh', async () => {
    api.loadMarketingSpend.mockResolvedValue(spendReport());
    api.loadMarketingAdSpend.mockResolvedValue({...ads, accounts: [
      ...ads.accounts, {...newAccount, grain: 'ad', ads: []},
    ]});
    render(<MarketingSpendPanel {...props} />);
    const select = await screen.findByRole('combobox', {name: 'Meta ad account'});
    fireEvent.change(select, {target: {value: 'act_1003'}});
    fireEvent.click(screen.getByRole('button', {name: 'Show spend by ad'}));
    const region = screen.getByRole('region', {name: 'Spend by ad'});
    expect(await within(region).findByText('Insufficient data to calculate spend.')).toBeInTheDocument();
    expect(within(region).queryByText('Ad 1002')).not.toBeInTheDocument();
    api.loadMarketingSpend.mockResolvedValue(spendReport([account]));
    fireEvent.click(screen.getByRole('button', {name: 'Refresh spend'}));
    expect(await screen.findByText('The selected account is no longer available.')).toBeInTheDocument();
    expect(screen.queryByText('Legacy campaign')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', {name: 'Spend by ad'})).not.toBeInTheDocument();
  });

  it('preserves separate cards when each artist has only one account and no artist filter is applied', async () => {
    api.loadMarketingSpend.mockResolvedValue(spendReport([account, otherAccount]));
    render(<MarketingSpendPanel {...props} artistId={null} />);
    expect(await screen.findByText('Legacy campaign')).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Other artist · act_1004'})).toBeInTheDocument();
  });
});
