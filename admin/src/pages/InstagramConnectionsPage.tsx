// Instagram connection management.
//
// Each artist connects their own Instagram professional account. There is no
// shared connection and no fallback: connecting Vladimir never touches
// Kristina's route, and an operator only sees the artists whose integrations
// they may manage.
//
// The CRM never builds the Meta authorization URL itself. It asks the
// connector, which asks the database whether this operator may connect this
// artist and derives the routing selector server-side.

import { useRef, useState } from 'react';
import { useAsync } from '../components/AsyncData';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { formatDateTime } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import { canShowArtistIntegration } from '../lib/integration-visibility';
import { useSession } from '../lib/session';
import type { Artist } from '../lib/types';
import { isReelMediaId, REEL_INSIGHT_METRICS, type ReelInsightsSnapshot, type ManualReelReading } from '../lib/instagram-connections-api';
import type {
  InstagramConnectionStatus,
  InstagramIntegrationMetadata,
} from '../lib/instagram-connections-api';

const COPY = {
  en: {
    title: 'Instagram',
    intro:
      'Each artist connects their own Instagram professional account. Messages arrive in Communications, and replies are sent from that artist account only.',
    notConfigured:
      'The Instagram connector is not configured in this CRM build, so connections cannot be managed here yet.',
    loading: 'Loading Instagram connections…',
    noArtists: 'No artists to manage',
    noArtistsHint: 'You need integration rights on an artist to connect Instagram for them.',
    connect: 'Connect Instagram',
    reconnect: 'Reconnect',
    insightsConnect: 'Allow Reels insights',
    insightsReconnect: 'Renew Reels insights permission',
    insightsGranted: 'Reels insights permission received',
    insightsHint: 'Optional: sign in with this same Instagram account to allow read-only Reel statistics. This does not publish anything.',
    insightsUnavailable: 'Reels insights consent is not available yet.',
    reelMediaId: 'Reel media ID',
    reelsLab: 'Open Reels Lab',
    readReelInsights: 'Check one published Reel',
    reelLifetime: 'Lifetime statistics',
    reelUnknown: 'Not available',
    reelError: 'Reel statistics could not be read.',
    registerManualReel: 'Track this Reel at 24, 72 and 168 hours',
    manualReelRegistered: 'Scheduled readings registered. No publishing or changes to the Reel.',
    manualReelError: 'Could not confirm the registration. No automatic retry was made.',
    manualList: 'Read scheduled Reel observations',
    manualListEmpty: 'No manually registered Reels.',
    manualListError: 'Could not read scheduled Reel observations.',
    manualPlacement: 'Manual publication · placement unknown',
    manualAge: 'hours',
    manualStatus: { pending: 'Pending', due: 'Due', missed: 'Missed', captured: 'Captured' },
    reelLabels: { views: 'Views', reach: 'Reach', shares: 'Shares', saved: 'Saves', reels_skip_rate: 'Skip rate' },
    disconnect: 'Disconnect',
    connected: 'Connected',
    notConnected: 'Not connected',
    needsReconnect: 'Needs reconnecting',
    tokenExpires: 'Access expires',
    account: 'Account',
    updated: 'Updated',
    checking: 'Checking…',
    reviewNotice:
      'Instagram messaging requires the Meta app to have been granted Advanced Access for message permissions. Until then only accounts with a role on the Meta app can connect.',
  },
  ru: {
    title: 'Instagram',
    intro:
      'Каждый мастер подключает свой профессиональный аккаунт Instagram. Сообщения приходят в раздел «Сообщения», а ответы уходят только из аккаунта этого мастера.',
    notConfigured:
      'Коннектор Instagram не настроен в этой сборке CRM, поэтому подключения пока недоступны.',
    loading: 'Загружаем подключения Instagram…',
    noArtists: 'Нет мастеров для управления',
    noArtistsHint: 'Нужны права на интеграции мастера, чтобы подключить ему Instagram.',
    connect: 'Подключить Instagram',
    reconnect: 'Переподключить',
    insightsConnect: 'Разрешить статистику Reels',
    insightsReconnect: 'Обновить разрешение на статистику Reels',
    insightsGranted: 'Разрешение на статистику Reels получено',
    insightsHint: 'Необязательно: войдите в тот же аккаунт Instagram, чтобы разрешить чтение статистики Reels. Ничего не публикуется.',
    insightsUnavailable: 'Разрешение на статистику Reels пока недоступно.',
    reelMediaId: 'ID опубликованного Reel',
    reelsLab: 'Открыть Reels Lab',
    readReelInsights: 'Проверить один Reel',
    reelLifetime: 'Статистика за всё время',
    reelUnknown: 'Нет данных',
    reelError: 'Не удалось прочитать статистику Reel.',
    registerManualReel: 'Отслеживать Reel через 24, 72 и 168 часов',
    manualReelRegistered: 'Замеры зарегистрированы. Публикация Reel не менялась.',
    manualReelError: 'Не удалось подтвердить регистрацию. Автоматического повтора не было.',
    manualList: 'Показать запланированные замеры Reels',
    manualListEmpty: 'Нет вручную зарегистрированных Reels.',
    manualListError: 'Не удалось прочитать запланированные замеры Reels.',
    manualPlacement: 'Ручная публикация · тип размещения неизвестен',
    manualAge: 'ч',
    manualStatus: { pending: 'Ожидается', due: 'Пора измерять', missed: 'Пропущен', captured: 'Измерен' },
    reelLabels: { views: 'Просмотры', reach: 'Охват', shares: 'Поделились', saved: 'Сохранения', reels_skip_rate: 'Доля пропусков' },
    disconnect: 'Отключить',
    connected: 'Подключено',
    notConnected: 'Не подключено',
    needsReconnect: 'Требуется переподключение',
    tokenExpires: 'Доступ истекает',
    account: 'Аккаунт',
    updated: 'Обновлено',
    checking: 'Проверяем…',
    reviewNotice:
      'Для обмена сообщениями приложение Meta должно получить Advanced Access к разрешениям на сообщения. До этого подключиться могут только аккаунты с ролью в приложении Meta.',
  },
} as const;

interface ConnectionsData {
  accessKey: string;
  profileId: string | undefined;
  artists: Artist[];
  integrations: InstagramIntegrationMetadata[];
  statuses: Record<string, InstagramConnectionStatus | null>;
}

export function ReelInsightsCheck({ read, register, language, disabled }: {
  read: (mediaId: string) => Promise<ReelInsightsSnapshot>;
  register?: (mediaId: string) => Promise<{ added: boolean }>;
  language: keyof typeof COPY;
  disabled: boolean;
}) {
  const copy = COPY[language];
  const [mediaId, setMediaId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReelInsightsSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [registerFailed, setRegisterFailed] = useState(false);
  const inFlight = useRef(false);

  async function check() {
    if (disabled || inFlight.current || !isReelMediaId(mediaId)) return;
    inFlight.current = true;
    setBusy(true);
    setResult(null);
    setFailed(false);
    setRegistered(false);
    setRegisterFailed(false);
    try {
      setResult(await read(mediaId));
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function schedule() {
    if (!register || !result || registered || registerFailed || disabled || inFlight.current || !isReelMediaId(mediaId)) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await register(mediaId);
      setRegistered(true);
    } catch {
      // Unknown outcome is not blindly retried from the same UI state.
      setRegisterFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div>
      <label>
        {copy.reelMediaId}
        <input type="text" inputMode="numeric" maxLength={40} value={mediaId}
          disabled={busy || disabled}
          onChange={(event) => { setMediaId(event.target.value); setResult(null); setFailed(false); setRegistered(false); setRegisterFailed(false); }} />
      </label>
      <button type="button" disabled={disabled || busy || !isReelMediaId(mediaId)}
        onClick={() => { void check(); }}>
        {busy ? copy.checking : copy.readReelInsights}
      </button>
      {failed ? <p className="notice warn" role="alert">{copy.reelError}</p> : null}
      {result ? (
        <div role="status">
          <p>{copy.reelLifetime} · {formatDateTime(result.capturedAt, language)}</p>
          <dl>{REEL_INSIGHT_METRICS.map((name) => (
            <div key={name}>
              <dt>{copy.reelLabels[name]}</dt>
              <dd>{result.metrics[name] === null ? copy.reelUnknown : result.metrics[name]}</dd>
            </div>
          ))}</dl>
          {register && !registered && !registerFailed ? (
            <button type="button" disabled={busy || disabled}
              onClick={() => { void schedule(); }}>{copy.registerManualReel}</button>
          ) : null}
          {registered ? <p>{copy.manualReelRegistered}</p> : null}
          {registerFailed ? <p className="notice warn" role="alert">{copy.manualReelError}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function ManualReelReadings({ load, language, disabled }: {
  load: () => Promise<ManualReelReading[]>;
  language: keyof typeof COPY;
  disabled: boolean;
}) {
  const copy = COPY[language];
  const [rows, setRows] = useState<ManualReelReading[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  async function refresh() {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    setRows(null);
    try { setRows(await load()); }
    catch { setFailed(true); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return (
    <div>
      <button type="button" disabled={disabled || busy} onClick={() => { void refresh(); }}>
        {busy ? copy.checking : copy.manualList}
      </button>
      {failed ? <p className="notice warn" role="alert">{copy.manualListError}</p> : null}
      {rows?.length === 0 ? <p>{copy.manualListEmpty}</p> : null}
      {rows?.map(row => (
        <div key={`${row.mediaId}:${row.ageHours}`}>
          <p>{row.mediaId} · {formatDateTime(row.publishedAt, language)} · {copy.manualPlacement}</p>
          <p>{row.ageHours} {copy.manualAge} · {copy.manualStatus[row.status]}</p>
          {row.snapshot ? <dl>{REEL_INSIGHT_METRICS.map(name => (
            <div key={name}><dt>{copy.reelLabels[name]}</dt>
              <dd>{row.snapshot!.metrics[name] ?? copy.reelUnknown}</dd></div>
          ))}</dl> : null}
        </div>
      ))}
    </div>
  );
}

export function InstagramConnectionsPage() {
  const { api, profile, memberships, accessKey } = useSession();
  const { language } = useLanguage();
  const copy = COPY[language];
  const [busyArtistId, setBusyArtistId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const configured = Boolean(api?.instagramConnectorConfigured);

  const { data, loading, error, reload } = useAsync<ConnectionsData>(async () => {
    if (!api) throw new Error('CRM API unavailable.');
    const [allArtists, integrations] = await Promise.all([
      api.listAccessibleArtists(),
      api.listInstagramIntegrations(),
    ]);
    const artists = allArtists.filter(
      (artist) => artist.is_active && canShowArtistIntegration(profile, artist, memberships),
    );

    const statuses: Record<string, InstagramConnectionStatus | null> = {};
    if (configured) {
      await Promise.all(artists.map(async (artist) => {
        try {
          statuses[artist.id] = await api.instagramConnectionStatus(artist.id);
        } catch {
          // The connector may be deployed but not yet enabled. The page still
          // renders the database view of the integration.
          statuses[artist.id] = null;
        }
      }));
    }
    return { accessKey, profileId: profile?.id, artists, integrations, statuses };
  }, [api, configured, memberships, profile, accessKey]);

  // useAsync retains old data until its effect settles. Never present that
  // data under a changed access scope, or after current membership is removed.
  const currentData = data && data.accessKey === accessKey && data.profileId === profile?.id ? data : null;
  const visibleArtists = currentData?.artists.filter(artist =>
    artist.is_active && canShowArtistIntegration(profile, artist, memberships)) ?? [];

  async function run(artistId: string, action: () => Promise<unknown>) {
    setBusyArtistId(artistId);
    setActionError(null);
    try {
      await action();
      reload();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'That did not work.');
    } finally {
      setBusyArtistId(null);
    }
  }

  async function connect(artistId: string, insights = false) {
    if (!api) return;
    const started = await api.startInstagramConnection(artistId, insights);
    // Meta requires a full page navigation for the authorization screen.
    window.location.assign(started.authorize_url);
  }

  return (
    <Section title={copy.title}>
      <p className="notice">{copy.intro}</p>
      <p className="notice">{copy.reviewNotice}</p>
      <p><a href="#/integrations/instagram/reels">{copy.reelsLab}</a></p>
      {!configured ? <p className="notice warn" role="status">{copy.notConfigured}</p> : null}
      {actionError ? <p className="notice warn" role="alert">{actionError}</p> : null}

      {loading ? <LoadingState label={copy.loading} /> : null}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}

      {!loading && !error && currentData && visibleArtists.length === 0 ? (
        <EmptyState title={copy.noArtists} hint={copy.noArtistsHint} />
      ) : null}

      {!loading && !error && currentData && visibleArtists.length > 0 ? (
        <div className="list">
          {visibleArtists.map((artist) => {
            const integration = currentData.integrations.find(
              (row) => row.artist_id === artist.id && row.is_enabled,
            );
            const status = currentData.statuses[artist.id] ?? null;
            const connected = status ? status.connected : Boolean(integration);
            const needsReconnect = Boolean(status?.needs_reconnect);
            const busy = busyArtistId === artist.id;

            return (
              <div key={artist.id} className="row">
                <div className="title">{artist.display_name}</div>
                <div className="meta">
                  <span className={connected ? 'badge ok' : 'badge'}>
                    {needsReconnect
                      ? copy.needsReconnect
                      : connected ? copy.connected : copy.notConnected}
                  </span>
                  {integration?.external_account_label ? (
                    <> · {copy.account}: {integration.external_account_label}</>
                  ) : null}
                </div>
                {status?.token_expires_at ? (
                  <div className="meta">
                    {copy.tokenExpires}: {formatDateTime(status.token_expires_at, language)}
                  </div>
                ) : null}
                {integration ? (
                  <div className="meta">
                    {copy.updated}: {formatDateTime(integration.updated_at, language)}
                  </div>
                ) : null}

                {connected ? (
                  <p className="meta">
                    {status?.insights_granted === true ? copy.insightsGranted
                      : status?.insights_opt_in_available === true ? copy.insightsHint : copy.insightsUnavailable}
                  </p>
                ) : null}
                <div className="actions">
                  <button
                    type="button"
                    className={connected ? undefined : 'primary'}
                    disabled={!configured || busy}
                    onClick={() => { void run(artist.id, () => connect(artist.id)); }}
                  >
                    {busy ? copy.checking : connected ? copy.reconnect : copy.connect}
                  </button>
                  {connected && status?.insights_opt_in_available === true ? (
                    <button
                      type="button"
                      disabled={!configured || busy}
                      onClick={() => { void run(artist.id, () => connect(artist.id, true)); }}
                    >
                      {status?.insights_granted === true ? copy.insightsReconnect : copy.insightsConnect}
                    </button>
                  ) : null}
                  {connected ? (
                    <button
                      type="button"
                      disabled={!configured || busy}
                      onClick={() => {
                        void run(artist.id, () => api!.disconnectInstagram(artist.id));
                      }}
                    >
                      {copy.disconnect}
                    </button>
                  ) : null}
                </div>
                {configured && api && connected && !needsReconnect && status?.artist_id === artist.id
                  && status.is_enabled === true && status.insights_granted === true ? (
                  <ReelInsightsCheck
                    key={JSON.stringify([accessKey, profile?.id, artist.id, integration?.updated_at, status.token_expires_at])}
                    language={language}
                    disabled={busyArtistId !== null}
                    read={(mediaId) => api.readInstagramReelInsights(artist.id, mediaId)}
                    register={status.manual_observation_available === true
                      ? (mediaId) => api.registerManualReelObservation(artist.id, mediaId) : undefined}
                  />
                ) : null}
                {configured && api && connected && !needsReconnect && status?.artist_id === artist.id
                  && status.is_enabled === true && status.insights_granted === true
                  && status.manual_observation_available === true ? (
                  <ManualReelReadings
                    key={JSON.stringify([accessKey, profile?.id, artist.id, integration?.updated_at, status.token_expires_at])}
                    language={language} disabled={busyArtistId !== null}
                    load={() => api.listManualReelObservations(artist.id)} />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </Section>
  );
}
