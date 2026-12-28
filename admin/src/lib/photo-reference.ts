// Copies a client's photo (from the chat or from a letter) into the references
// of an enquiry, through the ordinary prepare / upload / finalize path (#1586).

import type { CrmApi } from './session';

export interface ReferenceTarget {
  enquiryId: string;
  artistId: string;
  clientId: string;
}

export type PhotoCopyResult = 'added' | 'wrong_enquiry' | 'too_big' | 'unreadable';

/** The type the bytes really are; a stored name or header is not trusted. */
function imageType(bytes: Uint8Array): { mime: string; extension: string } | null {
  const head = bytes.subarray(0, 12);
  const text = String.fromCharCode(...head);
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { mime: 'image/jpeg', extension: 'jpg' };
  if (text.startsWith('\x89PNG')) return { mime: 'image/png', extension: 'png' };
  if (text.startsWith('RIFF') && text.slice(8) === 'WEBP') return { mime: 'image/webp', extension: 'webp' };
  return null;
}

/**
 * `name` identifies the source (a chat message, a letter attachment). It is the
 * file name, which is what stops a second press, or a press after a lost
 * response, from creating the same reference twice.
 */
export async function copyPhotoToReferences(
  api: Pick<CrmApi, 'getEnquiry' | 'listEnquiryFiles' | 'addEnquiryReference' | 'resumeEnquiryReference'>,
  target: ReferenceTarget,
  name: string,
  loadBytes: () => Promise<Uint8Array | null>,
): Promise<PhotoCopyResult> {
  const enquiry = await api.getEnquiry(target.enquiryId);
  if (!enquiry || enquiry.artist_id !== target.artistId || enquiry.client_id !== target.clientId) {
    return 'wrong_enquiry';
  }

  const files = await api.listEnquiryFiles(target.enquiryId);
  const earlier = files.filter((file) => file.original_filename?.startsWith(`${name}.`));
  if (earlier.some((file) => file.upload_state === 'ready')) return 'added';

  const bytes = await loadBytes();
  if (!bytes) return 'unreadable';
  if (bytes.byteLength > 4 * 1024 * 1024) return 'too_big';
  const type = imageType(bytes);
  if (!type) return 'unreadable';
  const file = new File([bytes as BlobPart], `${name}.${type.extension}`, { type: type.mime });
  // A row left pending may or may not have its object: fill the same row.
  if (earlier[0]) await api.resumeEnquiryReference(earlier[0], file);
  else await api.addEnquiryReference(target.enquiryId, file);
  return 'added';
}
