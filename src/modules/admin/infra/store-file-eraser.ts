// The files of a store, on whatever holds them: the originals and the resized copies are each removed by the
// store's id alone (the media stores check its exact shape first, so nothing typed becomes a path or a prefix).
// Used for the disk and for the S3 bucket alike. A store with no files is erased already.
import type { FileEraser } from '../application/ports.ts';

/** What the eraser needs of a media store; the media module's stores have it. */
export interface StoreFiles {
  deletePrefix(storeId: string): Promise<void>;
}

export function createStoreFileEraser(stores: { readonly blobs: StoreFiles; readonly derivatives: StoreFiles }): FileEraser {
  return {
    async eraseStoreFiles(storeId) {
      await stores.blobs.deletePrefix(storeId);
      await stores.derivatives.deletePrefix(storeId);
    },
  };
}
