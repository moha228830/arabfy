// The copies of pictures on a local directory, next to the blob store's and
// built the same way: a path is made only from a store id, a hash, a width of
// the allow-list and the extension of a type, each checked against its exact
// shape, so nothing a caller typed becomes a file name. A copy lives at
// <root>/<store id>/<sha256 of the original>/<width>.<ext>, is written whole to
// a temporary name and renamed into place, and is never opened through a link.
// Keeping the copies of one picture in one folder makes deleting them one call.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../../../kernel/errors.ts';
import type { DerivativeKey, DerivativeStore } from '../application/ports.ts';
import { canonicalExtension } from '../domain/media.ts';
import { VARIANT_WIDTHS } from '../domain/sizes.ts';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const isWidth = (width: number): boolean => VARIANT_WIDTHS.some((step) => step === width);

function folderOf(root: string, storeId: string, sha256: string): string {
  if (!ID.test(storeId) || !HASH.test(sha256)) throw new AppError('internal', 'media.derivative_key_invalid');
  return join(root, storeId, sha256);
}

function locate(root: string, key: DerivativeKey): { readonly folder: string; readonly file: string } {
  const extension = canonicalExtension(key.contentType);
  if (!isWidth(key.width) || extension === '' || key.contentType === 'font/woff2') throw new AppError('internal', 'media.derivative_key_invalid');
  const folder = folderOf(root, key.storeId, key.sha256);
  return { folder, file: join(folder, `${key.width}.${extension}`) };
}

const isMissing = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ELOOP');

export function createDiskDerivatives(root: string): DerivativeStore {
  return {
    async put(key, bytes) {
      const { folder, file } = locate(root, key);
      await mkdir(folder, { recursive: true });
      const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o640);
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      try {
        await rename(temporary, file);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    },

    async get(key) {
      const { file } = locate(root, key);
      try {
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          return new Uint8Array(await handle.readFile());
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    },

    async discard(storeId, sha256) {
      await rm(folderOf(root, storeId, sha256), { recursive: true, force: true });
    },
  };
}
