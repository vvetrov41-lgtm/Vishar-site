// Reels Lab: one review of five finished videos, a limited Trial Reels schedule
// and the comparison of their same-age readings. One artist at a time: the
// package, consent, audio and results of Vladimir and Kristina never mix.
//
// When Meta publishing is unavailable the package stays a draft and every video
// offers the manual step instead. Nothing here turns into an ordinary Reel.

import { useEffect, useRef, useState } from 'react';
import { useAsync } from '../components/AsyncData';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { confirmDialog } from '../lib/confirm-dialog';
import { formatDateTime } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import { canShowArtistIntegration } from '../lib/integration-visibility';
import {
  approvalProblems, compareReels, MIN_REACH, readReelPackage, ReelPackageError,
  type PublishingStatus, type ReelAudio, type ReelBatch, type ReelItem, type ReelLabState, type ReelTrack,
} from '../lib/reel-lab';
import { useSession, type CrmApi } from '../lib/session';
import type { Artist } from '../lib/types';

const COPY = {
  en: {
    title: 'Reels Lab', loading: 'Loading…', noArtists: 'No artists to manage',
    noArtistsHint: 'You need integration rights on an artist.', reload: 'Refresh', failed: 'That did not work.',
    statusTitle: 'What works now',
    statsOn: 'Statistics: readings at 24, 72 and 168 hours are on.', statsOff: 'Statistics: no separate permission or the schedule is off.',
    publishing: {
      off: 'Publishing and audio search: switched off. Packages stay drafts; publish by hand below.',
      app_not_configured: 'Publishing and audio search: no Facebook Login app is configured. Packages stay drafts; publish by hand below.',
      reconnect_required: 'Publishing and audio search: reconnect Instagram for this artist first.',
      consent_needed: 'Publishing and audio search: this artist has not given the separate Facebook permission.',
      consented: 'Publishing and audio search: permission stored until',
    } as Record<PublishingStatus, string>,
    consent: 'Give publishing permission', consentRenew: 'Renew publishing permission',
    importTitle: 'New package', importHint: 'Choose manifest.json and the five videos from the Video Studio package folder. The same package can be chosen again to finish an interrupted upload.',
    importButton: 'Choose package files', importing: 'Checking and uploading:',
    importErrors: { manifest: 'This is not a Video Studio package manifest.', profile: 'This package was made for another artist.', files: 'Some videos are missing or differ from the manifest.' },
    empty: 'No packages yet', batch: 'Package', video: 'Video',
    states: { draft: 'Draft', scheduled: 'Scheduled', container: 'Instagram is processing', publishing: 'Publishing', unknown: 'Result unknown', confirming: 'Confirming', published: 'Published', failed: 'Not published', missed: 'Time missed', cancelled: 'Cancelled' },
    unknownHint: 'Meta did not confirm the result. It will not be sent again. Check the profile, and if the Reel is there, link it below.',
    bpm: 'bpm', sec: 's', notUploaded: 'File not uploaded', show: 'Show video', useFrame: 'Use this frame as cover', cover: 'Cover at', caption: 'Caption',
    audio: 'Audio', audioNone: 'Silent', audioUnset: 'Not chosen', audioManual: 'Track to add by hand', audioSearch: 'Find', audioTrending: 'Trending', audioType: 'Type', music: 'Music', original: 'Original sound',
    audioQuery: 'Title or artist', audioEmpty: 'Nothing found.', audioPick: 'Choose', audioPreview: 'Listen on Instagram', audioShort: 'shorter than the video',
    audioHint: 'This catalogue can differ from the Instagram app, and the start of the track cannot be chosen.',
    when: 'Publish at (time of this device)', spread: 'One per day from the first time', save: 'Save all', saved: 'Saved', approve: 'Approve and schedule as Trial Reels',
    approveHint: 'Trial Reels go to non-followers first. Nothing moves to the main feed by itself.',
    problems: { consent: 'publishing permission', unsaved: 'save the changes', upload: 'upload every file', audio: 'choose audio or silence for each video', manual_audio: 'a hand-added track cannot be scheduled', time: 'set each time from 10 minutes to 30 days ahead', gap: 'keep at least 3 hours between videos' },
    notReady: 'Before approval:', reopen: 'Return to editing', cancel: 'Cancel', cancelAll: 'Cancel the rest', keep: 'Keep', confirmCancel: 'Cancel these videos? Published ones stay.',
    linkFound: 'Link the Reel found in the profile', manual: 'Published by hand?', manualSteps: 'Download the video, publish it in Instagram, add the audio there, then enter its numeric media ID.', download: 'Download video', copyCaption: 'Copy caption',
    mediaId: 'Reel media ID', placement: 'Published as', trial: 'Trial Reel', regular: 'Ordinary Reel', link: 'Attest link and measure', attested: 'Operator-attested file identity (not verified by Meta)',
    results: 'Results', noResults: 'No captured readings yet.', hours: 'hours', preliminary: 'preliminary',
    audience: { non_followers: 'non-followers', mixed_after_graduation: 'mixed, after moving to the main feed', regular: 'ordinary Reel' },
    views: 'Views', reach: 'Reach', kept: 'Did not skip', savedRate: 'Saves / reach', sharesRate: 'Shares / reach',
    signal: { kept: 'stopping the scroll', saved: 'saves', shares: 'shares' }, leads: 'leads in', over: 'over video',
    differs: 'They differ in', diff: { style: 'style', tempo: 'tempo', duration: 'length', audio: 'audio', caption: 'caption', cover: 'cover', time: 'hour' },
    cannotTell: 'Several things changed at once, so the reason is not known. Next: repeat with only one of them changed.',
    oneDiff: 'Only one thing differs. Repeat the pair on other material before trusting it.', same: 'No recorded difference: most likely the material or chance.',
    noLead: 'No video leads beyond chance. Next: make the openings more different, or wait for the 72 and 168 hour readings.',
    small: `videos have reach below ${MIN_REACH} and are not compared.`, notMeasured: 'Average watch time and reposts are not part of the current readings.',
    graduate: 'Main feed', graduateHint: 'A separate decision: share the chosen Trial Reel to everyone in the Instagram app, then record the time here.', graduatedAt: 'Shared to everyone at', record: 'Record', graduated: 'in the main feed since',
  },
  ru: {
    title: 'Reels Lab', loading: 'Загружаю…', noArtists: 'Нет доступных мастеров',
    noArtistsHint: 'Нужны права на интеграции мастера.', reload: 'Обновить', failed: 'Не получилось.',
    statusTitle: 'Что сейчас работает',
    statsOn: 'Статистика: замеры через 24, 72 и 168 часов включены.', statsOff: 'Статистика: нет отдельного разрешения или замеры выключены.',
    publishing: {
      off: 'Публикация и поиск аудио выключены. Пакет остаётся черновиком, опубликовать можно вручную ниже.',
      app_not_configured: 'Публикация и поиск аудио: не настроено приложение Facebook Login. Пакет остаётся черновиком, опубликовать можно вручную ниже.',
      reconnect_required: 'Публикация и поиск аудио: сначала переподключи Instagram этого мастера.',
      consent_needed: 'Публикация и поиск аудио: мастер ещё не дал отдельное разрешение Facebook.',
      consented: 'Публикация и поиск аудио: разрешение сохранено до',
    } as Record<PublishingStatus, string>,
    consent: 'Дать разрешение на публикацию', consentRenew: 'Обновить разрешение на публикацию',
    importTitle: 'Новый пакет', importHint: 'Выбери manifest.json и пять видео из папки пакета Video Studio. Если загрузка прервалась, выбери тот же пакет ещё раз.',
    importButton: 'Выбрать файлы пакета', importing: 'Проверяю и загружаю:',
    importErrors: { manifest: 'Это не манифест пакета Video Studio.', profile: 'Пакет собран для другого мастера.', files: 'Часть видео не выбрана или не совпадает с манифестом.' },
    empty: 'Пакетов пока нет', batch: 'Пакет', video: 'Видео',
    states: { draft: 'Черновик', scheduled: 'Запланировано', container: 'Instagram обрабатывает', publishing: 'Публикуется', unknown: 'Результат неизвестен', confirming: 'Подтверждается', published: 'Опубликовано', failed: 'Не опубликовано', missed: 'Время пропущено', cancelled: 'Отменено' },
    unknownHint: 'Meta не подтвердила результат. Повторной отправки не будет. Проверь профиль: если Reel там есть, привяжи его ниже.',
    bpm: 'уд/мин', sec: 'с', notUploaded: 'Файл не загружен', show: 'Показать видео', useFrame: 'Взять этот кадр на обложку', cover: 'Обложка на', caption: 'Описание',
    audio: 'Аудио', audioNone: 'Без звука', audioUnset: 'Не выбрано', audioManual: 'Трек добавлю вручную', audioSearch: 'Найти', audioTrending: 'В тренде', audioType: 'Тип', music: 'Музыка', original: 'Оригинальный звук',
    audioQuery: 'Название или исполнитель', audioEmpty: 'Ничего не найдено.', audioPick: 'Выбрать', audioPreview: 'Послушать в Instagram', audioShort: 'короче видео',
    audioHint: 'Каталог может отличаться от приложения Instagram, а начало трека выбрать нельзя.',
    when: 'Когда публиковать (время этого устройства)', spread: 'По одному в день от первого времени', save: 'Сохранить всё', saved: 'Сохранено', approve: 'Одобрить и запланировать как Trial Reels',
    approveHint: 'Trial Reels сначала видят только неподписчики. Сам в основную ленту ни один ролик не перейдёт.',
    problems: { consent: 'нужно разрешение на публикацию', unsaved: 'сохрани изменения', upload: 'загрузи все файлы', audio: 'выбери аудио или «без звука» для каждого видео', manual_audio: 'трек, который добавляют вручную, нельзя запланировать', time: 'поставь время от 10 минут до 30 дней вперёд', gap: 'оставь между видео минимум 3 часа' },
    notReady: 'До одобрения:', reopen: 'Вернуть к правке', cancel: 'Отменить', cancelAll: 'Отменить остальные', keep: 'Оставить', confirmCancel: 'Отменить эти видео? Опубликованные останутся.',
    linkFound: 'Привязать Reel, найденный в профиле', manual: 'Публикуешь вручную?', manualSteps: 'Скачай видео, опубликуй его в Instagram, там же добавь аудио, затем введи числовой media ID.', download: 'Скачать видео', copyCaption: 'Скопировать описание',
    mediaId: 'Media ID ролика', placement: 'Как опубликован', trial: 'Trial Reel', regular: 'Обычный Reel', link: 'Подтвердить соответствие и замерять', attested: 'Соответствие файла подтверждено оператором, не Meta',
    results: 'Результаты', noResults: 'Готовых замеров пока нет.', hours: 'ч', preliminary: 'предварительно',
    audience: { non_followers: 'неподписчики', mixed_after_graduation: 'смешанная, после переноса в ленту', regular: 'обычный Reel' },
    views: 'Просмотры', reach: 'Охват', kept: 'Не пропустили', savedRate: 'Сохранения / охват', sharesRate: 'Отправки / охват',
    signal: { kept: 'удержанию в начале', saved: 'сохранениям', shares: 'отправкам' }, leads: 'впереди по', over: 'против видео',
    differs: 'Отличия между ними', diff: { style: 'стиль', tempo: 'темп', duration: 'длина', audio: 'аудио', caption: 'описание', cover: 'обложка', time: 'час выхода' },
    cannotTell: 'Изменилось сразу несколько вещей, поэтому причина неизвестна. Дальше: повтори, поменяв только одну.',
    oneDiff: 'Отличие одно. Прежде чем верить, повтори пару на другом материале.', same: 'Записанных отличий нет: скорее всего, дело в материале или случайности.',
    noLead: 'Никто не впереди сверх случайного разброса. Дальше: сделай начала контрастнее или дождись замеров на 72 и 168 часов.',
    small: `видео с охватом ниже ${MIN_REACH} не сравниваются.`, notMeasured: 'Среднего времени просмотра и репостов в текущем замере нет.',
    graduate: 'Основная лента', graduateHint: 'Отдельное решение: открой выбранный Trial Reel для всех в приложении Instagram, затем запиши время здесь.', graduatedAt: 'Открыт для всех', record: 'Записать', graduated: 'в основной ленте с',
  },
};
type Copy = typeof COPY.en;
type Edit = Pick<ReelItem, 'caption' | 'cover_ms' | 'audio' | 'scheduled_at'>;
type Act = (work: () => Promise<unknown>) => Promise<void>;

const seconds = (ms: number) => (ms / 1000).toFixed(1);
/** A datetime-local value and back, in the time zone of this device. */
function toLocal(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
const fromLocal = (value: string) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
const editOf = ({ caption, cover_ms, audio, scheduled_at }: ReelItem): Edit => ({ caption, cover_ms, audio, scheduled_at });

export function ReelsLabPage() {
  const { api, profile, memberships, accessKey } = useSession();
  const { language } = useLanguage();
  const copy = COPY[language];
  const [chosen, setChosen] = useState<string | null>(null);
  const { data, loading, error, reload } = useAsync<Artist[]>(async () => (api ? api.listAccessibleArtists() : []), [api, accessKey]);
  const artists = (data ?? []).filter((artist) => artist.is_active && canShowArtistIntegration(profile, artist, memberships));
  const artist = artists.find(({ id }) => id === chosen) ?? artists[0];
  return (
    <div className="stack">
      <Section title={copy.title}>
        {loading && !data ? <LoadingState label={copy.loading} /> : null}
        {error ? <ErrorState message={error} onRetry={reload} /> : null}
        {data && !artists.length ? <EmptyState title={copy.noArtists} hint={copy.noArtistsHint} /> : null}
        <div className="actions" role="group" aria-label={copy.title}>
          {artists.map((row) => (
            <button key={row.id} type="button" className={row.id === artist?.id ? 'primary' : undefined}
              aria-pressed={row.id === artist?.id} onClick={() => setChosen(row.id)}>{row.display_name}</button>
          ))}
        </div>
      </Section>
      {api && artist ? <ArtistLab key={`${accessKey}:${artist.id}`} api={api} artist={artist} copy={copy} /> : null}
    </div>
  );
}

function ArtistLab({ api, artist, copy }: { api: CrmApi; artist: Artist; copy: Copy }) {
  const { language } = useLanguage();
  const { data, loading, error, reload } = useAsync<ReelLabState>(() => api.readReelsLab(artist.id), [api, artist.id]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const act: Act = async (work) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (cause) {
      if (alive.current) setProblem(cause instanceof ReelPackageError ? copy.importErrors[cause.reason] : cause instanceof Error ? cause.message : copy.failed);
    } finally {
      if (alive.current) { setBusy(false); setProgress(null); reload(); }
    }
  };

  const importPackage = (files: File[]) => act(async () => {
    setProgress('0/5');
    const { manifest, videos } = await readReelPackage(files, artist.slug);
    const { batch_id: batchId } = await api.reelsLab(artist.id, 'import', { manifest });
    const batch = (await api.readReelsLab(artist.id)).batches.find(({ id }) => id === batchId);
    for (const [index, item] of (batch?.items ?? []).entries()) {
      // Leaving the artist stops the next upload, not the one being sent.
      if (!alive.current) return;
      const file = videos.get(item.render_sha256);
      if (file && item.state === 'draft' && !item.uploaded) await api.uploadReel(artist.id, item.id, file);
      if (alive.current) setProgress(`${index + 1}/5`);
    }
  });

  if (!data) return error ? <ErrorState message={error} onRetry={reload} /> : loading ? <LoadingState label={copy.loading} /> : null;
  const { status, expires_at: expires } = data.publishing;
  return (
    <>
      <Section title={copy.statusTitle} action={<button type="button" disabled={busy} onClick={reload}>{copy.reload}</button>}>
        <p className="meta">{data.readings ? copy.statsOn : copy.statsOff}</p>
        <p className="meta">{copy.publishing[status]}{status === 'consented' ? ` ${formatDateTime(expires, language)}` : ''}</p>
        {status === 'consent_needed' || status === 'consented' ? (
          <button type="button" disabled={busy} onClick={() => { void act(async () => {
            const { authorize_url: url } = await api.reelsLab(artist.id, 'consent');
            if (new URL(url).origin !== 'https://www.facebook.com') throw new Error(copy.failed);
            window.open(url, '_blank', 'noopener,noreferrer');
          }); }}>{status === 'consented' ? copy.consentRenew : copy.consent}</button>
        ) : null}
        {problem || error ? <p className="notice warn" role="alert">{problem ?? error}</p> : null}
      </Section>
      <Section title={copy.importTitle}>
        <p className="meta">{copy.importHint}</p>
        <label>{copy.importButton}
          <input type="file" multiple accept=".json,.mp4,application/json,video/mp4" disabled={busy} onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            if (files.length) void importPackage(files);
          }} />
        </label>
        {progress ? <p className="meta" role="status">{copy.importing} {progress}</p> : null}
      </Section>
      {!data.batches.length ? <EmptyState title={copy.empty} /> : null}
      {data.batches.map((batch) => (
        <BatchReview key={`${batch.id}:${batch.revision}`} api={api} artist={artist} batch={batch} state={data} busy={busy} act={act} copy={copy} />
      ))}
    </>
  );
}

function BatchReview({ api, artist, batch, state, busy, act, copy }: {
  api: CrmApi; artist: Artist; batch: ReelBatch; state: ReelLabState; busy: boolean; act: Act; copy: Copy;
}) {
  const { language } = useLanguage();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const drafts = batch.items.filter((item) => item.state === 'draft');
  const view = batch.items.map((item) => ({ ...item, ...(item.state === 'draft' ? edits[item.id] : undefined) }));
  const problems = approvalProblems({ ...batch, items: view }, state.publishing.status, Object.keys(edits).length > 0);
  const edit = (item: ReelItem, change: Partial<Edit>) => setEdits((current) => ({
    ...current, [item.id]: { ...(current[item.id] ?? editOf(item)), ...change },
  }));
  const first = view.find((item) => item.state === 'draft' && item.scheduled_at)?.scheduled_at;
  const withdraw = async (mode: 'reopen' | 'cancel', item?: ReelItem) => {
    if (mode === 'cancel' && !(await confirmDialog({
      title: item ? copy.cancel : copy.cancelAll, message: copy.confirmCancel, confirmLabel: item ? copy.cancel : copy.cancelAll, cancelLabel: copy.keep,
    }))) return;
    void act(() => api.reelsLab(artist.id, 'withdraw', { batch_id: batch.id, mode, ...(item ? { item_id: item.id } : {}) }));
  };
  return (
    <Section title={`${copy.batch} ${batch.package_id.slice(0, 8)} · ${formatDateTime(batch.created_at, language)}`}>
      <div className="stack">
        {view.map((item) => (
          <ItemCard key={item.id} api={api} artist={artist} item={item} busy={busy} act={act} copy={copy}
            canSearch={state.publishing.status === 'consented'} edit={(change) => edit(item, change)} withdraw={(mode) => { void withdraw(mode, item); }} />
        ))}
      </div>
      {drafts.length ? (
        <>
          <div className="actions">
            <button type="button" disabled={busy || !first} onClick={() => view.filter((item) => item.state === 'draft').forEach((item, index) => {
              const date = new Date(first!);
              date.setDate(date.getDate() + index); // the same local hour every day
              edit(item, { scheduled_at: date.toISOString() });
            })}>{copy.spread}</button>
            <button type="button" disabled={busy || !Object.keys(edits).length} onClick={() => { void act(() => api.reelsLab(artist.id, 'save', {
              batch_id: batch.id, revision: batch.revision, items: view.filter((item) => edits[item.id]).map((item) => ({ id: item.id, ...editOf(item) })),
            })); }}>{copy.save}</button>
            <button type="button" className="primary" disabled={busy || problems.length > 0}
              onClick={() => { void act(() => api.reelsLab(artist.id, 'approve', { batch_id: batch.id, revision: batch.revision })); }}>{copy.approve}</button>
            <button type="button" disabled={busy} onClick={() => { void withdraw('cancel'); }}>{copy.cancelAll}</button>
          </div>
          <p className="meta">{copy.approveHint}</p>
          {problems.length ? <p className="meta">{copy.notReady} {problems.map((name) => copy.problems[name]).join('; ')}.</p> : null}
        </>
      ) : null}
      {batch.items.some((item) => item.media_id) ? <Results batch={batch} state={state} copy={copy} /> : null}
    </Section>
  );
}

function ItemCard({ api, artist, item, busy, act, copy, canSearch, edit, withdraw }: {
  api: CrmApi; artist: Artist; item: ReelItem; busy: boolean; act: Act; copy: Copy; canSearch: boolean;
  edit: (change: Partial<Edit>) => void; withdraw: (mode: 'reopen' | 'cancel') => void;
}) {
  const { language } = useLanguage();
  const [url, setUrl] = useState<string | null>(null);
  const [mediaId, setMediaId] = useState('');
  const [placement, setPlacement] = useState<'trial' | 'regular'>('trial');
  const [graduatedAt, setGraduatedAt] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const draft = item.state === 'draft';
  const byHand = ['draft', 'missed', 'failed', 'unknown'].includes(item.state);
  const name = `${copy.video} ${item.position}`;
  return (
    <article className="row" style={{ display: 'block' }} aria-label={name}>
      <div className="title">
        {name}{' '}
        <span className={`badge ${item.state === 'published' ? 'ok' : ['unknown', 'failed', 'missed'].includes(item.state) ? 'warn' : ''}`}>{copy.states[item.state]}</span>
      </div>
      <p className="meta">
        {item.style.replaceAll('_', ' ')}{item.tempo_bpm ? ` · ${item.tempo_bpm} ${copy.bpm}` : ''} · {seconds(item.duration_ms)} {copy.sec}
        {item.media_id ? ` · ${item.media_id} · ${formatDateTime(item.published_at, language)}` : ''}
        {item.linkage_source === 'operator_attested' ? ` · ${copy.attested}` : ''}
        {item.graduated_at ? ` · ${copy.graduated} ${formatDateTime(item.graduated_at, language)}` : ''}
        {item.error_code ? ` · ${item.error_code}` : ''}
      </p>
      {item.state === 'unknown' ? <p className="notice warn">{copy.unknownHint}</p> : null}
      {url ? <video ref={video} src={url} controls muted playsInline preload="metadata" style={{ width: '100%', maxWidth: 240, aspectRatio: '9 / 16' }} /> : null}
      <div className="actions">
        {!item.uploaded ? (item.state === 'published' || item.state === 'cancelled' ? null : <span className="badge warn">{copy.notUploaded}</span>)
          : !url ? <button type="button" disabled={busy} onClick={() => { void act(async () => setUrl((await api.reelsLab(artist.id, 'preview', { item_id: item.id })).url)); }}>{copy.show}</button>
            : draft ? <button type="button" onClick={() => edit({ cover_ms: Math.min(Math.round((video.current?.currentTime ?? 0) * 1000), item.duration_ms - 1) })}>{copy.useFrame}</button> : null}
        {['scheduled', 'container', 'failed', 'missed'].includes(item.state) ? <button type="button" disabled={busy} onClick={() => withdraw('reopen')}>{copy.reopen}</button> : null}
        {['draft', 'scheduled', 'container', 'failed', 'missed'].includes(item.state) ? <button type="button" disabled={busy} onClick={() => withdraw('cancel')}>{copy.cancel}</button> : null}
      </div>
      <p className="meta">{copy.cover} {seconds(item.cover_ms)} {copy.sec}</p>
      {draft ? (
        <div className="field-row">
          <label>{copy.caption}
            <textarea rows={4} maxLength={2200} value={item.caption} onChange={(event) => edit({ caption: event.target.value })} />
          </label>
          <AudioChoice api={api} artist={artist} item={item} canSearch={canSearch} copy={copy} choose={(audio) => edit({ audio })} />
          <label>{copy.when}
            <input type="datetime-local" value={toLocal(item.scheduled_at)} onChange={(event) => edit({ scheduled_at: fromLocal(event.target.value) })} />
          </label>
        </div>
      ) : (
        <p className="meta" style={{ whiteSpace: 'pre-wrap' }}>{item.caption}{'\n'}{copy.audio}: {audioName(item.audio, copy)}{item.scheduled_at ? ` · ${formatDateTime(item.scheduled_at, language)}` : ''}</p>
      )}
      {byHand ? (
        <details open={item.state === 'unknown'}>
          <summary>{item.state === 'unknown' ? copy.linkFound : copy.manual}</summary>
          {item.state !== 'unknown' ? <><p className="meta">{copy.manualSteps}</p>
          <div className="actions">
            {url ? <a href={`${url}&download=reel-${item.position}.mp4`}>{copy.download}</a> : null}
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(item.caption); }}>{copy.copyCaption}</button>
          </div></> : null}
          <p className="meta">{copy.attested}</p>
          <label>{copy.mediaId}
            <input inputMode="numeric" value={mediaId} onChange={(event) => setMediaId(event.target.value.trim())} />
          </label>
          <label>{copy.placement}
            <select value={placement} disabled={item.state === 'unknown'} onChange={(event) => setPlacement(event.target.value as 'trial' | 'regular')}>
              <option value="trial">{copy.trial}</option><option value="regular">{copy.regular}</option>
            </select>
          </label>
          <button type="button" disabled={busy || !/^[0-9]{5,40}$/.test(mediaId)}
            onClick={() => { void act(() => api.reelsLab(artist.id, 'link', { item_id: item.id, media_id: mediaId, placement })); }}>{copy.link}</button>
        </details>
      ) : null}
      {item.state === 'published' && item.placement === 'trial' && !item.graduated_at ? (
        <details>
          <summary>{copy.graduate}</summary>
          <p className="meta">{copy.graduateHint}</p>
          <label>{copy.graduatedAt}
            <input type="datetime-local" value={graduatedAt} onChange={(event) => setGraduatedAt(event.target.value)} />
          </label>
          <button type="button" disabled={busy || !fromLocal(graduatedAt)}
            onClick={() => { void act(() => api.reelsLab(artist.id, 'graduate', { media_id: item.media_id, graduated_at: fromLocal(graduatedAt) })); }}>{copy.record}</button>
        </details>
      ) : null}
    </article>
  );
}

function audioName(audio: ReelAudio | null, copy: Copy): string {
  if (!audio) return copy.audioUnset;
  if (audio.source === 'none') return copy.audioNone;
  if (audio.source === 'manual') return `${copy.audioManual}: ${audio.title}`;
  return [audio.title ?? audio.audio_id, audio.artist].filter(Boolean).join(' · ');
}

function AudioChoice({ api, artist, item, canSearch, copy, choose }: {
  api: CrmApi; artist: Artist; item: ReelItem; canSearch: boolean; copy: Copy; choose: (audio: ReelAudio | null) => void;
}) {
  const [type, setType] = useState<'music' | 'original_sound'>('music');
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<ReelTrack[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const search = async (text: string) => {
    setSearching(true);
    setProblem(null);
    try { setTracks(await api.searchReelAudio(artist.id, type, text)); }
    catch (cause) { setTracks(null); setProblem(cause instanceof Error ? cause.message : copy.failed); }
    finally { setSearching(false); }
  };
  return (
    <fieldset style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
      <legend>{copy.audio}: {audioName(item.audio, copy)}</legend>
      <div className="actions">
        <button type="button" aria-pressed={item.audio?.source === 'none'} onClick={() => choose({ source: 'none' })}>{copy.audioNone}</button>
      </div>
      <label>{copy.audioManual}
        <input maxLength={200} value={item.audio?.source === 'manual' ? item.audio.title : ''}
          onChange={(event) => choose(event.target.value.trim() ? { source: 'manual', title: event.target.value } : null)} />
      </label>
      {canSearch ? (
        <>
          <label>{copy.audioType}
            <select value={type} onChange={(event) => setType(event.target.value as typeof type)}>
              <option value="music">{copy.music}</option><option value="original_sound">{copy.original}</option>
            </select>
          </label>
          <label>{copy.audioQuery}<input maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <div className="actions">
            <button type="button" disabled={searching} onClick={() => { void search(''); }}>{copy.audioTrending}</button>
            <button type="button" disabled={searching || !query.trim()} onClick={() => { void search(query.trim()); }}>{copy.audioSearch}</button>
          </div>
          <p className="meta">{copy.audioHint}</p>
          {problem ? <p className="notice warn" role="alert">{problem}</p> : null}
          {tracks && !tracks.length ? <p className="meta">{copy.audioEmpty}</p> : null}
          {(tracks ?? []).map((track) => (
            <div key={track.audio_id} className="meta">
              {audioName(track, copy)}{track.duration_ms ? ` · ${seconds(track.duration_ms)} ${copy.sec}` : ''}
              {track.duration_ms && track.duration_ms < item.duration_ms ? ` · ${copy.audioShort}` : ''}{' '}
              {track.preview_url ? <a href={track.preview_url} target="_blank" rel="noopener noreferrer">{copy.audioPreview}</a> : null}{' '}
              <button type="button" onClick={() => { choose(track); setTracks(null); }}>{copy.audioPick}</button>
            </div>
          ))}
        </>
      ) : null}
    </fieldset>
  );
}

function Results({ batch, state, copy }: { batch: ReelBatch; state: ReelLabState; copy: Copy }) {
  const groups = compareReels(batch.items, state.readings ?? []);
  const percent = (value: number | null) => (value === null ? '—' : `${value.toFixed(1)}%`);
  return (
    <div>
      <h3>{copy.results}</h3>
      {!groups.length ? <p className="meta">{copy.noResults}</p> : null}
      {groups.map((group) => (
        <div key={`${group.age}:${group.audience}`}>
          <h4>{group.age} {copy.hours} · {copy.audience[group.audience]}{group.age === 24 ? ` · ${copy.preliminary}` : ''}</h4>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ whiteSpace: 'nowrap', textAlign: 'left', borderSpacing: '12px 4px' }}>
              <thead><tr>{[copy.video, copy.views, copy.reach, copy.kept, copy.savedRate, copy.sharesRate].map((head) => <th key={head} scope="col">{head}</th>)}</tr></thead>
              <tbody>{group.rows.map((row) => (
                <tr key={row.item.id}>
                  <th scope="row">{row.item.position} · {row.item.style.replaceAll('_', ' ')}</th>
                  <td>{row.views ?? '—'}</td><td>{row.reach ?? '—'}</td><td>{percent(row.kept)}</td><td>{percent(row.saved)}</td><td>{percent(row.shares)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {group.leads.map(({ signal, leader, runnerUp, differs }) => (
            <p key={signal} className="meta">
              {copy.video} {leader.position} {copy.leads} {copy.signal[signal]} ({copy.over} {runnerUp.position}).{' '}
              {differs.length ? `${copy.differs}: ${differs.map((key) => copy.diff[key]).join(', ')}. ` : ''}
              {differs.length > 1 ? copy.cannotTell : differs.length ? copy.oneDiff : copy.same}
            </p>
          ))}
          {!group.leads.length && group.rows.length - group.tooSmall > 1 ? <p className="meta">{copy.noLead}</p> : null}
          {group.tooSmall ? <p className="meta">{group.tooSmall} {copy.small}</p> : null}
        </div>
      ))}
      <p className="meta">{copy.notMeasured}</p>
    </div>
  );
}
