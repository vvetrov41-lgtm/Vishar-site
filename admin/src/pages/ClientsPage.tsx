import { useMemo } from 'react';
import { ArtistRelationship } from '../components/ArtistRelationship';
import { useAsync } from '../components/AsyncData';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews';
import { collectClientArtistIds } from '../lib/client-artist-relationships';
import { formatDate } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import { useQueryState } from '../lib/router';
import { RecordRow } from '../components/RecordRow';
import { useApi } from '../lib/session';
import type { Client } from '../lib/types';
import { useDebouncedValue } from '../lib/use-debounced-value';

export function ClientsPage() {
  const api = useApi();
  const { t, language } = useLanguage();
  const [search, setSearch] = useQueryState('q');
  const debouncedSearch = useDebouncedValue(search.trim());
  const { data, loading, error, reload } = useAsync<Client[]>(
    () => api.listClients(debouncedSearch || undefined),
    [api, debouncedSearch]
  );
  const shownClientIds = useMemo(() => (data ?? []).map((client) => client.id), [data]);
  // The search may return the same people for different terms. Keep the
  // relationship read stable unless the actual set of displayed IDs changes.
  const shownClientKey = shownClientIds.join(',');
  const {
    data: clientArtistIds,
    error: relationshipError,
    reload: reloadRelationships,
  } = useAsync<Map<string, string[]>>(async () => {
    const [workLinks, directLinks] = await Promise.all([
      // Legacy links still exist only through enquiries/projects for some clients.
      // Restrict both reads to these visible cards; keep RLS as authority.
      api.listClientWorkArtistLinks(shownClientIds),
      api.listClientArtistLinks(shownClientIds),
    ]);
    return collectClientArtistIds(workLinks, directLinks);
  }, [api, shownClientKey]);

  return (
    <>
      <div className="list-search">
        <label htmlFor="client-search" className="visually-hidden">{t('clients.searchByName')}</label>
        <input
          id="client-search" type="search" inputMode="search"
          value={search} onChange={(event) => setSearch(event.target.value)}
          placeholder={t('clients.namePlaceholder')}
        />
      </div>

      {loading ? <LoadingState label={t('clients.loading')} /> : null}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {relationshipError ? (
        <ErrorState message={relationshipError} onRetry={reloadRelationships} />
      ) : null}
      {!loading && !error && data && data.length === 0 ? (
        <EmptyState title={t('clients.noMatch')} hint={t('clients.noMatchHint')} />
      ) : null}

      {!loading && !error && data && data.length > 0 ? (
        <div className="list">
          {data.map((client) => (
            <RecordRow
              key={client.id}
              plain
              columns
              to={`/clients/${client.id}`}
              title={client.full_name}
              summary={client.email ?? t('clients.noEmail')}
              context={<>
                {clientArtistIds ? <><ArtistRelationship artistIds={clientArtistIds.get(client.id) ?? []} showEmpty bare /><span className="record-date">{' · '}</span></> : null}
                <span className="record-date">{t('common.firstSeen', { date: formatDate(client.created_at, language) })}</span>
              </>}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}
