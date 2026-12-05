import { useState } from 'react';
import { useAsync } from './AsyncData';
import { EmptyState, ErrorState, LoadingState } from './StateViews';
import { parseCreativeObservationReport } from '../lib/creative-observation-report';
import type { CreativeObservation, CreativeObservationScope } from '../lib/creative-observation-report';

type Labels = (ru: string, en: string) => string;
interface Props {
  artistId: string;
  scope: CreativeObservationScope;
  load: (artistId: string, scope: CreativeObservationScope) => Promise<unknown>;
  label: Labels;
  locale: string;
}

function eventTitle(event: CreativeObservation, label: Labels) {
  switch (event.event_type) {
    case 'create_ad': return label('Создание объявления', 'Ad creation');
    case 'update_ad_creative':
    case 'edit_and_update_ad_creative': return label('Изменение креатива', 'Creative change');
    case 'creative_readback': return label('Проверка ID после операции', 'Creative ID readback');
  }
}

function TimelineBody({ artistId, scope, load, label, locale }: Props) {
  const unavailable = label('История креативов недоступна для выбранного объявления.', 'Creative history is unavailable for this ad.');
  const { data, loading, error, reload } = useAsync(async () => {
    try {
      const result = parseCreativeObservationReport(await load(artistId, scope), scope);
      if (!result) throw new Error(unavailable);
      return result;
    } catch { throw new Error(unavailable); }
  }, [load, artistId, scope.account_id, scope.ad_id, scope.timezone, scope.since, scope.until, unavailable]);
  if (loading) return <LoadingState label={label('Загрузка истории…', 'Loading history…')} />;
  if (error || !data) return <ErrorState message={unavailable} onRetry={reload} />;
  const format = new Intl.DateTimeFormat(locale, { timeZone: scope.timezone, dateStyle: 'medium', timeStyle: 'short' });
  return <>
    <p>{scope.since} – {scope.until} · {scope.timezone}</p>
    <p>{label('Показаны только зафиксированные наблюдения. Они не подтверждают полную историю или расходы на отдельный креатив.', 'Only recorded observations are shown. They do not establish complete history or spend for individual creatives.')}</p>
    {data.truncated && <p role="status">{label('Показано не более 100 последних наблюдений. Выбери более короткий период.', 'At most 100 recent observations are shown. Select a shorter period.')}</p>}
    {data.observations.length === 0 ? <EmptyState compact
      title={label('Нет зафиксированных наблюдений', 'No recorded observations')}
      hint={label('Креатив мог меняться. Полнота истории не подтверждена.', 'The creative may have changed. History completeness is not established.')} />
      : <ol className="marketing-list">
        {data.observations.map(event => <li key={JSON.stringify([event.at,event.source,event.event_type,event.attempt_started_at,event.detail,event.old_creative_id,event.new_creative_id])}>
          <strong>{eventTitle(event, label)}</strong>
          <span>{format.format(new Date(event.at))}</span>
          <span>{event.source === 'meta_activity' ? label('Журнал Meta', 'Meta activity') : label('Результат подтверждённой операции', 'Approved operation readback')}</span>
          {event.source === 'approved_operation_readback' && <span>{label('Время проверки не означает начало показов.', 'Readback time does not establish delivery start.')}</span>}
          {event.old_creative_id !== null || event.new_creative_id !== null
            ? <span>{label('Прежний ID', 'Previous ID')}: {event.old_creative_id ?? '—'} · {label('Новый ID', 'New ID')}: {event.new_creative_id ?? '—'}</span>
            : <span>{label('ID креатива не установлен', 'Creative ID not established')}</span>}
        </li>)}
      </ol>}
  </>;
}

function TimelineToggle(props: Props) {
  const [open, setOpen] = useState(false);
  const { scope, label } = props;
  return <section aria-label={label('История креативов', 'Creative history') + ' ' + scope.ad_id}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {open ? label('Скрыть историю', 'Hide history') : label('Показать историю', 'Show history')}
    </button>
    {open && <TimelineBody {...props} />}
  </section>;
}

// Remount on any scope change. In-flight responses for the prior selection
// cannot enter the newly selected timeline. Loading is always opt-in.
export function CreativeObservationTimeline(props: Props) {
  const s = props.scope;
  return <TimelineToggle key={JSON.stringify([props.artistId,s.account_id,s.ad_id,s.timezone,s.since,s.until])} {...props} />;
}
