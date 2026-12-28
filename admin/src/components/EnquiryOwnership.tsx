import { ArtistRelationship } from './ArtistRelationship';
import { useLanguage } from '../lib/i18n';
import type { Enquiry } from '../lib/types';

/** The artist owns the enquiry; assigned_to is a separate staff assignment.
 * A missing staff assignee never means the enquiry has no tattoo artist.
 */
export function EnquiryOwnership({ enquiry }: {
  enquiry: Pick<Enquiry, 'artist_id' | 'assigned_to'>;
}) {
  const { language } = useLanguage();
  return (
    <>
      <ArtistRelationship artistIds={[enquiry.artist_id]} showEmpty />
      {!enquiry.assigned_to ? (
        <>{' · '}<span className="meta">{language === 'ru' ? 'Без ответственного сотрудника' : 'No staff assignee'}</span></>
      ) : null}
    </>
  );
}
