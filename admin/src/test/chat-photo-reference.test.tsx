// A stored client photo can be copied into the linked enquiry's references
// (#1586): the existing reference upload, behind a build flag, once per photo.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../App';
import type { CrmClient } from '../lib/api';
import { RouterProvider } from '../lib/router';
import { SessionProvider } from '../lib/session';
import { SurfaceProvider } from '../lib/surface';
import { CONVERSATION_MESSAGES, ENQUIRY_ID, LINKED_CONVERSATION_ID, createFakeClient, renderWithSession } from './fixtures';

const ARTIST = '11111111-1111-4111-8111-111111111111';
const PHOTO_ID = 'b1111111-1111-4111-8111-111111111111';
const original = [...CONVERSATION_MESSAGES];
// Four magic bytes are enough: the type comes from the content, not the path.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function addPhoto() {
  (CONVERSATION_MESSAGES as unknown as Record<string, unknown>[]).push({
    ...CONVERSATION_MESSAGES[0],
    id: PHOTO_ID, direction: 'inbound', message_type: 'image', body: null, attachments: [{ type: 'image' }],
    media_state: 'stored', media_path: `artists/${ARTIST}/messages/${PHOTO_ID}.jpg`,
    created_at: '2026-08-18T09:06:00Z',
  });
}

/** The fixture client plus a stateful reference manifest and bucket. */
function clientWithReferences({ loseFirstPrepare = false } = {}) {
  const rows: Record<string, unknown>[] = [];
  const uploads: { path: string; file: File }[] = [];
  let prepares = 0;
  const base = createFakeClient({ role: 'booking_manager' });
  const client: CrmClient = {
    ...base,
    from: (table) => {
      if (table !== 'enquiry_files') return base.from(table);
      const query: any = {
        select: () => query, eq: () => query, order: () => query,
        then: (resolve: (value: unknown) => unknown) => resolve({ data: [...rows], error: null }),
      };
      return query;
    },
    rpc: async (name, args) => {
      if (name === 'prepare_enquiry_reference_upload') {
        prepares += 1;
        rows.push({
          id: 'file-1', original_filename: args?.p_original_filename, upload_state: 'pending',
          storage_path: 'synthetic/reference.png',
        });
        // The row is committed, but the answer never reaches the browser.
        if (loseFirstPrepare && prepares === 1) return { data: null, error: { message: 'Failed to fetch' } };
        return { data: { file_id: 'file-1', storage_path: 'synthetic/reference.png' }, error: null };
      }
      if (name === 'finalize_enquiry_reference_upload') {
        // As the database does: no object in Storage, no ready reference.
        if (!uploads.some(({ path }) => path === rows[0]?.storage_path)) {
          return { data: null, error: { code: '22023', message: 'reference object is not present in private Storage' } };
        }
        rows[0]!.upload_state = 'ready';
        return { data: { ok: true }, error: null };
      }
      return base.rpc(name, args);
    },
    storage: {
      from: (bucket: string) => ({
        ...base.storage.from(bucket),
        upload: async (path: string, file: File) => { uploads.push({ path, file }); return { data: {}, error: null }; },
      }),
    } as CrmClient['storage'],
  };
  return { client, rows, uploads, prepareCount: () => prepares };
}

function open(client: CrmClient, path = `/inbox/${LINKED_CONVERSATION_ID}`) {
  render(
    <SurfaceProvider surface="internal">
      <SessionProvider client={client}>
        <RouterProvider initialPath={path}><App /></RouterProvider>
      </SessionProvider>
    </SurfaceProvider>,
  );
}

afterEach(() => {
  CONVERSATION_MESSAGES.splice(0, CONVERSATION_MESSAGES.length, ...original);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('chat photo to enquiry references', () => {
  it('stays hidden until the build enables it', async () => {
    addPhoto();
    renderWithSession(<App />, { role: 'booking_manager', path: `/inbox/${LINKED_CONVERSATION_ID}` });
    await screen.findByRole('img', { name: 'Photo from the conversation' });
    expect(screen.queryByRole('button', { name: 'Add to enquiry references' })).not.toBeInTheDocument();
  });

  it('copies the photo once, typed by its bytes, and not again after a reload', async () => {
    vi.stubEnv('VITE_CHAT_PHOTO_REFERENCES_ENABLED', 'true');
    const fetched = vi.fn(async (_url: string) => ({ ok: true, arrayBuffer: async () => PNG.buffer }));
    vi.stubGlobal('fetch', fetched);
    addPhoto();
    const { client, rows, uploads } = clientWithReferences();

    open(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Add to enquiry references' }));
    expect(await screen.findByText('In the enquiry references.')).toBeInTheDocument();
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.file.name).toBe(`chat-${PHOTO_ID}.png`);
    expect(uploads[0]!.file.type).toBe('image/png');
    expect(rows).toEqual([expect.objectContaining({ upload_state: 'ready' })]);

    cleanup();
    open(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Add to enquiry references' }));
    expect(await screen.findByText('In the enquiry references.')).toBeInTheDocument();
    expect(uploads).toHaveLength(1);
    expect(fetched.mock.calls.filter(([url]) => String(url).includes(PHOTO_ID))).toHaveLength(1);
  });

  it('uploads into the pending row when the prepare answer was lost before the upload', async () => {
    vi.stubEnv('VITE_CHAT_PHOTO_REFERENCES_ENABLED', 'true');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => PNG.buffer })));
    addPhoto();
    const { client, rows, uploads, prepareCount } = clientWithReferences({ loseFirstPrepare: true });

    open(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Add to enquiry references' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(uploads).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Add to enquiry references' }));
    expect(await screen.findByText('In the enquiry references.')).toBeInTheDocument();
    expect(uploads.map(({ path }) => path)).toEqual(['synthetic/reference.png']);
    expect(rows).toEqual([expect.objectContaining({ upload_state: 'ready' })]);
    expect(prepareCount()).toBe(1);
  });
});

// The same copy, from a photo attached to the client's letter.
describe('letter photo to enquiry references', () => {
  const REF = 'ab'.repeat(16);
  /** The Gmail gateway: one listing and one synthetic image. */
  function gateway() {
    return vi.fn(async (url: URL | string) => {
      const path = new URL(String(url), 'https://crm.example.test').pathname;
      if (path === `/v1/operator/enquiries/${ENQUIRY_ID}/gmail/images`) {
        return {
          ok: true,
          json: async () => ({
            enquiry_id: ENQUIRY_ID,
            images: [{ ref: REF, filename: 'arm.png', byte_size: 2048, sent_at: null, subject: 'Idea', too_large: false }],
          }),
        };
      }
      if (path === `/v1/operator/enquiries/${ENQUIRY_ID}/gmail/images/${REF}`) {
        return { ok: true, arrayBuffer: async () => PNG.buffer };
      }
      return { ok: false, json: async () => ({ error: 'not_found' }) };
    });
  }
  const downloads = (fetched: ReturnType<typeof gateway>) =>
    fetched.mock.calls.filter(([url]) => String(url).endsWith(REF)).length;

  it('is off by default', async () => {
    open(clientWithReferences().client, `/enquiries/${ENQUIRY_ID}`);
    await screen.findByRole('button', { name: 'Add references' });
    expect(screen.queryByRole('button', { name: 'Photos from their emails' })).not.toBeInTheDocument();
  });

  it('imports the chosen attachment once, also after a reload', async () => {
    vi.stubEnv('VITE_GMAIL_PHOTO_REFERENCES_ENABLED', 'true');
    const fetched = gateway();
    vi.stubGlobal('fetch', fetched);
    const { client, rows, uploads } = clientWithReferences();

    const press = async () => {
      open(client, `/enquiries/${ENQUIRY_ID}`);
      fireEvent.click(await screen.findByRole('button', { name: 'Photos from their emails' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Add to enquiry references' }));
      expect(await screen.findByText('In the enquiry references.')).toBeInTheDocument();
    };

    await press();
    expect(uploads.map(({ file }) => [file.name, file.type])).toEqual([[`gmail-${REF}.png`, 'image/png']]);
    expect(rows).toEqual([expect.objectContaining({ upload_state: 'ready' })]);

    cleanup();
    await press();
    expect(uploads).toHaveLength(1);
    expect(downloads(fetched)).toBe(1);
  });
});
