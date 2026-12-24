// What the media use cases need from the outside (spec 4.1, 5.3): where the
// rows are kept and where the bytes are. Declared here, implemented in infra.
import type { Readable } from 'node:stream';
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

/** A kept file as it is read: its size is known before the first byte, so a reply can say it and send the file as it flows. */
export interface StoredStream {
  readonly stream: Readable;
  readonly size: number;
}

/**
 * The bytes. A key is `<store id>/<sha256>`; an adapter refuses any other shape. The store may be a disk or a bucket
 * that several program instances share, so nothing here assumes the file is local.
 */
export interface BlobStore {
  /** Idempotent: the same key always holds the same bytes. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** The whole file in memory: for work that needs every byte (a resize, a hash). A reply uses `stream`. */
  get(key: string): Promise<Uint8Array | undefined>;
  stream(key: string): Promise<StoredStream | undefined>;
  delete(key: string): Promise<void>;
  /** Removes every file of one store; none is left, and a store with none is not an error. */
  deletePrefix(storeId: string): Promise<void>;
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
  stream(key: DerivativeKey): Promise<StoredStream | undefined>;
  put(key: DerivativeKey, bytes: Uint8Array): Promise<void>;
  /** Removes every copy of one picture of one store. */
  discard(storeId: string, sha256: string): Promise<void>;
  /** Removes every copy of every picture of one store. */
  deletePrefix(storeId: string): Promise<void>;
}

/** The S3 service files are kept in (Cloudflare R2 in production, MinIO in development). The key pair never reaches a log. */
export interface S3Settings {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** True for MinIO (the bucket in the path); R2 answers either way. */
  readonly forcePathStyle: boolean;
}
