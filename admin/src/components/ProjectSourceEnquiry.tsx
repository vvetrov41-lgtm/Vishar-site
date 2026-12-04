// The client's original request, shown on the project it became.
//
// A project keeps only enquiry_id; nothing is copied. After a booking the
// artist still sees the body areas, kinds of work, styles, the client's own
// words and every reference photo, read live from the source enquiry. One
// enquiry with several body areas stays one project: splitting is the
// artist's decision, made by creating further projects by hand.
//
// Loaded separately from the project so a slow or refused enquiry read never
// blocks the project page.

import { useEffect, useState } from 'react';
import { useLanguage } from '../lib/i18n';
import { can } from '../lib/permissions';
import { useApi } from '../lib/session';
import { enquiryHeadline } from '../lib/enquiry-summary';
import { imageGroups } from '../lib/enquiry-images';
import type { CrmRole, Enquiry, EnquiryFile } from '../lib/types';
import { ClientBrief } from './ClientBrief';
import { EnquiryProjectDetails, isStructuredProjectDetails } from './EnquiryProjectDetails';
import { SignedImage } from './SignedImage';
import { LoadingState, Section } from './StateViews';

const COPY = {
  en: { title: 'Original request', unavailable: 'The original enquiry could not be loaded.', clientWords: 'Client\'s description', photos: 'Photos from the enquiry', none: 'No photos', loading: 'Loading original request…', photosLoading: 'Loading photos…', photosUnavailable: 'Photos could not be loaded.' },
  ru: { title: 'Исходная заявка', unavailable: 'Не удалось загрузить исходную заявку.', clientWords: 'Описание клиента', photos: 'Фото из заявки', none: 'Нет фото', loading: 'Загрузка исходной заявки…', photosLoading: 'Загрузка фото…', photosUnavailable: 'Не удалось загрузить фото.' },
} as const;

interface SourceScope { enquiryId: string; artistId: string; clientId: string }

export function ProjectSourceEnquiry({ enquiryId, artistId, clientId, role }: SourceScope & { role: CrmRole | null | undefined }) {
  // Unmount old record state immediately when identity or role changes.
  // Never fetch a source enquiry when the current role cannot view it.
  if (!can(role, 'viewEnquiries')) return null;
  return <ProjectSourceEnquiryContent key={`${enquiryId}:${artistId}:${clientId}:${role}`} enquiryId={enquiryId} artistId={artistId} clientId={clientId} mayViewFiles={can(role, 'viewEnquiryFiles')} />;
}

function ProjectSourceEnquiryContent({ enquiryId, artistId, clientId, mayViewFiles }: SourceScope & { mayViewFiles: boolean }) {
  const api = useApi();
  const { t, language } = useLanguage();
  const copy = COPY[language] ?? COPY.en;
  const [enquiry, setEnquiry] = useState<Enquiry | null>(null);
  const [files, setFiles] = useState<EnquiryFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [filesLoading, setFilesLoading] = useState(mayViewFiles);
  const [failed, setFailed] = useState(false);
  const [filesFailed, setFilesFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setEnquiry(null);
    setFiles([]);
    setFilesLoading(mayViewFiles);
    setFilesFailed(false);
    // The source must belong to this project, not merely to an enquiry the
    // operator can read. Verify the relationship before requesting references.
    api.getEnquiry(enquiryId)
      .then((loaded) => {
        if (cancelled) return;
        if (!loaded || loaded.id !== enquiryId || loaded.artist_id !== artistId || loaded.client_id !== clientId) {
          setFailed(true);
          setFilesLoading(false);
          return;
        }
        setEnquiry(loaded);
        if (mayViewFiles) {
          api.listEnquiryFiles(enquiryId)
            .then((rows) => {
              if (cancelled) return;
              if (rows.some((file) => file.enquiry_id !== enquiryId)) {
                setFilesFailed(true);
                return;
              }
              setFiles(rows.filter((file) => file.upload_state === 'ready'));
            })
            .catch(() => { if (!cancelled) setFilesFailed(true); })
            .finally(() => { if (!cancelled) setFilesLoading(false); });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          setFilesLoading(false);
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [api, enquiryId, artistId, clientId, mayViewFiles]);

  return (
    <Section title={copy.title} id="project-source-enquiry">
      {loading ? <LoadingState label={copy.loading} /> : null}
      {failed ? <p className="notice warn" role="status">{copy.unavailable}</p> : null}
      {enquiry ? (
        <div data-testid="project-source-enquiry">
          {enquiryHeadline(enquiry) ? <p style={{ fontWeight: 600, marginTop: 0 }}>{enquiryHeadline(enquiry)}</p> : null}
          {isStructuredProjectDetails(enquiry.project_details) ? (
            <EnquiryProjectDetails details={enquiry.project_details} language={language} />
          ) : (
            <dl className="definition">
              <dt>{t('enquiry.placement')}</dt><dd>{enquiry.placement ?? '—'}</dd>
              <dt>{t('enquiry.size')}</dt><dd>{enquiry.approximate_size ?? '—'}</dd>
              <dt>{t('enquiry.coverUp')}</dt><dd>{enquiry.cover_up ?? '—'}</dd>
            </dl>
          )}
          <div className="meta" style={{ fontWeight: 600, marginTop: 12 }}>{copy.clientWords}</div>
          <ClientBrief text={enquiry.idea} language={language} />
          {mayViewFiles ? (
            <>
              <div className="meta" style={{ fontWeight: 600, marginTop: 12 }}>{copy.photos}{!filesLoading && !filesFailed ? ` (${files.length})` : null}</div>
              {filesLoading ? <LoadingState label={copy.photosLoading} /> : filesFailed ? <p className="notice warn" role="status">{copy.photosUnavailable}</p> : files.length === 0 ? <p className="meta">{copy.none}</p> : imageGroups(files).map((group) => (
                <div key={group.key} data-testid={`project-source-images-${group.key}`}>
                  {group.titleKey ? (
                    <div className="meta" style={{ margin: '8px 0 4px' }}>{t(group.titleKey)} ({group.files.length})</div>
                  ) : null}
                  <div className="thumbs">
                    {group.files.map((file) => <SignedImage key={file.id} file={file} />)}
                  </div>
                </div>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}
