// The blob store on a local directory (spec 4.1: a file store behind a port).
// A key is exactly `<store id>/<sha256>`; any other text is refused before it is
// near a path, so nothing a user typed becomes a file name. The file lives at
// <root>/<store id>/<sha256>, is written whole to a temporary name and then
// renamed (a reader never sees half a file), and is never opened through a link.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../../../kernel/errors.ts';
import type { BlobStore } from '../application/ports.ts';

const KEY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{64})$/u;

function locate(root: string, key: string): { readonly folder: string; readonly file: string } {
  const match = KEY.exec(key);
  if (match === null) throw new AppError('internal', 'media.blob_key_invalid');
  const folder = join(root, match[1] ?? '');
  return { folder, file: join(folder, match[2] ?? '') };
}

const isMissing = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ELOOP');

export function createDiskBlobStore(root: string): BlobStore {
  return {
    async put(key, bytes) {
      const { folder, file } = locate(root, key);
      await mkdir(folder, { recursive: true });
      // A planted link at the final name is replaced by the rename below, never written through.
      const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o640);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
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

    async delete(key) {
      const { file } = locate(root, key);
      // rm on a link removes the link, not what it points at.
      await rm(file, { force: true });
    },
  };
}
