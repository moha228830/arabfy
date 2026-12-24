// The media use cases (spec 17, SEC-4): keep an upload that passed the rules,
// list a store's files, delete one, and open one for the public host.
//
// Order of an upload: judge the bytes, re-encode a picture (so what is kept is
// its pixels in a fresh file, upright, with no metadata: the stored bytes, size,
// hash and dimensions all describe that file), then the row, then the bytes into the
// blob store. The row comes first so that two uploads of the same file are one
// row (the second answers the first) and a delete that races an upload can
// leave a stray blob but never a row without bytes; a failed blob write takes
// its row back.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import type { Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { createUuidV7Generator } from '../../../kernel/ids.ts';
import { isId, storageKeyOf, type MediaObject } from '../domain/media.ts';
import { variantWidth, type SizeRequest } from '../domain/sizes.ts';
import { validateUpload, type UploadClaim } from '../domain/upload.ts';
import type { BlobStore, DerivativeStore, ImageProcessor, MediaRepository } from './ports.ts';
import { createVariants } from './variants.ts';

export interface MediaDeps {
  readonly repository: MediaRepository;
  readonly blobs: BlobStore;
  readonly clock: Clock;
  readonly images: ImageProcessor;
  /** Where the resized copies are kept. */
  readonly derivatives: DerivativeStore;
  /** Copies made at once, and waiting for their turn; the defaults are small on purpose. */
  readonly resize?: { readonly concurrent: number; readonly queue: number };
}

export interface UploadInput extends UploadClaim {
  readonly bytes: Uint8Array;
}

export interface MediaPage {
  readonly items: readonly MediaObject[];
  /** Pass as `after` for the next page; undefined on the last one. */
  readonly next: string | undefined;
}

export interface OpenedMedia {
  /** The stored picture, even when the bytes are a resized copy of it. */
  readonly object: MediaObject;
  /** The file as it flows: a reply sends it with `size` as its length and never holds it whole. */
  readonly stream: Readable;
  readonly size: number;
  /** The ETag to send: the hash of the picture, and the width of the copy when it is one. */
  readonly etag: string;
}

export const DEFAULT_RESIZE = { concurrent: 2, queue: 32 } as const;

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 100;

export interface MediaService {
  /** Keeps a file the rules accept. `created` is false when the store already had the same bytes. */
  upload(actor: Actor | undefined, storeId: string, input: UploadInput): Promise<{ readonly media: MediaObject; readonly created: boolean }>;
  list(actor: Actor | undefined, storeId: string, page?: { readonly after?: string; readonly limit?: number }): Promise<MediaPage>;
  remove(actor: Actor | undefined, storeId: string, mediaId: string): Promise<void>;
  /**
   * For the public media host: no actor, the pair of ids is the whole address.
   * With a size, a picture is answered as a copy at an allowed width, never
   * larger than the picture; a font, or a size the picture already fits, is
   * answered as it is.
   */
  open(storeId: string, mediaId: string, size?: SizeRequest): Promise<OpenedMedia | undefined>;
}

/** A writer is whoever may write products, or themes (a logo, a font): spec 8 names no scope of its own for files. */
function requireWriter(actor: Actor | undefined, storeId: string): Actor {
  if (actor !== undefined && actor.storeId === storeId && actor.scopes.has('write_themes')) return actor;
  return requireScope(actor, storeId, 'write_products');
}

export function createMediaService(deps: MediaDeps): MediaService {
  const newId = createUuidV7Generator(deps.clock);
  const variants = createVariants({ images: deps.images, store: deps.derivatives, ...(deps.resize ?? DEFAULT_RESIZE) });

  return {
    async upload(actor, storeId, input) {
      const writer = requireWriter(actor, storeId);
      const checked = validateUpload(input.bytes, input);
      if (!checked.ok) throw new AppError('invalid', checked.code);

      const { kind, contentType } = checked.value;
      // A picture is kept as what the encoder wrote, not as it was sent; a font is kept as sent.
      let bytes = input.bytes;
      let { width, height } = checked.value;
      if (kind === 'image') {
        const cleaned = await deps.images.clean(input.bytes, contentType);
        if (!cleaned.ok) throw new AppError('invalid', cleaned.code);
        ({ bytes, width, height } = { bytes: cleaned.image.bytes, width: cleaned.image.width, height: cleaned.image.height });
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const candidate: MediaObject = {
        id: newId(),
        kind,
        contentType,
        byteSize: bytes.byteLength,
        width,
        height,
        sha256,
        storageKey: storageKeyOf(writer.storeId, sha256),
        createdAt: deps.clock.now(),
      };
      const { object, created } = await deps.repository.insert(storeId, candidate);
      try {
        await deps.blobs.put(object.storageKey, bytes);
      } catch (error) {
        if (created) await deps.repository.remove(storeId, object.id).catch(() => undefined);
        throw new AppError('unavailable', 'media.storage_unavailable', { cause: error });
      }
      return { media: object, created };
    },

    async list(actor, storeId, page = {}) {
      requireScope(actor, storeId, 'read_products');
      const limit = Math.min(Math.max(Math.trunc(page.limit ?? DEFAULT_PAGE), 1), MAX_PAGE);
      if (page.after !== undefined && !isId(page.after)) throw new AppError('invalid', 'media.cursor_invalid');
      const rows = await deps.repository.list(storeId, { limit: limit + 1, ...(page.after === undefined ? {} : { after: page.after }) });
      const items = rows.slice(0, limit);
      return { items, next: rows.length > limit ? items.at(-1)?.id : undefined };
    },

    async remove(actor, storeId, mediaId) {
      requireScope(actor, storeId, 'write_products');
      const removed = isId(mediaId) ? await deps.repository.remove(storeId, mediaId) : undefined;
      if (removed === undefined) throw new AppError('not_found', 'media.not_found');
      await deps.blobs.delete(removed.storageKey);
      // The copies of a deleted picture are unreachable (its row is gone); a failure here leaves only stray files.
      await deps.derivatives.discard(storeId, removed.sha256).catch(() => undefined);
    },

    async open(storeId, mediaId, size = {}) {
      if (!isId(storeId) || !isId(mediaId)) return undefined;
      const object = await deps.repository.find(storeId, mediaId);
      if (object === undefined) return undefined;
      const width = object.kind === 'image' && object.width !== undefined && object.height !== undefined ? variantWidth({ width: object.width, height: object.height }, size) : undefined;
      if (width !== undefined) {
        const copy = await variants.get({ storeId, sha256: object.sha256, contentType: object.contentType, width, original: () => deps.blobs.get(object.storageKey) });
        return copy === undefined ? undefined : { object, ...copy, etag: `"${object.sha256}-${width}"` };
      }
      const file = await deps.blobs.stream(object.storageKey);
      return file === undefined ? undefined : { object, ...file, etag: `"${object.sha256}"` };
    },
  };
}
