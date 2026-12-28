// The net goal rings over invented figures. Never built into the CRM.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FinanceGoals, SharedFinanceGoals } from '../src/components/FinanceGoals';
import { LanguageProvider, useLanguage } from '../src/lib/i18n';
import type { StatisticsStudioShare } from '../src/lib/statistics-api';
import { buildFinanceGoals, goalMonthWindow, parseSharedGoals } from '../src/lib/finance-goals';
import { recordReserveEvent, withDeclaration, type ReserveDeclaration, type ReserveEvent, type ReservePlan } from '../src/lib/rent-reserve-plan';
import { forecasts, septemberShares, share, shareA, sharedAnswer, shareB, statistics, syntheticConfig, syntheticPlan, syntheticScope, syntheticVersions } from '../src/test/finance-goals-fixtures';
import '../src/styles.css';
import './goals.css';

type Pair = readonly [StatisticsStudioShare | null, StatisticsStudioShare | null];
const CASES: { id: string; en: string; ru: string; pair: Pair; ahead?: boolean; off?: boolean; plan?: ReservePlan; shared?: boolean }[] = [
  { id: 'reserve', en: 'Rent reserve plan for B', ru: 'План из резерва для B', pair: [shareA, shareB], plan: syntheticPlan },
  { id: 'undeclared', en: 'Reserve not declared', ru: 'Резерв не указан', pair: [shareA, shareB], plan: { ...syntheticPlan, declarations: [] } },
  { id: 'credit', en: 'A over, B credited', ru: 'A сверх цели, B в зачёт', pair: [shareA, shareB], ahead: true },
  { id: 'shared', en: 'What B sees', ru: 'Что видит B', pair: [shareA, shareB], shared: true },
  { id: 'short', en: 'Both short', ru: 'Обоим не хватает', pair: [share(5, 3500, 900), shareB] },
  { id: 'price', en: 'A price is missing', ru: 'Нет цены у сеанса', pair: [shareA, share(5, 2500, 750, { incomplete_sessions: 1 })] },
  { id: 'access', en: 'No finance access', ru: 'Нет доступа к финансам', pair: [shareA, null] },
  { id: 'off', en: 'Not configured (default)', ru: 'Не настроено (по умолчанию)', pair: [null, null], off: true },
];
// Last month differs, so the month switch has something to show.
const EARLIER: Pair = septemberShares;
const NOW = Date.parse('2026-10-14T09:00:00Z');

function Preview() {
  const { language, setLanguage } = useLanguage();
  const [chosen, setChosen] = useState(CASES[0]);
  // Kept in this page only, and lost on reload. Nothing is sent anywhere.
  const [plan, setPlan] = useState<ReservePlan | undefined>(CASES[0].plan);
  const ru = language === 'ru';
  const pairFor = (to: string): Pair => (Date.parse(to) > NOW || !(chosen.ahead || chosen.plan) ? chosen.pair : EARLIER);
  const record = async (event: ReserveEvent | ReserveDeclaration) => {
    if (event.kind === 'declare') return setPlan((before) => before && withDeclaration(before, event));
    const window = goalMonthWindow(event.month);
    const view = buildFinanceGoals(syntheticConfig, statistics(window, ...pairFor(window.to)), window);
    const result = plan && view ? recordReserveEvent(plan, view, event) : { refused: 'invalid' as const };
    if ('refused' in result) throw new Error(result.refused);
    setPlan(result.plan);
  };
  return (
    <main className="goals-preview">
      <h1>{ru ? 'Кольца целей' : 'Goal rings'}</h1>
      <p>{ru ? 'Все имена, цели и суммы придуманы. Нажми на кольцо.' : 'Every name, goal and amount is invented. Tap a ring.'}</p>
      <div className="goals-preview-cases" role="group" aria-label={ru ? 'Сценарий' : 'Case'}>
        {CASES.map((one) => (
          <button key={one.id} type="button" data-case={one.id} aria-pressed={one === chosen} onClick={() => { setChosen(one); setPlan(one.plan); }}>{one[language]}</button>
        ))}
        <button type="button" data-case="language" onClick={() => setLanguage(ru ? 'en' : 'ru')}>{ru ? 'English' : 'Русский'}</button>
      </div>
      {chosen.shared ? <SharedFinanceGoals current={parseSharedGoals(sharedAnswer, { year: 2026, month: 10 })!} load={async () => null} /> : <FinanceGoals
        key={chosen.id}
        versions={chosen.off ? null : syntheticVersions}
        scope={syntheticScope}
        now={NOW}
        reservePlan={plan}
        onReserveEvent={record}
        load={async (window) => {
          const current = Date.parse(window.to) > NOW;
          return {
            statistics: statistics(window, ...pairFor(window.to)),
            forecasts: current && chosen.ahead ? forecasts(window) : [],
          };
        }}
      />}
      {chosen.plan ? <p>{ru ? 'Открой Artist B и запиши действие: оно останется только на этой странице до перезагрузки.' : 'Open Artist B and record an action: it stays on this page only, until a reload.'}</p> : null}
      {chosen.shared ? <p>{ru ? 'Только итоги: без цен, аренды, сеансов, резерва и формы. Прошлый месяц в этом примере сервер не отдаёт.' : 'Totals only: no prices, rent, sessions, reserve or form. In this example the server refuses the previous month.'}</p> : null}
      {chosen.off ? <p>{ru ? 'Без приватной настройки карточки нет вообще.' : 'Without a private configuration there is no card at all.'}</p> : null}
      {chosen.ahead ? <p>{ru ? 'Подтверждённые записи здесь тоже синтетика: сервер такую цифру пока не отдаёт.' : 'The confirmed bookings here are invented too: the server does not return that figure yet.'}</p> : null}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<LanguageProvider><Preview /></LanguageProvider>);
