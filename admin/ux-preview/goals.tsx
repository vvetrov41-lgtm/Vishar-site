// The net goal rings over invented figures. Never built into the CRM.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FinanceGoals } from '../src/components/FinanceGoals';
import { LanguageProvider, useLanguage } from '../src/lib/i18n';
import type { StatisticsStudioShare } from '../src/lib/statistics-api';
import { forecasts, share, shareA, shareB, statistics, syntheticConfig, syntheticScope } from '../src/test/finance-goals-fixtures';
import '../src/styles.css';
import './goals.css';

type Pair = [StatisticsStudioShare | null, StatisticsStudioShare | null];
const CASES: { id: string; en: string; ru: string; pair: Pair; ahead?: boolean; off?: boolean }[] = [
  { id: 'credit', en: 'A over, B credited', ru: 'A сверх цели, B в зачёт', pair: [shareA, shareB], ahead: true },
  { id: 'short', en: 'Both short', ru: 'Обоим не хватает', pair: [share(5, 3500, 900), shareB] },
  { id: 'price', en: 'A price is missing', ru: 'Нет цены у сеанса', pair: [shareA, share(5, 2500, 750, { incomplete_sessions: 1 })] },
  { id: 'access', en: 'No finance access', ru: 'Нет доступа к финансам', pair: [shareA, null] },
  { id: 'off', en: 'Not configured (default)', ru: 'Не настроено (по умолчанию)', pair: [null, null], off: true },
];
// Last month differs, so the month switch has something to show.
const EARLIER: Pair = [share(8, 5600, 1440), share(9, 4500, 1350)];
const NOW = Date.parse('2026-10-14T09:00:00Z');

function Preview() {
  const { language, setLanguage } = useLanguage();
  const [chosen, setChosen] = useState(CASES[0]);
  const ru = language === 'ru';
  return (
    <main className="goals-preview">
      <h1>{ru ? 'Кольца целей' : 'Goal rings'}</h1>
      <p>{ru ? 'Все имена, цели и суммы придуманы. Нажми на кольцо.' : 'Every name, goal and amount is invented. Tap a ring.'}</p>
      <div className="goals-preview-cases" role="group" aria-label={ru ? 'Сценарий' : 'Case'}>
        {CASES.map((one) => (
          <button key={one.id} type="button" data-case={one.id} aria-pressed={one === chosen} onClick={() => setChosen(one)}>{one[language]}</button>
        ))}
        <button type="button" data-case="language" onClick={() => setLanguage(ru ? 'en' : 'ru')}>{ru ? 'English' : 'Русский'}</button>
      </div>
      <FinanceGoals
        key={chosen.id}
        config={chosen.off ? null : syntheticConfig}
        scope={syntheticScope}
        now={NOW}
        load={async (window) => {
          const current = Date.parse(window.to) > NOW;
          return {
            statistics: statistics(window, ...(current || chosen.id !== 'credit' ? chosen.pair : EARLIER)),
            forecasts: current && chosen.ahead ? forecasts(window) : [],
          };
        }}
      />
      {chosen.off ? <p>{ru ? 'Без приватной настройки карточки нет вообще.' : 'Without a private configuration there is no card at all.'}</p> : null}
      {chosen.ahead ? <p>{ru ? 'Подтверждённые записи здесь тоже синтетика: сервер такую цифру пока не отдаёт.' : 'The confirmed bookings here are invented too: the server does not return that figure yet.'}</p> : null}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<LanguageProvider><Preview /></LanguageProvider>);
