// What the media use cases need from the outside (spec 4.1, 5.3): where the
// rows are kept and where the bytes are. Declared here, implemented in infra.
import type { MediaObject, MediaType } from '../domain/media.ts';

export interface MediaPageQuery {
  /** Newest first; the id of the last row of the previous page. */
  readonly after?: string;
  readonly limit: number;
}

export interface MediaRepository {
  /**
   * Keeps the row, or answers the row the store already has for the same bytes
   * ((store, sha256) is unique): an upload is idempotent.
   */
  insert(storeId: string, object: MediaObject): Promise<{ readonly object: MediaObject; readonly created: boolean }>;
  list(storeId: string, query: MediaPageQuery): Promise<readonly MediaObject[]>;
  find(storeId: string, id: string): Promise<MediaObject | undefined>;
  /** Deletes and answers the row that was there, or undefined. */
  remove(storeId: string, id: string): Promise<MediaObject | undefined>;
}

/** The bytes. A key is `<store id>/<sha256>`; an adapter refuses any other shape. */
export interface BlobStore {
  /** Idempotent: the same key always holds the same bytes. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
}

/** Why a picture cannot be kept after it was read (the header rules of the domain have already passed). */
export type CleanRefusal = 'media.unreadable' | 'media.too_many_pixels' | 'media.animated_refused';

/** A picture as it is kept: re-encoded, upright, with no metadata but an sRGB profile. */
export interface CleanImage {
  readonly bytes: Uint8Array;
  readonly contentType: MediaType;
  readonly width: number;
  readonly height: number;
}

export type CleanResult = { readonly ok: true; readonly image: CleanImage } | { readonly ok: false; readonly code: CleanRefusal };

/** The image library, behind a port: nothing outside infra names it. */
export interface ImageProcessor {
  /**
   * Decodes a raster picture and writes it again in the same format family:
   * turned upright by its EXIF orientation, with every piece of metadata
   * dropped and an sRGB profile. Refuses what cannot be decoded, what is
   * larger than the pixel limit, and an animation.
   */
  clean(bytes: Uint8Array, contentType: MediaType): Promise<CleanResult>;
  /** A copy `width` pixels wide (never wider than the picture), in the same format. */
  resize(bytes: Uint8Array, contentType: MediaType, width: number): Promise<Uint8Array>;
}

/** A copy of a picture: of which original (by store and hash), how wide, in what format. */
export interface DerivativeKey {
  readonly storeId: string;
  readonly sha256: string;
  readonly width: number;
  readonly contentType: MediaType;
}

/** Where the copies are kept, so each is made once. A lost copy is only made again. */
export interface DerivativeStore {
  get(key: DerivativeKey): Promise<Uint8Array | undefined>;
  put(key: DerivativeKey, bytes: Uint8Array): Promise<void>;
  /** Removes every copy of one picture of one store. */
  discard(storeId: string, sha256: string): Promise<void>;
}
