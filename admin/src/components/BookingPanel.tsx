// One booking flow, reachable from wherever the operator realises they need it.
//
// Before this, booking meant opening the Calendar, reading a list of
// appointments, working out where a seven-hour gap was, and typing two
// datetimes. On a phone that is not a workflow, it is arithmetic.
//
// The panel asks for what the operator actually knows - who, what kind, how
// long - and answers with times that are genuinely free. The rules behind
// "free" are the database's own (see lib/availability.ts); this component only
// asks and renders.
//
// Two things are deliberate:
//
//   - the working window is no longer asked on every search. It comes from
//     the artist's stored scheduling preferences (0120) with per-day
//     overrides applied, so a seven-hour piece is offered as 09:00-16:00 or
//     11:00-18:00 - the starts this studio actually uses - without anybody
//     retyping them. The preferences are edited in Settings, not here.
//   - manual entry stays, and now carries a real pre-submit conflict check.
//     Smart search answers "when could I fit this?", and that is most
//     bookings but not all: rescheduling to a time the client already named,
//     or booking outside the usual hours, is still typing two datetimes.

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { EmptyState } from './StateViews';
import {
  appointmentFamily,
  conflictPolicyFor,
  dayWindowFor,
  findAvailableSlots,
  findConsecutiveDaySlots,
  type Slot,
} from '../lib/availability';
import {
  bookingErrorCode,
  bookingErrorMessage,
  isSlotConflict,
  type BookingErrorCode,
} from '../lib/booking-errors';
import {
  appointmentEndValue,
  snapAppointmentStart,
} from '../lib/appointment-time-step';
import {
  composeManualDateTime,
  MANUAL_HOUR_OPTIONS,
  MANUAL_MINUTE_OPTIONS,
  splitManualDateTime,
} from '../lib/manual-time-control';
import { formatDateTime } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { canManageArtistFinance } from '../lib/permissions';
import { useApi, useSession } from '../lib/session';
import { SessionPriceSuggestion, useSessionPriceSuggestion } from './SessionPriceSuggestion';
import { priceSuggestionLabel } from '../lib/session-pricing';
import type { AppointmentType } from '../lib/appointment-api';
import type { BookingConflict, ScheduleOverride, SchedulingPreferences } from '../lib/scheduling-api';

/**
 * Reuses the per-type durations the Calendar already offers, plus the two the
 * studio asked for by name. The selected duration is the source of truth for
 * both smart search and manual entry; raw minutes stay internal.
 */
const DURATION_MINUTES: Record<AppointmentType, number[]> = {
  tattoo_session: [180, 240, 300, 360, 420],
  in_person_consultation: [15, 20, 30],
  video_consultation: [15, 20, 30],
  touch_up: [60, 120, 180],
};

const SEARCH_DAYS = 21;

export interface BookingLinkOption {
  id: string;
  label: string;
  /** Set when choosing this project also fixes the enquiry it came from. */
  enquiryId?: string | null;
}

export interface BookingPanelProps {
  artistId: string | null;
  clientId: string;
  clientName: string;
  /** Fixed by the calling screen. When absent, the panel offers a picker. */
  enquiryId?: string | null;
  projectId?: string | null;
  /**
   * Projects this booking may be attached to. A tattoo session belongs to a
   * project - that is where the estimate, the deposit and the other sessions
   * live - so when the client has one, tattoo work must name it. A client with
   * no project yet can still be booked, because refusing that would make a new
   * client unbookable.
   */
  projectOptions?: BookingLinkOption[];
  enquiryOptions?: BookingLinkOption[];
  onBooked: (appointmentId: string | null) => void;
  /** Optional live guard from the page which supplied the booking scope. */
  canMutate?: () => boolean;
}

type Stage = 'search' | 'chosen';

export function BookingPanel({
  artistId,
  clientId,
  clientName,
  enquiryId = null,
  projectId = null,
  projectOptions,
  enquiryOptions,
  onBooked,
  canMutate,
}: BookingPanelProps) {
  const api = useApi();
  const { profile, memberships } = useSession();
  const { language } = useLanguage();
  const copy = COPY[language];

  const [appointmentType, setAppointmentType] = useState<AppointmentType>('tattoo_session');
  const [durationMinutes, setDurationMinutes] = useState(420);
  const [preferences, setPreferences] = useState<SchedulingPreferences | null>(null);
  const [overrides, setOverrides] = useState<ScheduleOverride[]>([]);
  const [conflicts, setConflicts] = useState<BookingConflict[] | 'unread' | null>(null);
  const [fromDate, setFromDate] = useState(() => todayValue());
  const [consecutiveDays, setConsecutiveDays] = useState(1);

  const [stage, setStage] = useState<Stage>('search');
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [series, setSeries] = useState<Slot[][] | null>(null);
  const [chosen, setChosen] = useState<Slot | null>(null);
  const [searching, setSearching] = useState(false);
  const [booking, setBooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [chosenProjectId, setChosenProjectId] = useState('');
  const [chosenEnquiryId, setChosenEnquiryId] = useState('');
  const [manual, setManual] = useState(false);
  const [manualStart, setManualStart] = useState('');
  const [manualEndOverride, setManualEndOverride] = useState('');
  const [sessionPrice, setSessionPrice] = useState('');
  // True once the operator types or clears the price themselves; until then a
  // price derived from the project's own rate follows the chosen duration.
  const [sessionPriceTouched, setSessionPriceTouched] = useState(false);
  const [checkingConflicts, setCheckingConflicts] = useState(false);

  const found = Array.isArray(conflicts) ? conflicts : [];
  const blocking = found.filter((conflict) => conflict.blocks);
  const alongside = found.filter((conflict) => !conflict.blocks);

  const durations = DURATION_MINUTES[appointmentType];
  const wantsProject = appointmentFamily(appointmentType) === 'tattoo';
  const soleProjectId = projectOptions?.length === 1 ? projectOptions[0].id : null;
  const soleEnquiryId = enquiryOptions?.length === 1 ? enquiryOptions[0].id : null;
  const defaultProjectId = wantsProject ? soleProjectId : null;
  const defaultEnquiryId = wantsProject && !soleProjectId ? soleEnquiryId : null;

  const selectedProjectId = chosenProjectId || defaultProjectId || '';
  const effectiveProjectId = projectId ?? (selectedProjectId || null);
  const chosenProject = (projectOptions ?? []).find((option) => option.id === selectedProjectId);
  const selectedEnquiryId = chosenEnquiryId || defaultEnquiryId || '';
  const effectiveEnquiryId = enquiryId
    ?? chosenProject?.enquiryId
    ?? (selectedEnquiryId || null);
  const derivesProject = wantsProject
    && appointmentType !== 'touch_up'
    && !!effectiveEnquiryId;
  const projectMissing = wantsProject && !effectiveProjectId && !derivesProject;
  const projectMissingCode: BookingErrorCode = appointmentType === 'touch_up'
    ? 'TOUCH_UP_PROJECT_REQUIRED'
    : 'PROJECT_REQUIRED';
  const paidAppointment = appointmentType === 'tattoo_session' || appointmentType === 'touch_up';
  const mayManagePrice = canManageArtistFinance(profile?.role, memberships, artistId);
  const parsedSessionPrice = sessionPrice.trim() === '' ? null : parseSessionPrice(sessionPrice);
  const sessionPriceInvalid = paidAppointment
    && mayManagePrice
    && sessionPrice.trim() !== ''
    && parsedSessionPrice === null;

  const priceDurationMinutes = manual && manualStart && manualEndOverride
    ? durationBetween(manualStart, manualEndOverride)
    : durationMinutes;
  const priceSuggestion = useSessionPriceSuggestion({
    artistId,
    projectId: effectiveProjectId,
    durationMinutes: priceDurationMinutes,
    enabled: appointmentType === 'tattoo_session' && mayManagePrice,
  });
  // Price TBD: the operator decided the price is not known yet. The field is
  // emptied and locked, and the booking is saved without a price.
  const [priceTbd, setPriceTbd] = useState(false);
  const autoPrice = priceSuggestion && !priceTbd ? priceSuggestion.price.toFixed(2) : '';
  const priceIsAuto = !sessionPriceTouched && autoPrice !== '' && sessionPrice === autoPrice;

  useEffect(() => {
    // A price calculated from the project's own rate, or else the artist's
    // own rates, is pre-filled as a visible, editable amount. Booking with
    // the field filled in is the operator's confirmation of that amount, and
    // it becomes the session's confirmed price. Until the operator types, the
    // amount follows the chosen length. Another artist's rates are never
    // used: without rates the field stays empty.
    if (sessionPriceTouched) return;
    setSessionPrice(autoPrice);
  }, [autoPrice, sessionPriceTouched]);

  function choosePriceTbd(next: boolean) {
    setPriceTbd(next);
    setSessionPriceTouched(false);
    if (next) setSessionPrice('');
  }

  const grouped = useMemo(() => groupByDay(slots ?? []), [slots]);
  const automaticManualEnd = useMemo(
    () => appointmentEndValue(manualStart, durationMinutes),
    [manualStart, durationMinutes],
  );
  const manualEnd = manualEndOverride || automaticManualEnd;
  const manualParts = splitManualDateTime(manualStart, todayValue());
  const manualEndParts = splitManualDateTime(manualEnd, manualParts.date || todayValue());
  const customManualEnd = manualEndOverride !== '';

  function syncDurationToRange(startValue: string, endValue: string) {
    const minutes = durationBetween(startValue, endValue);
    if (minutes !== null) setDurationMinutes(minutes);
  }

  function chooseDuration(minutes: number) {
    setDurationMinutes(minutes);
    setManualEndOverride('');
    setSlots(null);
    setSeries(null);
    setChosen(null);
    setStage('search');
    setConflicts(null);
  }

  function updateManualStart(next: Partial<typeof manualParts>) {
    const value = composeManualDateTime({ ...manualParts, ...next });
    setManualStart(value);
    if (customManualEnd) syncDurationToRange(value, manualEndOverride);
    setConflicts(null);
  }

  function updateManualEnd(next: Partial<typeof manualEndParts>) {
    const value = composeManualDateTime({ ...manualEndParts, ...next });
    setManualEndOverride(value);
    syncDurationToRange(manualStart, value);
    setConflicts(null);
  }

  async function runSearch(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setChosen(null);
    setSeries(null);
    setStage('search');
    if (!artistId) {
      setError(copy.chooseArtist);
      return;
    }
    setSearching(true);
    try {
      const from = new Date(`${fromDate}T00:00:00`);
      const to = new Date(from);
      to.setDate(to.getDate() + SEARCH_DAYS);

      const [appointments, timeOff, prefs, dayOverrides] = await Promise.all([
        // Audit M-5: bound the conflict view to the window being searched.
        api.listAppointments({ artistId, from: from.toISOString(), to: to.toISOString() }),
        api.listAvailabilityBlocks({
          artistId,
          from: from.toISOString(),
          to: to.toISOString(),
        }),
        api.getSchedulingPreferences(artistId),
        // A failed read fails the search: without these a day with changed
        // hours would be offered with the usual ones, and the server does not
        // refuse a booking outside them.
        api.listScheduleOverrides({
          artistId,
          from: dayValue(from),
          to: dayValue(to),
        }),
      ]);
      setPreferences(prefs);
      setOverrides(dayOverrides);

      const overrideByDay = new Map(dayOverrides.map((entry) => [entry.on_date, entry]));
      const search = {
        now: new Date(),
        from,
        to,
        durationMinutes,
        dayWindow: dayWindowFor(appointmentType, prefs, undefined),
        windowForDay: (day: string) => dayWindowFor(appointmentType, prefs, overrideByDay.get(day)),
        policy: conflictPolicyFor(appointmentType, prefs),
        preferredStarts: appointmentFamily(appointmentType) === 'tattoo'
          ? prefs.tattoo_preferred_starts
          : [],
        appointments,
        timeOff,
        limit: 24,
        granularityMinutes: durationMinutes >= 180 ? 60 : 30,
      };

      if (consecutiveDays > 1) {
        const runs = findConsecutiveDaySlots(search, consecutiveDays);
        setSeries(runs);
        setSlots(runs.flat());
      } else {
        setSlots(findAvailableSlots(search));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.searchFailed);
      setSlots(null);
    } finally {
      setSearching(false);
    }
  }

  async function checkManualConflicts(startAt: string, endAt: string) {
    if (!artistId) return;
    setCheckingConflicts(true);
    try {
      setConflicts(await api.listBookingConflicts({
        artistId,
        appointmentType,
        startAt,
        endAt,
      }));
    } catch {
      // Silence here would look exactly like a free time.
      setConflicts('unread');
    } finally {
      setCheckingConflicts(false);
    }
  }

  function manualTimes(): { start: string; end: string } | null {
    const start = new Date(manualStart);
    const end = new Date(manualEnd);
    if (
      !manualStart
      || !manualEnd
      || Number.isNaN(start.getTime())
      || Number.isNaN(end.getTime())
      || end <= start
    ) return null;
    return { start: start.toISOString(), end: end.toISOString() };
  }

  async function book(startAt: string, endAt: string) {
    if (!artistId) {
      setError(copy.chooseArtist);
      return;
    }
    if (projectMissing) {
      setError(bookingErrorMessage(projectMissingCode, language));
      return;
    }
    setBooking(true);
    setError(null);
    try {
      if (sessionPriceInvalid) {
        setError(copy.invalidPrice);
        return;
      }
      if (canMutate && !canMutate()) return;
      const result = await api.scheduleAppointment({
        artistId,
        clientId,
        appointmentType,
        startAt,
        endAt,
        enquiryId: effectiveEnquiryId,
        projectId: effectiveProjectId,
        price: paidAppointment && mayManagePrice ? parsedSessionPrice : null,
      });
      onBooked(result.appointment_id);
      setSessionPriceTouched(false);
      setStage('search');
      setChosen(null);
      setSlots(null);
      setSeries(null);
      setConflicts(null);
      setNotice(
        result.replayed
          ? copy.alreadyBooked
          : result.project_created
            ? `${copy.projectCreated} ${copy.booked}`
            : copy.booked
      );
    } catch (cause) {
      const code = bookingErrorCode(cause);
      setError(
        code
          ? bookingErrorMessage(code, language)
          : cause instanceof Error ? cause.message : copy.bookFailed
      );
      if (isSlotConflict(code)) {
        setSlots(null);
        setSeries(null);
      }
      setStage('search');
      setChosen(null);
    } finally {
      setBooking(false);
    }
  }

  return (
    <div className="booking-panel">
      <form onSubmit={(event) => { void runSearch(event); }}>
        <div className="form-grid">
          <label>
            <span>{copy.type}</span>
            <select
              value={appointmentType}
              onChange={(event) => {
                const next = event.target.value as AppointmentType;
                setAppointmentType(next);
                chooseDuration(DURATION_MINUTES[next][DURATION_MINUTES[next].length - 1]);
              }}
            >
              <option value="tattoo_session">{copy.types.tattoo_session}</option>
              <option value="in_person_consultation">{copy.types.in_person_consultation}</option>
              <option value="video_consultation">{copy.types.video_consultation}</option>
              <option value="touch_up">{copy.types.touch_up}</option>
            </select>
          </label>

          <label>
            <span>{copy.from}</span>
            <input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
          </label>
        </div>

        {!projectId && (projectOptions?.length ?? 0) > 0 ? (
          <label>
            <span>{copy.project}{wantsProject ? '' : ` · ${copy.optional}`}</span>
            <select
              value={selectedProjectId}
              onChange={(event) => { setChosenProjectId(event.target.value); setSlots(null); }}
            >
              {defaultProjectId ? null : <option value="">{copy.noProject}</option>}
              {(projectOptions ?? []).map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </label>
        ) : null}

        {!enquiryId && !chosenProject?.enquiryId && (enquiryOptions?.length ?? 0) > 0 ? (
          <label>
            <span>{copy.enquiry} · {copy.optional}</span>
            <select
              value={selectedEnquiryId}
              onChange={(event) => setChosenEnquiryId(event.target.value)}
            >
              {defaultEnquiryId ? null : <option value="">{copy.noEnquiry}</option>}
              {(enquiryOptions ?? []).map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </label>
        ) : null}

        {paidAppointment && mayManagePrice ? (
          <div className="booking-price">
            <label>
              <span>{copy.sessionPrice}</span>
              <input
                type="number"
                inputMode="decimal"
                min="0.01"
                max="100000"
                step="0.01"
                value={sessionPrice}
                disabled={priceTbd}
                onChange={(event) => { setSessionPriceTouched(true); setSessionPrice(event.target.value); }}
                placeholder={priceTbd ? copy.sessionPriceTbdPlaceholder : copy.sessionPricePlaceholder}
                aria-invalid={sessionPriceInvalid}
              />
            </label>
            <label className="conflict-acknowledgement">
              <input type="checkbox" checked={priceTbd} onChange={(event) => choosePriceTbd(event.target.checked)} />
              <span>{copy.sessionPriceTbd}</span>
            </label>
            <span className="meta">
              {priceTbd
                ? copy.sessionPriceTbdHint
                : priceIsAuto && priceSuggestion
                  ? `${priceSuggestion.source === 'project' ? copy.sessionPriceFromProject : copy.sessionPriceFromArtist} ${priceSuggestionLabel(priceSuggestion, language, language === 'ru' ? 'ru-RU' : 'en-GB', { showSource: false })}`
                  : copy.sessionPriceHint}
            </span>
            {priceIsAuto || priceTbd ? null : (
              <SessionPriceSuggestion
                suggestion={priceSuggestion}
                currentValue={sessionPrice}
                onUse={(value) => { setSessionPriceTouched(true); setSessionPrice(value); }}
              />
            )}
          </div>
        ) : null}
        {sessionPriceInvalid ? (
          <p className="notice warn" role="alert">{copy.invalidPrice}</p>
        ) : null}

        {projectMissing ? (
          <p className="notice warn" role="status">
            {bookingErrorMessage(projectMissingCode, language)}
          </p>
        ) : null}

        <div className="actions" aria-label={copy.durationShortcuts}>
          {durations.map((minutes) => (
            <button
              key={minutes}
              type="button"
              aria-pressed={durationMinutes === minutes}
              className={durationMinutes === minutes ? 'selected' : undefined}
              onClick={() => chooseDuration(minutes)}
            >
              {durationLabel(minutes, language)}
            </button>
          ))}
        </div>

        <label>
          <span>{copy.days}</span>
          <select
            value={consecutiveDays}
            onChange={(event) => setConsecutiveDays(Number(event.target.value))}
          >
            <option value={1}>{copy.oneSession}</option>
            <option value={2}>{copy.twoDays}</option>
            <option value={3}>{copy.threeDays}</option>
          </select>
        </label>

        {preferences ? (
          <p className="meta booking-window-note">
            {copy.windowNote
              .replace('{from}', windowLabel(preferences, appointmentType, 'start'))
              .replace('{to}', windowLabel(preferences, appointmentType, 'finish'))}
            {overrides.length > 0 ? ` ${copy.overridesApplied.replace('{count}', String(overrides.length))}` : ''}
          </p>
        ) : null}

        <div className="actions">
          <button type="submit" className="primary" disabled={searching || !artistId}>
            {searching ? copy.searching : copy.search}
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !manual;
              setManual(next);
              if (next && !manualStart) setManualStart(snapAppointmentStart(new Date()));
            }}
          >
            {manual ? copy.hideManual : copy.showManual}
          </button>
        </div>
      </form>

      {error ? <p className="notice warn" role="alert">{error}</p> : null}
      {notice ? <p className="notice ok" role="status">{notice}</p> : null}

      {stage === 'chosen' && chosen ? (
        <div className="booking-summary" role="group" aria-label={copy.summary}>
          <p className="booking-summary-line">
            {copy.summaryLine
              .replace('{type}', copy.types[appointmentType])
              .replace('{client}', clientName)
              .replace('{date}', formatDateTime(chosen.start, language))
              .replace('{duration}', durationLabel(durationMinutes, language))}
          </p>
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={booking || sessionPriceInvalid}
              onClick={() => { void book(chosen.start, chosen.end); }}
            >
              {booking ? copy.booking : copy.confirm}
            </button>
            <button type="button" disabled={booking} onClick={() => { setStage('search'); setChosen(null); }}>
              {copy.chooseAnother}
            </button>
          </div>
        </div>
      ) : null}

      {series && stage === 'search' ? (
        series.length === 0 ? (
          <EmptyState title={copy.noSeries} hint={copy.noSeriesHint} />
        ) : (
          <div className="list booking-slots">
            {series.map((run) => (
              <button
                key={run.map((slot) => slot.start).join('|')}
                type="button"
                className="row booking-slot"
                onClick={() => { setChosen(run[0]); setStage('chosen'); }}
              >
                <span className="title">
                  {run.map((slot) => formatDateTime(slot.start, language)).join(' · ')}
                </span>
                <span className="meta">{copy.seriesHint.replace('{count}', String(run.length))}</span>
              </button>
            ))}
          </div>
        )
      ) : null}

      {slots && !series && stage === 'search' ? (
        slots.length === 0 ? (
          <EmptyState title={copy.noSlots} hint={copy.noSlotsHint} />
        ) : (
          <div className="booking-days">
            {grouped.map(([day, daySlots]) => (
              <section key={day} className="booking-day">
                <h4>{dayHeading(day, language)}</h4>
                <div className="list booking-slots">
                  {daySlots.map((slot) => (
                    <button
                      key={slot.start}
                      type="button"
                      className="row booking-slot"
                      onClick={() => { setChosen(slot); setStage('chosen'); }}
                    >
                      <span className="title">{timeLabel(slot.start, language)}</span>
                      <span className="meta">
                        {copy.roomFree.replace('{room}', durationLabel(slot.availableMinutes, language))}
                        {slot.availableMinutes === durationMinutes ? ` · ${copy.exactFit}` : ''}
                        {slot.preferred ? ` · ${copy.preferredStart}` : ''}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )
      ) : null}

      {manual ? (
        <div className="booking-manual">
          <p className="meta">{copy.manualHint}</p>
          <p className="meta">
            {copy.duration}: <strong>{durationLabel(durationMinutes, language)}</strong>
          </p>
          <div className="booking-manual-time-grid" role="group" aria-label={copy.start}>
            <label>
              <span>{copy.date}</span>
              <input
                type="date"
                value={manualParts.date}
                onChange={(event) => updateManualStart({ date: event.target.value })}
              />
            </label>
            <label>
              <span>{copy.hour}</span>
              <select
                value={manualParts.hour}
                onChange={(event) => updateManualStart({ hour: event.target.value })}
              >
                {MANUAL_HOUR_OPTIONS.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
              </select>
            </label>
            <label>
              <span>{copy.minute}</span>
              <select
                value={manualParts.minute}
                onChange={(event) => updateManualStart({ minute: event.target.value })}
              >
                {MANUAL_MINUTE_OPTIONS.map((minute) => <option key={minute} value={minute}>{minute}</option>)}
              </select>
            </label>
          </div>

          {customManualEnd ? (
            <>
              <div className="booking-manual-time-grid" role="group" aria-label={copy.end}>
                <label>
                  <span>{copy.endDate}</span>
                  <input
                    type="date"
                    value={manualEndParts.date}
                    onChange={(event) => updateManualEnd({ date: event.target.value })}
                  />
                </label>
                <label>
                  <span>{copy.endHour}</span>
                  <select
                    value={manualEndParts.hour}
                    onChange={(event) => updateManualEnd({ hour: event.target.value })}
                  >
                    {MANUAL_HOUR_OPTIONS.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
                  </select>
                </label>
                <label>
                  <span>{copy.endMinute}</span>
                  <select
                    value={manualEndParts.minute}
                    onChange={(event) => updateManualEnd({ minute: event.target.value })}
                  >
                    {MANUAL_MINUTE_OPTIONS.map((minute) => <option key={minute} value={minute}>{minute}</option>)}
                  </select>
                </label>
              </div>
              <div className="actions">
                <button
                  type="button"
                  onClick={() => {
                    setManualEndOverride('');
                    setConflicts(null);
                  }}
                >
                  {copy.useDurationEnd}
                </button>
              </div>
            </>
          ) : (
            <>
              <label className="booking-derived-end">
                <span>{copy.end}</span>
                <input type="text" value={manualEnd ? manualDateTimeLabel(manualEnd, language) : ''} readOnly />
              </label>
              <div className="actions">
                <button
                  type="button"
                  disabled={!automaticManualEnd}
                  onClick={() => {
                    setManualEndOverride(automaticManualEnd);
                    setConflicts(null);
                  }}
                >
                  {copy.customEnd}
                </button>
              </div>
            </>
          )}

          {customManualEnd && !manualTimes() ? (
            <p className="notice warn" role="alert">{copy.endAfterStart}</p>
          ) : null}

          {checkingConflicts ? <p className="meta">{copy.checking}</p> : null}

          {conflicts === 'unread' && !checkingConflicts ? (
            <p className="notice warn" role="alert">{copy.conflictsUnread}</p>
          ) : null}

          {blocking.length > 0 ? (
            <p className="notice warn" role="alert">
              {copy.wouldClash.replace('{count}', String(blocking.length))}
            </p>
          ) : null}
          {alongside.length > 0 ? (
            <p className="notice" role="status">
              {copy.alsoThen.replace('{count}', String(alongside.length))}
            </p>
          ) : null}

          <div className="actions">
            <button
              type="button"
              disabled={booking || !manualTimes() || sessionPriceInvalid}
              onClick={() => {
                const times = manualTimes();
                if (!times) {
                  setError(copy.manualInvalid);
                  return;
                }
                void checkManualConflicts(times.start, times.end);
              }}
            >
              {copy.checkTime}
            </button>
            <button
              type="button"
              className={blocking.length > 0 ? undefined : 'primary'}
              disabled={booking || !manualTimes()}
              onClick={() => {
                const times = manualTimes();
                if (!times) {
                  setError(copy.manualInvalid);
                  return;
                }
                void book(times.start, times.end);
              }}
            >
              {copy.bookManual}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Local day key for a date, matching the override table's `on_date`. */
function dayValue(date: Date): string {
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function windowLabel(
  preferences: SchedulingPreferences,
  type: AppointmentType,
  edge: 'start' | 'finish',
): string {
  if (appointmentFamily(type) === 'consultation') {
    return edge === 'start'
      ? preferences.consultation_earliest_start
      : preferences.consultation_latest_finish;
  }
  return edge === 'start'
    ? preferences.tattoo_earliest_start
    : preferences.tattoo_latest_finish;
}

function todayValue(): string {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function groupByDay(slots: Slot[]): [string, Slot[]][] {
  const days = new Map<string, Slot[]>();
  for (const slot of slots) {
    const bucket = days.get(slot.day) ?? [];
    bucket.push(slot);
    days.set(slot.day, bucket);
  }
  return [...days.entries()];
}

function dayHeading(day: string, language: Language): string {
  return new Date(`${day}T00:00:00`).toLocaleDateString(
    language === 'ru' ? 'ru-RU' : 'en-GB',
    { weekday: 'long', day: 'numeric', month: 'long' },
  );
}

function timeLabel(iso: string, language: Language): string {
  return new Date(iso).toLocaleTimeString(
    language === 'ru' ? 'ru-RU' : 'en-GB',
    { hour: '2-digit', minute: '2-digit' },
  );
}

function manualDateTimeLabel(value: string, language: Language): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(
    language === 'ru' ? 'ru-RU' : 'en-GB',
    { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' },
  );
}

function parseSessionPrice(value: string): number | null {
  const trimmed = value.trim();
  if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 100000 ? parsed : null;
}

function durationBetween(startValue: string, endValue: string): number | null {
  const start = new Date(startValue);
  const end = new Date(endValue);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return null;
  const minutes = Math.round((end.getTime() - start.getTime()) / 60_000);
  return minutes > 0 ? minutes : null;
}

export function durationLabel(minutes: number, language: Language): string {
  if (minutes < 60) return language === 'ru' ? `${minutes} мин` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hoursPart = language === 'ru' ? `${hours} ч` : `${hours} h`;
  if (rest === 0) return hoursPart;
  return language === 'ru' ? `${hoursPart} ${rest} мин` : `${hoursPart} ${rest} min`;
}

const COPY = {
  en: {
    type: 'Appointment type',
    duration: 'Duration',
    durationShortcuts: 'Common durations',
    from: 'Search from',
    days: 'How many days',
    oneSession: 'One session',
    twoDays: 'Two days in a row',
    threeDays: 'Three days in a row',
    windowNote: 'Searching this artist’s hours: {from} to {to}.',
    overridesApplied: '{count} day(s) in range have their own hours.',
    preferredStart: 'usual start',
    project: 'Project',
    enquiry: 'Enquiry',
    optional: 'optional',
    noProject: 'No project',
    noEnquiry: 'No enquiry',
    sessionPrice: 'Session price',
    sessionPriceFromProject: 'Suggested from the project rate, check before booking:',
    sessionPriceFromArtist: 'Suggested from the artist\'s rates, check before booking:',
    sessionPriceTbd: 'Price TBD',
    sessionPriceTbdPlaceholder: 'Price to be decided',
    sessionPriceTbdHint: 'The session is booked without a price. Statistics estimates it from the rates until a price is saved; booking cards wait for a saved price.',
    sessionPricePlaceholder: 'Price for this session',
    sessionPriceHint: 'The amount in this field becomes the session price when you book; booking cards use it. Leave it blank if the price is not decided yet.',
    invalidPrice: 'Enter a price between 0.01 and 100000 with no more than two decimal places.',
    search: 'Find free times',
    searching: 'Looking…',
    searchFailed: 'Could not check the schedule.',
    chooseArtist: 'Choose an artist first.',
    noSlots: 'Nothing that long is free',
    noSlotsHint: 'Try a shorter session, a wider hours window, or a later start date.',
    noSeries: 'No run of days that long is free',
    noSeriesHint: 'Try two days instead of three, a shorter session, or a later start date.',
    seriesHint: '{count} days in a row',
    roomFree: '{room} free here',
    exactFit: 'exact fit',
    summary: 'Booking summary',
    summaryLine: '{type} for {client}, {date}, {duration}.',
    confirm: 'Book it',
    booking: 'Booking…',
    chooseAnother: 'Choose another time',
    bookFailed: 'Could not book that appointment.',
    showManual: 'Enter a time myself',
    hideManual: 'Hide manual entry',
    manualHint: 'Choose the date, hour and a five-minute start. End time follows the selected duration until you edit it.',
    start: 'Start',
    date: 'Date',
    hour: 'Hour',
    minute: 'Minute',
    end: 'End',
    endDate: 'End date',
    endHour: 'End hour',
    endMinute: 'End minute',
    customEnd: 'Set custom end',
    useDurationEnd: 'Calculate end from duration',
    endAfterStart: 'End time must be after the start time.',
    bookManual: 'Book this exact time',
    manualInvalid: 'Choose a valid start and end time.',
    booked: 'Booked. It is proposed until the client confirms it.',
    projectCreated: 'Project created.',
    alreadyBooked: 'That appointment was already booked. Nothing was duplicated.',
    checkTime: 'Check this time',
    checking: 'Checking the schedule…',
    conflictsUnread: 'Overlaps could not be checked. Try again. Booking still refuses a real clash.',
    wouldClash: 'This clashes with {count} booking(s) and will be refused.',
    alsoThen: '{count} other appointment(s) happen then. They do not block this one.',
    types: {
      tattoo_session: 'Tattoo session',
      in_person_consultation: 'In-person consultation',
      video_consultation: 'Video consultation',
      touch_up: 'Touch-up',
    },
  },
  ru: {
    type: 'Тип записи',
    duration: 'Длительность',
    durationShortcuts: 'Частые длительности',
    from: 'Искать с',
    days: 'Сколько дней',
    oneSession: 'Один сеанс',
    twoDays: 'Два дня подряд',
    threeDays: 'Три дня подряд',
    windowNote: 'Ищем в часах мастера: с {from} до {to}.',
    overridesApplied: 'У {count} дн. в этом диапазоне свои часы.',
    preferredStart: 'обычное начало',
    project: 'Проект',
    enquiry: 'Заявка',
    optional: 'необязательно',
    noProject: 'Без проекта',
    noEnquiry: 'Без заявки',
    sessionPrice: 'Стоимость сеанса',
    sessionPriceFromProject: 'Предложено по ставке проекта, проверь перед бронью:',
    sessionPriceFromArtist: 'Предложено по тарифу артиста, проверь перед бронью:',
    sessionPriceTbd: 'Цена позже (TBD)',
    sessionPriceTbdPlaceholder: 'Цена ещё не решена',
    sessionPriceTbdHint: 'Сеанс забронируется без цены. Statistics оценит его по тарифу, пока цена не сохранена; карточка записи ждёт сохранённую цену.',
    sessionPricePlaceholder: 'Цена этого сеанса',
    sessionPriceHint: 'Сумма в этом поле станет ценой сеанса при бронировании, её использует карточка записи. Оставь пустым, если цена ещё не решена.',
    invalidPrice: 'Укажите сумму от 0,01 до 100000 максимум с двумя знаками после запятой.',
    search: 'Найти свободное время',
    searching: 'Ищем…',
    searchFailed: 'Не удалось проверить расписание.',
    chooseArtist: 'Сначала выберите мастера.',
    noSlots: 'Столько свободного времени нет',
    noSlotsHint: 'Попробуйте более короткий сеанс, более широкое окно часов или более позднюю дату.',
    noSeries: 'Столько дней подряд не свободно',
    noSeriesHint: 'Попробуйте два дня вместо трёх, более короткий сеанс или более позднюю дату.',
    seriesHint: '{count} дня подряд',
    roomFree: 'здесь свободно {room}',
    exactFit: 'впритык',
    summary: 'Итог записи',
    summaryLine: '{type} для {client}, {date}, {duration}.',
    confirm: 'Записать',
    booking: 'Записываем…',
    chooseAnother: 'Выбрать другое время',
    bookFailed: 'Не удалось создать запись.',
    showManual: 'Ввести время вручную',
    hideManual: 'Скрыть ручной ввод',
    manualHint: 'Выберите дату, час и минуту с шагом 5 минут. Конец считается по выбранной длительности, пока вы не измените его вручную.',
    start: 'Начало',
    date: 'Дата',
    hour: 'Час',
    minute: 'Минута',
    end: 'Конец',
    endDate: 'Дата окончания',
    endHour: 'Час окончания',
    endMinute: 'Минута окончания',
    customEnd: 'Изменить конец вручную',
    useDurationEnd: 'Считать конец по длительности',
    endAfterStart: 'Время окончания должно быть позже времени начала.',
    bookManual: 'Записать на это время',
    manualInvalid: 'Выберите корректные время начала и окончания.',
    booked: 'Записано. Запись предварительная, пока клиент не подтвердит.',
    projectCreated: 'Проект создан.',
    alreadyBooked: 'Эта запись уже создана. Дубль не появился.',
    checkTime: 'Проверить это время',
    checking: 'Проверяем расписание…',
    conflictsUnread: 'Не удалось проверить пересечения. Попробуй ещё раз. Настоящее пересечение запись всё равно отклонит.',
    wouldClash: 'Пересекается с {count} записью(ями) — такая запись будет отклонена.',
    alsoThen: 'В это же время есть ещё {count} запись(и). Они не мешают.',
    types: {
      tattoo_session: 'Тату-сеанс',
      in_person_consultation: 'Очная консультация',
      video_consultation: 'Видеоконсультация',
      touch_up: 'Коррекция',
    },
  },
} as const;
