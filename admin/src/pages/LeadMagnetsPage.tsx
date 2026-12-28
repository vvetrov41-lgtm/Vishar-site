import { useState } from 'react';
import { useAsync } from '../components/AsyncData';
import { CreativeObservationTimeline } from '../components/CreativeObservationTimeline';
import { GeoMarketingTabCandidate } from '../components/GeoMarketingTabCandidate';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { useApi } from '../lib/session';
import { useArtistScope } from '../lib/artist-scope';
import { DEFAULT_TIMEZONE, zonedTimestamp } from '../lib/calendar-week';
import { useLanguage } from '../lib/i18n';
import type { MarketingFilters, MarketingReport } from '../lib/lead-magnets-api';
import coverUpSequence from '../../../workers/lib/lead-magnets/sequence.json';
import './LeadMagnetsPage.css';

const GEO_ENABLED = import.meta.env.VITE_CRM_SURFACE === 'internal' && import.meta.env.VITE_MARKETING_GEO_ENABLED === 'true';
const TABS = [
  ['overview', 'Обзор', 'Overview'],
  ['guides', 'Гайды', 'Guides'],
  ['subscribers', 'Подписчики', 'Subscribers'],
  ['email', 'Рассылки', 'Email sequences'],
  ['ads', 'Реклама', 'Ads'],
] as const;
const STEPS = [0, 3, 7, 14, 21, 30];
const PAGE_SIZE = 25;
type Labels = (russian: string, english: string) => string;

function dayBoundary(value: string, nextDay = false) {
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(zonedTimestamp({ year, month, day: day + Number(nextDay) }, DEFAULT_TIMEZONE)).toISOString();
}

function guideTitle(slug: string) {
  return slug === 'cover-up-guide' ? 'Cover-up Guide' : slug;
}

function statusLabel(status: string, label: Labels) {
  switch (status) {
    case 'sent': return label('Отправлено', 'Sent');
    case 'pending': return label('В очереди', 'Queued');
    case 'leased': return label('Отправляется', 'Sending');
    case 'cancelled': return label('Отменено', 'Cancelled');
    case 'failed': return label('Ошибка, ожидает повтора', 'Failed, retry pending');
    case 'dead_letter': return label('Требует внимания', 'Needs attention');
    default: return status;
  }
}

function formatTime(date: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: DEFAULT_TIMEZONE,
  }).format(new Date(date));
}

function ContactHistory({ filters, label, locale }: { filters: MarketingFilters; label: Labels; locale: string }) {
  const api = useApi();
  const { data, loading, error, reload } = useAsync(
    () => api.loadMarketingHub(filters),
    [api, filters.artistId, filters.contactId, filters.guideId, filters.since, filters.until, filters.source, filters.campaign, filters.includeTest],
  );
  if (loading) return <LoadingState />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  const contact = data?.recipients[0];
  if (!contact || !data?.history) return <EmptyState title={label('Контакт недоступен', 'Contact unavailable')} />;

  const events = [
    ...data.history.requests.map(request => ({
      id: request.id,
      at: request.created_at,
      title: label('Запросил гайд', 'Requested the guide'),
      note: [
        request.marketing_opt_in ? label('Согласие на рассылку', 'Marketing opt-in') : label('Без согласия на рассылку', 'No marketing opt-in'),
        request.attribution_consent ? label('Согласие на атрибуцию', 'Attribution consent') : label('Без согласия на атрибуцию', 'No attribution consent'),
      ].join(' · '),
    })),
    ...data.history.jobs.map(job => ({
      id: job.id,
      at: job.sent_at ?? job.due_at,
      title: `${label('Письмо', 'Email')} · ${label('День', 'Day')} ${job.step} · ${statusLabel(job.status, label)}`,
      note: job.error_code ?? '',
    })),
    ...data.history.issues.map(issue => ({
      id: [issue.enrolment_id, issue.asset_version, issue.channel].join('/'),
      at: issue.issued_at,
      title: label('Выдан PDF', 'PDF issued'),
      note: `${issue.asset_version} · ${issue.channel === 'email' ? label('Письмо', 'Email') : label('Сайт', 'Website')}`,
    })),
  ];
  return <>
    <p>{contact.email}</p>
    <p>{contact.marketing_suppressed_at
      ? `${label('Отписался', 'Unsubscribed')} · ${formatTime(contact.marketing_suppressed_at, locale)}`
      : contact.subscribed ? label('Подписан на рассылку', 'Subscribed to marketing') : label('Получатель гайда', 'Guide recipient')}</p>
    <p>{[contact.source === 'unattributed' ? label('Источник неизвестен', 'Unknown source') : contact.source, contact.campaign, contact.creative].filter(Boolean).join(' · ')}</p>
    <ul className="marketing-list">
      {events.sort((a, b) => b.at.localeCompare(a.at)).map(event => <li key={event.id}>
        <strong>{event.title}</strong>
        <span>{formatTime(event.at, locale)}{event.note ? ` · ${event.note}` : ''}</span>
      </li>)}
    </ul>
  </>;
}

function AdSpendBreakdown({ artistId, start, end, campaign, label, locale, scopes }: {
  artistId: string | null; start: string; end: string; campaign: string | null; label: Labels; locale: string;
  scopes: ReadonlyMap<string, string>;
}) {
  const api = useApi();
  const { data, loading, error, reload } = useAsync(
    () => api.loadMarketingAdSpend(artistId, start || null, end || null, campaign),
    [api, artistId, start, end, campaign],
  );
  const money = (minor: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'GBP' }).format(minor / 100);
  const accounts = (data?.accounts ?? []).filter(account => scopes.get(account.account_id) === account.artist_id);
  return <section aria-label={label('Расходы по объявлениям', 'Spend by ad')}>
    <h4>{label('Расходы по объявлениям', 'Spend by ad')}</h4>
    <p>{label('Расходы по ID объявления. История смены креативов и записи клиентов на этом уровне пока не подтверждены.', 'Spend by ad ID. Creative changes and linked bookings are not yet verified at this level.')}</p>
    {loading ? <LoadingState /> : error ? <ErrorState message={error} onRetry={reload} /> : !accounts.length
      ? <EmptyState title={label('Нет детализации для выбранного аккаунта', 'No ad breakdown for the selected account')} />
      : accounts.map(account => <div key={account.account_id} className="marketing-spend-account">
        <h4>{account.artist_name} · {account.account_id}</h4>
        <p>{account.since} – {account.until} · {account.timezone}</p>
        <p>{account.status === 'complete' ? label('Полный период', 'Complete period')
          : account.status === 'partial_today' ? label('Текущий день не завершён', 'Current day is incomplete')
          : account.status === 'stale' ? label('Данные устарели', 'Data is stale')
          : label('Детализация недоступна', 'Breakdown unavailable')} · {account.covered_days}/{account.expected_days} {label('дней', 'days')}</p>
        {import.meta.env.VITE_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED === 'true' &&
          (account.spend_minor === null || !account.ads.length) &&
          <p>{label('В этой версии история креативов доступна только для объявлений, перечисленных в детализации расходов. Отсутствие расходов не подтверждает отсутствие изменений.', 'In this version, creative history is available only for ads listed in the spend breakdown. Missing spend does not establish that there were no creative changes.')}</p>}
        {account.spend_minor === null ? <p>{label('Недостаточно данных для расчёта расходов.', 'Insufficient data to calculate spend.')}</p>
          : <>
            <p>{label('Всего', 'Total')}: <strong>{money(account.spend_minor)}</strong></p>
            {account.ads.length ? <ul className="marketing-list">
              {account.ads.map(row => <li key={row.ad_id}>
                <strong>{money(row.spend_minor)}</strong>
                <span>{label('Объявление', 'Ad')} {row.ad_id}</span>
                <span>{label('Кампания', 'Campaign')} {row.campaign_id}</span>
                {import.meta.env.VITE_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED === 'true' &&
                 Number.isFinite(Date.parse(account.since)) && Number.isFinite(Date.parse(account.until)) &&
                 Date.parse(account.until) >= Date.parse(account.since) &&
                 Date.parse(account.until) - Date.parse(account.since) <= 30 * 86400000 &&
                  <CreativeObservationTimeline artistId={account.artist_id}
                    scope={{account_id: account.account_id,ad_id: row.ad_id,timezone: account.timezone,since: account.since,until: account.until}}
                    load={api.loadCreativeObservations} label={label} locale={locale} />}
              </li>)}
            </ul> : <p>{label('Нет расходов по объявлениям за этот период.', 'No ad spend in this period.')}</p>}
          </>}
      </div>)}
  </section>;
}

export function MarketingSpendPanel({ artistId, start, end, campaign, label, locale }: {
  artistId: string | null; start: string; end: string; campaign: string | null; label: Labels; locale: string;
}) {
  const api = useApi();
  const [selectedCampaign, setSelectedCampaign] = useState(campaign && /^[1-9][0-9]{1,24}$/.test(campaign) ? campaign : '');
  const [reportRefreshEpoch, setReportRefreshEpoch] = useState(0);
  const reportKey = JSON.stringify([artistId, start, end, selectedCampaign, reportRefreshEpoch]);
  const { data: observation, loading, error, reload } = useAsync(
    async () => ({api, reportKey, report: await api.loadMarketingSpend(
      artistId, start || null, end || null, selectedCampaign || null,
    )}),
    [api, reportKey],
  );
  // useAsync retains its last result while loading. Do not let that result
  // authorize a new breakdown request after a filter change or refresh.
  const data = observation?.api === api && observation.reportKey === reportKey
    ? observation.report : null;
  const [campaignInput, setCampaignInput] = useState(selectedCampaign);
  const [selectedAccount, setSelectedAccount] = useState('');
  const accounts = (data?.accounts ?? []).filter(account => !artistId || account.artist_id === artistId);
  const artistAccountCounts = new Map<string, number>();
  for (const account of accounts) {
    artistAccountCounts.set(account.artist_id, (artistAccountCounts.get(account.artist_id) ?? 0) + 1);
  }
  const needsChoice = [...artistAccountCounts.values()].some(count => count > 1);
  const visibleAccounts = selectedAccount
    ? accounts.filter(account => account.account_id === selectedAccount)
    : needsChoice ? [] : accounts;
  const scopes = new Map(visibleAccounts.map(account => [account.account_id, account.artist_id]));
  const [showAdBreakdown, setShowAdBreakdown] = useState(false);
  const refreshSpend = () => { reload(); setReportRefreshEpoch(value => value + 1); };
  const money = (amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'GBP' }).format(amount);
  return <div className="marketing-spend-panel">
    <p>{label('Расходы относятся ко всей кампании, а не к отдельному гайду. Даты соответствуют часовому поясу рекламного аккаунта. Без дат показываются последние 8 дней.', 'Spend covers the whole campaign, not an individual guide. Dates use the ad account time zone. With no dates, the last 8 days are shown.')}</p>
    <p>{label('Названия получены из Meta при загрузке данных; это не история переименований.', 'Names are observed when data is fetched from Meta, not a rename history.')}</p>
    <form className="marketing-filters" onSubmit={event => { event.preventDefault(); setSelectedCampaign(campaignInput.trim()); }}>
      <label>{label('ID кампании Meta', 'Meta campaign ID')}<input value={campaignInput} inputMode="numeric" pattern="[1-9][0-9]{1,24}" onChange={event => setCampaignInput(event.target.value)} /></label>
      <button type="submit">{label('Показать', 'Apply')}</button>
      {selectedCampaign && <button type="button" onClick={() => { setSelectedCampaign(''); setCampaignInput(''); }}>{label('Все кампании', 'All campaigns')}</button>}
      {!loading && !error && (accounts.length > 1 || selectedAccount) && <label>
        {label('Рекламный аккаунт Meta', 'Meta ad account')}
        <select value={selectedAccount} onChange={event => setSelectedAccount(event.target.value)}>
          <option value="">{needsChoice
            ? label('Выбери рекламный аккаунт', 'Choose an ad account')
            : label('Все доступные аккаунты', 'All accessible accounts')}</option>
          {selectedAccount && visibleAccounts.length === 0 && <option value={selectedAccount} disabled>{selectedAccount}</option>}
          {accounts.map(account => <option key={account.account_id} value={account.account_id}>
            {account.artist_name} · {account.account_id}
          </option>)}
        </select>
      </label>}
      <button type="button" onClick={refreshSpend}>{label('Обновить расходы', 'Refresh spend')}</button>
    </form>
    {loading ? <LoadingState /> : error ? <ErrorState message={error} onRetry={reload} />
      : selectedAccount && visibleAccounts.length === 0
      ? <EmptyState title={label('Выбранный рекламный аккаунт больше недоступен.', 'The selected account is no longer available.')} />
      : accounts.length === 0
      ? <EmptyState title={label('Нет доступных рекламных аккаунтов', 'No accessible ad accounts')} />
      : needsChoice && !selectedAccount
      ? <p>{label('Выбери аккаунт, чтобы увидеть расходы отдельно.', 'Choose an account to see its spend separately.')}</p>
      : visibleAccounts.map(account => {
      // The legacy server cohort is artist/campaign-scoped, not account-scoped.
      const multipleForArtist = (artistAccountCounts.get(account.artist_id) ?? 0) > 1;
      const cohort = multipleForArtist ? null : account.cohort;
      const status = account.status === 'complete' ? label('Полный период', 'Complete period')
        : account.status === 'partial_today' ? label('Текущий день не завершён', 'Current day is incomplete')
        : account.status === 'stale' ? label('Данные устарели', 'Data is stale')
        : account.status === 'incomplete' ? label('Не все дни загружены', 'Missing days')
        : label('Данные ещё не поступили', 'No data received');
      return <div className="marketing-spend-account" key={account.account_id}>
        <h3>{account.artist_name} · {account.account_id}</h3>
        <p>{account.since} – {account.until} · {account.timezone}</p>
        <p>{status} · {account.covered_days}/{account.expected_days} {label('дней', 'days')}</p>
        <div className="lead-magnet-metrics">
          <div><span>{label('Расходы Meta', 'Meta spend')}</span><strong>{account.spend_minor === null ? '—' : money(account.spend_minor / 100)}</strong></div>
          {cohort && <>
            <div><span>{label('Связанные с гайдами записи', 'Guide-linked bookings')}</span><strong>{cohort.bookings}</strong></div>
            <div><span>{label('Стоимость связанной записи', 'Cost per guide-linked booking')}</span><strong>{cohort.cost_per_guide_linked_booking_gbp === null ? '—' : money(cohort.cost_per_guide_linked_booking_gbp)}</strong></div>
            <div><span>{label('Подтверждённые поступления', 'Confirmed linked receipts')}</span><strong>{money(cohort.confirmed_receipts_gbp)}</strong></div>
            <div><span>{label('Поступления / расходы', 'Linked receipts / spend')}</span><strong>{cohort.guide_linked_receipts_to_spend.toFixed(2)}×</strong></div>
          </>}
        </div>
        {cohort ? <p>{label('Учитываются поступления по связанным заявкам из всех гайдов выбранной кампании. Это не общая выручка или прибыль рекламы.', 'Receipts are linked to requests across all guides in the selected campaign. This is not total ad revenue or profit.')}</p>
          : multipleForArtist
          ? <p>{label('Поступления по отдельным аккаунтам пока не подтверждены.', 'Account-level linked receipts are not yet verified.')}</p>
          : <p>{label('Для расчёта отношения поступлений к расходам выбери кампанию и полный завершённый период с данными.', 'Select a campaign and a fully covered, closed period for the receipts-to-spend ratio.')}</p>}
        {selectedCampaign && account.campaigns[0]?.campaign_name && <p>{account.campaigns[0].campaign_name}</p>}
        {!selectedCampaign && account.campaigns.length > 0 && <ul className="marketing-list">
          {account.campaigns.map(row => <li key={row.campaign_id}><button type="button" className="marketing-contact" onClick={() => { setSelectedAccount(account.account_id); setSelectedCampaign(row.campaign_id); setCampaignInput(row.campaign_id); }}><strong title={row.campaign_id}>{row.campaign_name || row.campaign_id}</strong><span>{money(row.spend_minor / 100)}</span></button></li>)}
        </ul>}
      </div>;
    })}
    <button type="button" aria-expanded={showAdBreakdown} onClick={() => setShowAdBreakdown(value => !value)}>
      {showAdBreakdown ? label('Скрыть объявления', 'Hide ads') : label('Показать расходы по объявлениям', 'Show spend by ad')}
    </button>
    {showAdBreakdown && !loading && !error && visibleAccounts.length > 0 && <AdSpendBreakdown
      key={JSON.stringify([reportKey, [...scopes]])}
      artistId={artistId} start={start} end={end} campaign={selectedCampaign || null}
      label={label} locale={locale} scopes={scopes} />}
  </div>;
}

function MarketingContent({ artistId, label, locale }: { artistId: string | null; label: Labels; locale: string }) {
  const api = useApi();
  const [tab, setTab] = useState<typeof TABS[number][0] | 'geo'>('overview');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [guideId, setGuideId] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [includeTest, setIncludeTest] = useState(false);
  const [contact, setContact] = useState<MarketingReport['recipients'][number] | null>(null);
  const [offset, setOffset] = useState(0);
  const [source, campaign] = sourceFilter ? JSON.parse(sourceFilter) as [string, string] : [null, null];
  const filters = {
    artistId, since: dayBoundary(start), until: dayBoundary(end, true),
    guideId: guideId || null, source, campaign, includeTest, offset,
  };
  const { data, loading, error, reload } = useAsync(
    () => api.loadMarketingHub(filters),
    [api, artistId, start, end, guideId, sourceFilter, includeTest, offset],
  );
  const resetPage = () => { setOffset(0); setContact(null); };
  const overviewMetrics = data && [
    [label('Запросы гайдов', 'Guide requests'), data.metrics.requests],
    [label('Получатели', 'Recipients'), data.metrics.recipients],
    [label('Активные подписчики', 'Active subscribers'), data.metrics.subscribers],
    [label('Гайд отправлен', 'Guide emails sent'), data.metrics.sent],
    [label('Подтверждения по ссылкам на PDF', 'Tracked PDF link confirmations'), data.metrics.pdf_issues],
    [label('Заявки с атрибуцией', 'Attributed enquiries'), data.metrics.enquiries],
    [label('Консультации', 'Consultations'), data.metrics.consultations],
    [label('Записи на тату', 'Tattoo bookings'), data.metrics.bookings],
    [label('Завершённые тату-сеансы', 'Completed tattoo visits'), data.metrics.completed_tattoo],
  ];
  const selectedGuides = data?.guides.filter(guide => !guideId || guide.id === guideId) ?? [];
  const nurtureEnabled = selectedGuides.some(guide => guide.nurture_enabled);
  // The deployed Cover-up Guide templates are canonical Worker source. Do not
  // attach their subjects to an aggregate containing another guide.
  const showCoverUpSequence = selectedGuides.length > 0 && selectedGuides.every(guide => guide.slug === coverUpSequence.campaign);
  const emailSteps = showCoverUpSequence ? coverUpSequence.schedule.map(template => template.step) : STEPS;

  return <div className="lead-magnets-page">
    <nav className="marketing-tabs" aria-label={label('Маркетинг', 'Marketing')}>
      {TABS.map(([key, ru, en]) => <button key={key} type="button" aria-pressed={tab === key}
        onClick={() => { setTab(key); setContact(null); }}>{label(ru, en)}</button>)}
      {GEO_ENABLED&&<button type="button" aria-pressed={tab==='geo'} onClick={()=>setTab('geo')}>{label('GEO','GEO')}</button>}
    </nav>
    {tab==='geo'&&GEO_ENABLED?<GeoMarketingTabCandidate artistId={artistId} label={label}/>:<>
    <div className="marketing-filters">
      <label>{label('С даты', 'From')}<input type="date" value={start} max={end || undefined}
        onChange={event => { setStart(event.target.value); resetPage(); }} /></label>
      <label>{label('По дату', 'To')}<input type="date" value={end} min={start || undefined}
        onChange={event => { setEnd(event.target.value); resetPage(); }} /></label>
      <label>{label('Гайд', 'Guide')}<select value={guideId} onChange={event => {
        setGuideId(event.target.value); setSourceFilter(''); resetPage();
      }}>
        <option value="">{label('Все гайды', 'All guides')}</option>
        {data?.guides.map(guide => <option key={guide.id} value={guide.id}>{guideTitle(guide.slug)} · {guide.artist_name}</option>)}
      </select></label>
      <label>{label('Источник и кампания', 'Source and campaign')}<select value={sourceFilter}
        onChange={event => { setSourceFilter(event.target.value); resetPage(); }}>
        <option value="">{label('Все источники', 'All sources')}</option>
        {data?.sources.map(row => {
          const value = JSON.stringify([row.source, row.campaign]);
          return <option key={value} value={value}>{row.source === 'unattributed' ? label('Без атрибуции', 'Unattributed') : row.source}
            {row.campaign ? ` · ${row.campaign}` : ''}</option>;
        })}
      </select></label>
      <label className="marketing-checkbox"><input type="checkbox" checked={includeTest} onChange={event => {
        setIncludeTest(event.target.checked); resetPage();
      }} />{label('Показать тестовые записи', 'Include test records')}</label>
      <button type="button" onClick={reload}>{label('Обновить', 'Refresh')}</button>
    </div>

    {loading ? <LoadingState /> : error ? <ErrorState message={error} onRetry={reload} /> : !data?.guides.length
      ? <EmptyState title={label('Нет доступных гайдов', 'No guides available')} /> : <>
      {tab === 'overview' && <Section title={label('Воронка', 'Funnel')}>
        <div className="lead-magnet-metrics">
          {overviewMetrics?.map(([name, value]) => <div key={name}><span>{name}</span><strong>{value}</strong></div>)}
          <div><span>{label('Переходы на сайт', 'Site visits')}</span>
            <strong aria-label={label('Нет данных', 'Unavailable')}>—</strong>
          </div>
        </div>
        <p>{label('Открытия PDF по прямой ссылке не учитываются.', 'Direct PDF opens are not counted.')}</p>
        {data.metrics.receipts?.length ? <>
          <h3>{label('Получено по связанным заявкам', 'Confirmed receipts from attributed enquiries')}</h3>
          <ul className="marketing-list">
            {data.metrics.receipts.map(row => <li key={row.currency}>
              <strong>{new Intl.NumberFormat(locale, { style: 'currency', currency: row.currency }).format(row.total)}</strong>
              <span>{label('Заявки с подтверждённым депозитом', 'Enquiries with a confirmed deposit')} {row.deposit_count}</span>
            </li>)}
          </ul>
        </> : null}
      </Section>}

      {tab === 'guides' && data.guides.filter(guide => !guideId || guide.id === guideId).map(guide =>
        <Section key={guide.id} title={guideTitle(guide.slug)}>
          <p>{guide.artist_name} · {guide.asset_version} · {guide.active ? label('Активен', 'Active') : label('Отключён', 'Disabled')}</p>
          <p>{guide.nurture_enabled ? label('Цепочка писем включена', 'Follow-up sequence enabled') : label('Цепочка писем выключена', 'Follow-up sequence disabled')}</p>
        </Section>)}

      {tab === 'subscribers' && <Section title={contact ? contact.first_name : label('Получатели и подписчики', 'Recipients and subscribers')}
        action={contact && <button type="button" onClick={() => setContact(null)}>{label('К списку', 'Back to list')}</button>}>
        {contact ? <ContactHistory filters={{ ...filters, guideId: contact.magnet_id, contactId: contact.contact_id, offset: 0 }}
          label={label} locale={locale} /> : data.recipients.length ? <>
          <ul className="marketing-list">
            {data.recipients.map(row => <li key={row.enrolment_id}>
              <button type="button" className="marketing-contact" onClick={() => setContact(row)}>
                <strong>{row.first_name}</strong>
                <span>{row.email}</span>
                <span>{row.subscribed ? label('Подписан', 'Subscribed') : label('Получатель гайда', 'Guide recipient')}
                  {row.test_contact ? ` · ${label('Тест', 'Test')}` : ''} · {formatTime(row.last_request, locale)}</span>
              </button>
            </li>)}
          </ul>
          <div className="marketing-tabs">
            {offset > 0 && <button type="button" onClick={() => setOffset(offset - PAGE_SIZE)}>{label('Назад', 'Previous')}</button>}
            {data.has_more && <button type="button" onClick={() => setOffset(offset + PAGE_SIZE)}>{label('Дальше', 'Next')}</button>}
          </div>
        </> : <EmptyState title={label('Пока нет получателей', 'No recipients yet')} />}
      </Section>}

      {tab === 'email' && <Section title={label('Цепочка писем', 'Email sequence')}>
        {!nurtureEnabled && <p>{label('Последующие письма выключены.', 'Follow-up emails are disabled.')}</p>}
        <p>{label('«Отправлено» означает, что почтовый провайдер принял письмо, а не подтверждение его получения.', 'Sent means the mail provider accepted the email, not confirmed inbox delivery.')}</p>
        <ul className="marketing-list">
          {emailSteps.map((step, index) => {
            const template = showCoverUpSequence ? coverUpSequence.schedule.find(item => item.step === step) : undefined;
            return <li key={step}>
              <strong>{label('День', 'Day')} {step}{step === 0 && ` · ${label('Гайд', 'Guide')}`}</strong>
              {template && <>
                <span className="marketing-email-subject">{step > 0 && `${label('Письмо', 'Email')} ${index} · `}{template.subject}</span>
                {step === 21 && <span>{label('Через 7 дней после фактической отправки письма за день 14.', '7 days after the Day 14 email was actually sent.')}</span>}
                {step === 30 && <span>{label('Через 9 дней после фактической отправки письма за день 21.', '9 days after the Day 21 email was actually sent.')}</span>}
                {template.preheader && <span>{template.preheader}</span>}
                <details className="marketing-email-preview">
                  <summary>{label('Текст письма', 'Email text')}</summary>
                  <p>{label('Шаблон, без подстановки данных получателя.', 'Template, without recipient personalisation.')}</p>
                  <p className="marketing-email-body">{template.body}</p>
                </details>
              </>}
              <span>{data.sequence.filter(item => item.step === step).map(item =>
                `${statusLabel(item.status, label)} ${item.count}`).join(' · ') || label('Нет записей об отправке', 'No email jobs')}</span>
            </li>;
          })}
        </ul>
      </Section>}

      {tab === 'ads' && <Section title={label('Рекламные источники', 'Advertising sources')}>
        <MarketingSpendPanel key={JSON.stringify([artistId, campaign])} artistId={artistId} start={start} end={end} campaign={campaign} label={label} locale={locale} />
        {data.sources.length > 0 && <ul className="marketing-list">
          {data.sources.filter(row => !source || (row.source === source && row.campaign === campaign)).map(row =>
            <li key={JSON.stringify([row.source, row.campaign])}>
              <strong>{row.source === 'unattributed' ? label('Без атрибуции', 'Unattributed') : row.source}{row.campaign && ` · ${row.campaign}`}</strong>
              <span>{label('Запросы', 'Requests')} {row.requests}</span>
            </li>)}
        </ul>}
      </Section>}
    </>}
    </>}
  </div>;
}

export function LeadMagnetsPage() {
  const { selectedArtistId } = useArtistScope();
  const { language } = useLanguage();
  return <MarketingContent key={selectedArtistId ?? 'all'} artistId={selectedArtistId}
    label={(ru, en) => language === 'ru' ? ru : en} locale={language === 'ru' ? 'ru-RU' : 'en-GB'} />;
}
