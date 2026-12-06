import { inboxView, type InboundCategory } from '../lib/muse-inbound-view.mjs';
import type { Language } from '../lib/i18n';

const labels = {
  en: {
    title: 'Inbound review', unavailable: 'Inbound review is unavailable. The queue may be incomplete.',
    partial: 'Some channels are not verified. The queue may be incomplete.',
    empty: 'No messages awaiting review', waiting: 'Awaiting classification or manual review',
    suggestion: 'Suggested categories (not applied)',
    fresh: 'Verified', coveragePartial: 'Incomplete', coverageUnavailable: 'Unavailable',
    categories: {new_enquiry:'New enquiry',potential_client:'Potential client',existing_client:'Existing client',
      business_operations:'Business',personal:'Personal',marketing_spam:'Marketing or spam',uncertain:'Needs review'},
  },
  ru: {
    title: 'Проверка входящих', unavailable: 'Очередь входящих недоступна. Список может быть неполным.',
    partial: 'Не все каналы проверены. Список может быть неполным.',
    empty: 'Нет сообщений для проверки', waiting: 'Ожидают классификации или ручной проверки',
    suggestion: 'Предложенные категории (не применены)',
    fresh: 'Проверено', coveragePartial: 'Неполные данные', coverageUnavailable: 'Недоступно',
    categories: {new_enquiry:'Новая заявка',potential_client:'Потенциальный клиент',existing_client:'Текущий клиент',
      business_operations:'Рабочие сообщения',personal:'Личные',marketing_spam:'Реклама или спам',uncertain:'Нужна проверка'},
  },
} as const;
const channelLabels = {gmail:'Gmail',whatsapp:'WhatsApp',instagram:'Instagram'} as const;

// Read-only summary; no classification is applied and no original inbox row
// is filtered. Mount only after the server's artist-scoped projection exists.
// A fresh authorization is still required on the server for every read.
export function InboundReviewSummary({snapshot,artistId,language}:{snapshot:unknown;artistId:string;language:Language}) {
  const view = inboxView(snapshot,artistId);
  const copy = labels[language];
  if(view.state==='unavailable') return <section aria-label={copy.title}>
    <h3>{copy.title}</h3><p role="status" className="notice warn">{copy.unavailable}</p>
  </section>;
  const pending = view.rows.filter(row=>row.reviewRequired).length;
  const suggested = new Map<InboundCategory,number>();
  for(const row of view.rows) if(!row.reviewRequired) suggested.set(row.category,(suggested.get(row.category)??0)+1);
  return <section aria-label={copy.title}>
    <h3>{copy.title}</h3>
    {view.state==='partial' && <p className="notice warn" role="status">{copy.partial}</p>}
    <ul aria-label={copy.title}>
      {view.coverage.map(channel=><li key={channel.channel}>{channelLabels[channel.channel]}: {
        channel.state==='fresh'?copy.fresh:channel.state==='partial'?copy.coveragePartial:copy.coverageUnavailable}</li>)}
    </ul>
    {view.emptyConfirmed ? <p>{copy.empty}</p> : <p>{copy.waiting}: {pending}</p>}
    {suggested.size>0 && <><h4>{copy.suggestion}</h4><ul>
      {[...suggested].map(([category,count])=><li key={category}>{copy.categories[category]}: {count}</li>)}
    </ul></>}
  </section>;
}
