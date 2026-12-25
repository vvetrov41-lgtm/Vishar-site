import { useEffect, useState } from 'react';
import { formatDateTime, formatHoursShort } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { SessionPriceSuggestion, useSessionPriceSuggestion } from './SessionPriceSuggestion';
import { useApi } from '../lib/session';
import type { Appointment, AppointmentConflict, AppointmentType } from '../lib/appointment-api';

const DURATION_MINUTES: Record<AppointmentType, number[]> = {
  tattoo_session: [180, 300, 420],
  in_person_consultation: [15, 20, 30],
  video_consultation: [15, 20, 30],
  touch_up: [60, 120, 180],
};

export function ProjectAppointmentEditor({
  appointment,
  sessionPrice = null,
  projectHourlyRate = null,
  canManagePrice = false,
  disabled = false,
  onSaved,
}: {
  appointment: Appointment;
  sessionPrice?: number | null;
  projectHourlyRate?: number | null;
  canManagePrice?: boolean;
  disabled?: boolean;
  onSaved: () => void;
}) {
  const api = useApi();
  const { language } = useLanguage();
  const copy = COPY[language];
  const [open, setOpen] = useState(false);
  const [startAt, setStartAt] = useState(() => toDateTimeLocal(new Date(appointment.start_at)));
  const [endAt, setEndAt] = useState(() => toDateTimeLocal(new Date(appointment.end_at)));
  const [price, setPrice] = useState(() => moneyInput(sessionPrice));
  const [note, setNote] = useState('');
  const [conflicts, setConflicts] = useState<AppointmentConflict[]>([]);
  const [conflictsUnread, setConflictsUnread] = useState(false);
  const [checkingConflicts, setCheckingConflicts] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) return;
    setStartAt(toDateTimeLocal(new Date(appointment.start_at)));
    setEndAt(toDateTimeLocal(new Date(appointment.end_at)));
    setPrice(moneyInput(sessionPrice));
    setNote('');
    setConflicts([]);
    setConflictsUnread(false);
    setError(null);
  }, [appointment.start_at, appointment.end_at, open, sessionPrice]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const startIso = inputToIso(startAt);
    const endIso = inputToIso(endAt);

    if (!startIso || !endIso || endIso <= startIso) {
      setConflicts([]);
      setCheckingConflicts(false);
      return undefined;
    }

    setCheckingConflicts(true);
    setConflictsUnread(false);
    api.listAppointmentConflicts({
      artistId: appointment.artist_id,
      startAt: startIso,
      endAt: endIso,
      excludeAppointmentId: appointment.id,
    })
      .then((rows) => { if (!cancelled) setConflicts(rows); })
      // An unread schedule is not a free one.
      .catch(() => { if (!cancelled) { setConflicts([]); setConflictsUnread(true); } })
      .finally(() => { if (!cancelled) setCheckingConflicts(false); });

    return () => { cancelled = true; };
  }, [api, appointment.artist_id, appointment.id, open, startAt, endAt]);

  const startIso = inputToIso(startAt);
  const endIso = inputToIso(endAt);
  const timeValid = Boolean(startIso && endIso && endIso > startIso);
  const timeChanged = Boolean(
    startIso && endIso
    && (startIso !== appointment.start_at || endIso !== appointment.end_at)
  );
  const hasNote = note.trim().length > 0;
  const priceSuggestion = useSessionPriceSuggestion({
    artistId: appointment.artist_id,
    projectHourlyRate,
    projectCurrency: appointment.currency,
    durationMinutes: startIso && endIso ? Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60_000) : null,
    enabled: open && canManagePrice && appointment.appointment_type === 'tattoo_session',
  });
  const paidWork = appointment.appointment_type === 'tattoo_session'
    || appointment.appointment_type === 'touch_up';
  const showPrice = canManagePrice && paidWork;
  const parsedPrice = parseMoneyInput(price);
  const priceInputValid = !showPrice || price.trim() === '' || parsedPrice !== null;
  const priceChanged = showPrice
    && parsedPrice !== null
    && parsedPrice !== sessionPrice;
  const hasChange = timeChanged || hasNote || priceChanged;

  async function save() {
    if (!startIso || !endIso || !timeValid || !priceInputValid || !hasChange) return;
    setSaving(true);
    setError(null);
    // Only what the server acknowledged counts as saved.
    let timeSaved = false;
    let priceSaved = false;
    try {
      if (timeChanged) {
        const result = await api.rescheduleAppointment({
          appointmentId: appointment.id,
          startAt: startIso,
          endAt: endIso,
        });
        // The same window written differently is not a move (changed: false).
        timeSaved = result.changed === true;
      }
      if (priceChanged && parsedPrice !== null) {
        const result = await api.setAppointmentPrice(appointment.id, parsedPrice);
        // changed: false means the server already holds this price.
        priceSaved = typeof result.changed === 'boolean';
      }
      if (hasNote) {
        await api.createAppointmentInternalNote(appointment.id, note.trim());
      }
      setOpen(false);
      setNote('');
      onSaved();
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : copy.failed;
      const saved = [timeSaved && copy.savedTime, priceSaved && copy.savedPrice].filter(Boolean);
      // A lost response does not prove that nothing was written.
      const unconfirmed = [
        priceChanged && !priceSaved && copy.savedPrice,
        hasNote && copy.savedNote,
      ].filter(Boolean);
      setError(saved.length ? copy.partlySaved(saved.join(', '), unconfirmed.join(', '), reason) : reason);
      // A later failure does not undo what is already stored.
      if (saved.length) onSaved();
    } finally {
      setSaving(false);
    }
  }

  function applyDuration(minutes: number) {
    if (!startAt) return;
    const start = new Date(startAt);
    if (Number.isNaN(start.getTime())) return;
    setEndAt(toDateTimeLocal(new Date(start.getTime() + minutes * 60_000)));
  }

  return (
    <>
      <div className="actions">
        <button
          type="button"
          disabled={disabled || saving}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? copy.close : copy.edit}
        </button>
      </div>

      {open ? (
        <div className="notice" style={{ marginTop: 12 }}>
          <div className="field-row">
            <div>
              <label htmlFor={`project-appointment-start-${appointment.id}`}>{copy.start}</label>
              <input
                id={`project-appointment-start-${appointment.id}`}
                type="datetime-local"
                value={startAt}
                onChange={(event) => setStartAt(event.target.value)}
              />
            </div>
            <div>
              <label htmlFor={`project-appointment-end-${appointment.id}`}>{copy.end}</label>
              <input
                id={`project-appointment-end-${appointment.id}`}
                type="datetime-local"
                value={endAt}
                onChange={(event) => setEndAt(event.target.value)}
              />
            </div>
          </div>

          <div className="actions" aria-label={copy.duration}>
            {DURATION_MINUTES[appointment.appointment_type].map((minutes) => (
              <button
                key={minutes}
                type="button"
                disabled={saving || !startAt}
                onClick={() => applyDuration(minutes)}
              >
                {durationShortcut(minutes, language)}
              </button>
            ))}
          </div>

          {showPrice ? (
            <>
              <label htmlFor={`project-appointment-price-${appointment.id}`}>
                {copy.price} ({appointment.currency})
              </label>
              <input
                id={`project-appointment-price-${appointment.id}`}
                type="number"
                inputMode="decimal"
                min="0.01"
                max="100000"
                step="0.01"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
                placeholder={copy.pricePlaceholder}
              />
              <SessionPriceSuggestion
                suggestion={priceSuggestion}
                currentValue={price}
                onUse={setPrice}
              />
              <p className="meta">{copy.priceHint}</p>
              {!priceInputValid ? <p className="notice warn">{copy.invalidPrice}</p> : null}
            </>
          ) : null}

          <label htmlFor={`project-appointment-note-${appointment.id}`}>{copy.note}</label>
          <textarea
            id={`project-appointment-note-${appointment.id}`}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={8000}
            placeholder={copy.notePlaceholder}
          />
          <p className="meta">{copy.noteHint}</p>

          {appointment.notes ? (
            <div className="meta" style={{ whiteSpace: 'pre-wrap' }}>
              {copy.existingNote}: {appointment.notes}
            </div>
          ) : null}

          {checkingConflicts ? <p className="notice">{copy.checking}</p> : null}
          {conflictsUnread ? <p className="notice warn" role="status">{copy.conflictsUnread}</p> : null}
          {conflicts.length > 0 ? (
            <p className="notice warn" role="status">
              {copy.conflicts(conflicts.length, formatDateTime(conflicts[0].start_at, language))}
            </p>
          ) : null}
          {!timeValid ? <p className="notice warn">{copy.invalidTime}</p> : null}
          {error ? <p className="notice warn" role="alert">{error}</p> : null}

          <div className="actions">
            <button
              type="button"
              disabled={saving || !timeValid || !priceInputValid || !hasChange}
              onClick={() => { void save(); }}
            >
              {saving ? copy.saving : copy.save}
            </button>
            <button type="button" disabled={saving} onClick={() => setOpen(false)}>{copy.cancel}</button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function inputToIso(value: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toDateTimeLocal(value: Date): string {
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function moneyInput(value: number | null): string {
  return value === null ? '' : value.toFixed(2);
}

function parseMoneyInput(value: string): number | null {
  const trimmed = value.trim();
  if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 100000 ? parsed : null;
}

function durationShortcut(minutes: number, language: Language): string {
  if (minutes < 60) return language === 'ru' ? `${minutes} мин` : `${minutes} min`;
  return formatHoursShort(minutes / 60, language);
}

const COPY = {
  en: {
    edit: 'Edit appointment',
    close: 'Close editor',
    start: 'Start',
    end: 'End',
    duration: 'Duration shortcuts',
    price: 'Session price',
    pricePlaceholder: 'Price for this session',
    priceHint: 'The saved amount is the session price booking cards use. A suggestion from the project or artist rates is only a starting point.',
    invalidPrice: 'Enter a price between 0.01 and 100000 with no more than two decimal places.',
    note: 'Add internal note',
    notePlaceholder: 'Optional note for the CRM team',
    noteHint: 'The note stays in CRM. It is not copied to Google Calendar.',
    existingNote: 'Existing appointment note',
    checking: 'Checking the artist schedule…',
    conflicts: (count: number, date: string) => `Conflicting active appointments: ${count}. The first starts ${date}. The server refuses an overlap your scheduling rules do not allow.`,
    conflictsUnread: 'Could not check the schedule for overlaps.',
    savedTime: 'new time',
    savedPrice: 'session price',
    savedNote: 'internal note',
    partlySaved: (saved: string, rest: string, reason: string) => `Saved: ${saved}. Could not confirm: ${rest}. ${reason}`,
    invalidTime: 'Choose a valid start and a later end time.',
    save: 'Save changes',
    saving: 'Saving…',
    cancel: 'Cancel editing',
    failed: 'Could not update the appointment.',
  },
  ru: {
    edit: 'Редактировать запись',
    close: 'Закрыть редактирование',
    start: 'Начало',
    end: 'Окончание',
    duration: 'Быстрый выбор длительности',
    price: 'Стоимость сеанса',
    pricePlaceholder: 'Цена этого сеанса',
    priceHint: 'Сохранённая сумма и есть цена сеанса для карточки записи. Предложение по ставке проекта или артиста — только отправная точка.',
    invalidPrice: 'Укажи сумму от 0,01 до 100000 максимум с двумя знаками после запятой.',
    note: 'Добавить внутреннюю заметку',
    notePlaceholder: 'Необязательная заметка для CRM',
    noteHint: 'Заметка останется только в CRM и не попадёт в Google Calendar.',
    existingNote: 'Текущая заметка записи',
    checking: 'Проверяем расписание мастера…',
    conflicts: (count: number, date: string) => `Пересекающихся активных записей: ${count}. Первая начинается ${date}. Пересечение, не разрешённое правилами расписания, сервер не сохранит.`,
    conflictsUnread: 'Не удалось проверить расписание на пересечения.',
    savedTime: 'новое время',
    savedPrice: 'стоимость сеанса',
    savedNote: 'внутренняя заметка',
    partlySaved: (saved: string, rest: string, reason: string) => `Сохранено: ${saved}. Не подтверждено: ${rest}. ${reason}`,
    invalidTime: 'Выбери корректное начало и более позднее окончание.',
    save: 'Сохранить изменения',
    saving: 'Сохраняем…',
    cancel: 'Отменить редактирование',
    failed: 'Не удалось изменить запись.',
  },
} as const;
