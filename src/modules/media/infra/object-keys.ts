// The names of the files of the media stores, shared by the disk and the S3 adapters so both accept exactly
// the same keys: a name is made only from a store id, a hash, a width of the allow-list and the extension of a
// type, each checked against its exact shape, so nothing a caller typed becomes a path or a bucket key.
import { AppError } from '../../../kernel/errors.ts';
import { canonicalExtension } from '../domain/media.ts';
import { VARIANT_WIDTHS } from '../domain/sizes.ts';
import type { DerivativeKey } from '../application/ports.ts';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const BLOB_KEY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{64})$/u;

/** The store id and the hash of a blob key; any other text is refused. */
export function parseBlobKey(key: string): { readonly storeId: string; readonly sha256: string } {
  const match = BLOB_KEY.exec(key);
  if (match === null) throw new AppError('internal', 'media.blob_key_invalid');
  return { storeId: match[1] ?? '', sha256: match[2] ?? '' };
}

export function blobStoreId(storeId: string): string {
  if (!ID.test(storeId)) throw new AppError('internal', 'media.blob_key_invalid');
  return storeId;
}

/** `<store id>/<sha256>`: the folder of the copies of one picture. */
export function derivativeFolder(storeId: string, sha256: string): string {
  if (!ID.test(storeId) || !HASH.test(sha256)) throw new AppError('internal', 'media.derivative_key_invalid');
  return `${storeId}/${sha256}`;
}

/** `<store id>/<sha256>/<width>.<ext>`: one copy. */
export function derivativeName(key: DerivativeKey): string {
  const extension = canonicalExtension(key.contentType);
  if (!VARIANT_WIDTHS.some((step) => step === key.width) || extension === '' || key.contentType === 'font/woff2') throw new AppError('internal', 'media.derivative_key_invalid');
  return `${derivativeFolder(key.storeId, key.sha256)}/${key.width}.${extension}`;
}

export function derivativeStoreId(storeId: string): string {
  if (!ID.test(storeId)) throw new AppError('internal', 'media.derivative_key_invalid');
  return storeId;
}
