// What a stored media object is, and the one place its public path is made
// (spec 4.2: media.<stores domain>, no cookies). The path names the store and
// the object: nothing the user typed.

export type MediaKind = 'image' | 'font';

export const MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'font/woff2'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export function isMediaType(value: string): value is MediaType {
  return (MEDIA_TYPES as readonly string[]).includes(value);
}

/** The extensions a file of each type may carry, and the one the public path uses. */
export const EXTENSIONS: Readonly<Record<MediaType, readonly string[]>> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/avif': ['avif'],
  'font/woff2': ['woff2'],
};

export function canonicalExtension(type: MediaType): string {
  return EXTENSIONS[type][0] ?? '';
}

export interface MediaObject {
  readonly id: string;
  readonly kind: MediaKind;
  readonly contentType: MediaType;
  readonly byteSize: number;
  /** Images only. */
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly sha256: string;
  /** Where the blob store keeps the bytes: never shown, never built from user input. */
  readonly storageKey: string;
  readonly createdAt: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const isId = (value: string): boolean => UUID.test(value);

/** `/<store id>/<object id>.<ext>`, relative to the media host. */
export function mediaPath(storeId: string, object: Pick<MediaObject, 'id' | 'contentType'>): string {
  return `/${storeId}/${object.id}.${canonicalExtension(object.contentType)}`;
}

/** The blob store key of a store's bytes: the content hash under the store, so one store never reaches another's file. */
export function storageKeyOf(storeId: string, sha256: string): string {
  return `${storeId}/${sha256}`;
}
