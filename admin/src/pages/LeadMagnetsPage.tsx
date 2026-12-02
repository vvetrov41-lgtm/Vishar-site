import { useState } from 'react';
import { useAsync } from '../components/AsyncData';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { useApi } from '../lib/session';
import { useArtistScope } from '../lib/artist-scope';
import { DEFAULT_TIMEZONE, zonedTimestamp } from '../lib/calendar-week';
import { useLanguage } from '../lib/i18n';
import type { MarketingFilters, MarketingReport } from '../lib/lead-magnets-api';
import './LeadMagnetsPage.css';

const TABS = [
  ['overview', 'Обзор', 'Overview'],
  ['guides', 'Гайды', 'Guides'],
  ['subscribers', 'Подписчики', 'Subscribers'],
  ['email', 'Рассылки', 'Email sequences'],
  ['ads', 'Реклама', 'Ads'],
] as const;
const STEPS = [0, 3, 7, 14];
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

function MarketingContent({ artistId, label, locale }: { artistId: string | null; label: Labels; locale: string }) {
  const api = useApi();
  const [tab, setTab] = useState<typeof TABS[number][0]>('overview');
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
    [label('Выдачи PDF', 'PDF issues'), data.metrics.pdf_issues],
    [label('Заявки с атрибуцией', 'Attributed enquiries'), data.metrics.enquiries],
    [label('Консультации', 'Consultations'), data.metrics.consultations],
    [label('Записи на тату', 'Tattoo bookings'), data.metrics.bookings],
    [label('Завершённые тату-сеансы', 'Completed tattoo visits'), data.metrics.completed_tattoo],
  ];
  const nurtureEnabled = data?.guides.some(guide => (!guideId || guide.id === guideId) && guide.nurture_enabled);

  return <div className="lead-magnets-page">
    <nav className="marketing-tabs" aria-label={label('Маркетинг', 'Marketing')}>
      {TABS.map(([key, ru, en]) => <button key={key} type="button" aria-pressed={tab === key}
        onClick={() => { setTab(key); setContact(null); }}>{label(ru, en)}</button>)}
    </nav>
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
        <ul className="marketing-list">
          {STEPS.map(step => <li key={step}>
            <strong>{label('День', 'Day')} {step}{step === 0 && ` · ${label('Гайд', 'Guide')}`}</strong>
            <span>{data.sequence.filter(item => item.step === step).map(item =>
              `${statusLabel(item.status, label)} ${item.count}`).join(' · ') || label('Нет записей об отправке', 'No email jobs')}</span>
          </li>)}
        </ul>
      </Section>}

      {tab === 'ads' && <Section title={label('Рекламные источники', 'Advertising sources')}>
        <p>{label('Данные о расходах пока недоступны.', 'Ad spend is currently unavailable.')}</p>
        {data.sources.length > 0 && <ul className="marketing-list">
          {data.sources.filter(row => !source || (row.source === source && row.campaign === campaign)).map(row =>
            <li key={JSON.stringify([row.source, row.campaign])}>
              <strong>{row.source === 'unattributed' ? label('Без атрибуции', 'Unattributed') : row.source}{row.campaign && ` · ${row.campaign}`}</strong>
              <span>{label('Запросы', 'Requests')} {row.requests}</span>
            </li>)}
        </ul>}
      </Section>}
    </>}
  </div>;
}

export function LeadMagnetsPage() {
  const { selectedArtistId } = useArtistScope();
  const { language } = useLanguage();
  return <MarketingContent key={selectedArtistId ?? 'all'} artistId={selectedArtistId}
    label={(ru, en) => language === 'ru' ? ru : en} locale={language === 'ru' ? 'ru-RU' : 'en-GB'} />;
}
