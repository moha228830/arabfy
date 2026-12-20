// The files of a store on the local disk: its pictures and fonts (the blob store keeps them in a
// folder named by the store id) and the resized copies (the same name in a folder of their own).
// Both folders are named from the id alone, checked against its exact shape first, so nothing typed
// becomes a path. A folder that is not there is a store erased already.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../../../kernel/errors.ts';
import type { FileEraser } from '../application/ports.ts';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export interface DiskFileEraserOptions {
  /** Where the blob store keeps the originals (`<root>/<store id>/<sha256>`). */
  readonly blobRoot: string;
  /** Where the resized copies are kept (`<root>/<store id>/<sha256>/<width>.<ext>`). */
  readonly derivativeRoot: string;
}

export function createDiskFileEraser(options: DiskFileEraserOptions): FileEraser {
  return {
    async eraseStoreFiles(storeId) {
      if (!ID.test(storeId)) throw new AppError('internal', 'admin.store_id_invalid');
      // rm on a link removes the link, not what it points at.
      await rm(join(options.blobRoot, storeId), { recursive: true, force: true });
      await rm(join(options.derivativeRoot, storeId), { recursive: true, force: true });
    },
  };
}
