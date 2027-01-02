import { confirmCloseBooking } from '../lib/confirm-close-booking';
import { useState } from 'react';
import { useAsync } from './AsyncData';
import { ErrorState, LoadingState, Section } from './StateViews';
import { formatDateTime } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { useApi } from '../lib/session';
import type { Appointment } from '../lib/appointment-api';
import type { Client } from '../lib/types';

/**
 * Ended consultations whose outcome is not known yet. Neither a past date nor
 * a later tattoo booking proves the client came, so Statistics counts none of
 * these as held until the operator answers here. A later booking is shown as
 * a hint only.
 */
export function ConsultationOutcomes({
  artistId,
  mayManage,
  onChanged,
  authorityReady = true,
  canMutate,
}: {
  artistId: string | null;
  mayManage: boolean;
  onChanged?: () => void;
  authorityReady?: boolean;
  canMutate?: () => boolean;
}) {
  // Reset local read/action state on an artist or capability change.
  return <ConsultationOutcomesContent key={JSON.stringify([artistId, mayManage])} artistId={artistId} mayManage={mayManage} onChanged={onChanged} authorityReady={authorityReady} canMutate={canMutate} />;
}

function ConsultationOutcomesContent({ artistId, mayManage, onChanged, authorityReady, canMutate }: {
  artistId: string | null;
  mayManage: boolean;
  onChanged?: () => void;
  authorityReady: boolean;
  canMutate?: () => boolean;
}) {
  const api = useApi();
  const { language } = useLanguage();
  const copy = COPY[language];
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const state = useAsync<{ rows: Appointment[]; clients: Client[]; bookings: Array<{ client_id: string; artist_id: string; created_at: string }> }>(async () => {
    if (!mayManage) return { rows: [], clients: [], bookings: [] };
    const rows = (await api.listConsultationsAwaitingOutcome({ artistId: artistId ?? undefined }))
      .filter(row => !artistId || row.artist_id === artistId);
    if (rows.length === 0) return { rows, clients: [], bookings: [] };
    const ids = rows.map((row) => row.client_id);
    const [clients, bookings] = await Promise.all([
      api.listClientsByIds(ids),
      api.listTattooBookingsForClients(ids).catch(() => []),
    ]);
    return { rows, clients, bookings };
  }, [api, artistId, mayManage]);

  // Most recent first, so the one just finished is at the top.
  const rows = [...(state.data?.rows ?? [])].sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at));
  if (!mayManage) return null;
  if (state.error) return (
    <Section title={copy.title}>
      <ErrorState message={copy.loadFailed} onRetry={state.reload} />
    </Section>
  );
  if (state.loading && !state.data) return <LoadingState label={copy.loading} />;
  if (rows.length === 0) return null;

  async function record(appointment: Appointment, status: 'completed' | 'no_show') {
    if (!mayManage || !authorityReady || busyId || (artistId && appointment.artist_id !== artistId) || (canMutate && !canMutate())) return;
    setBusyId(appointment.id);
    setError(null);
    try {
      await api.setAppointmentStatus(appointment.id, status);
      state.reload();
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.failed);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div id="consultation-outcomes">
      <Section title={copy.title}>
        <p className="meta">{copy.hint}</p>
        {error ? <p className="notice warn" role="alert">{error}</p> : null}
        <div className="list">
          {rows.map((appointment) => {
            const client = state.data?.clients.find((entry) => entry.id === appointment.client_id);
            const name = `${client?.full_name ?? copy.client} · ${formatDateTime(appointment.start_at, language)}`;
            const bookedAfter = (state.data?.bookings ?? []).some((booking) => booking.client_id === appointment.client_id
              && booking.artist_id === appointment.artist_id
              && Date.parse(booking.created_at) >= Date.parse(appointment.start_at));
            return (
              <div key={appointment.id} className="row">
                <div className="title">{name}</div>
                {bookedAfter ? <p className="meta">{copy.bookedAfter}</p> : null}
                <div className="actions">
                  <button type="button" disabled={!authorityReady || busyId !== null} aria-label={`${copy.held}: ${name}`}
                    onClick={() => { void record(appointment, 'completed'); }}>{copy.held}</button>
                  <button type="button" disabled={!authorityReady || busyId !== null} aria-label={`${copy.noShow}: ${name}`}
                    onClick={() => { void confirmCloseBooking('no_show', name, appointment.start_at, language)
                      .then((yes) => { if (yes) void record(appointment, 'no_show'); }); }}>{copy.noShow}</button>
                </div>
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

const COPY: Record<Language, Record<string, string>> = {
  en: {
    title: 'Consultations: did they take place?',
    hint: 'These consultations have ended. Until you answer, Statistics does not count them as held.',
    bookedAfter: 'The client booked a tattoo after this consultation. A hint only: it does not prove the consultation took place.',
    held: 'Took place',
    noShow: 'Client did not come',
    client: 'Client',
    failed: 'Could not save the outcome.',
    loading: 'Loading consultation outcomes…',
    loadFailed: 'Consultations awaiting an outcome could not be loaded.',
  },
  ru: {
    title: 'Консультации: состоялись?',
    hint: 'Эти консультации уже прошли. Пока ты не ответишь, Statistics не считает их состоявшимися.',
    bookedAfter: 'После этой консультации клиент забронировал тату. Это подсказка, а не доказательство, что консультация состоялась.',
    held: 'Состоялась',
    noShow: 'Клиент не пришёл',
    client: 'Клиент',
    failed: 'Не удалось сохранить результат.',
    loading: 'Загрузка результатов консультаций…',
    loadFailed: 'Не удалось загрузить консультации, ожидающие результата.',
  },
};
