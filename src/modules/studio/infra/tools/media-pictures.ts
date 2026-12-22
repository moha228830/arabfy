// Where a picture made for a product is kept (spec 12.5): the store's own media library, through the media module's
// upload, as the job. The upload judges the bytes again (a picture is decoded and re-encoded, a name or a type that
// disagrees with the bytes is refused), so what the catalog attaches is what the library holds.
import type { MediaService } from '../../../media/index.ts';
import { aiActorFor, type PictureStore } from '../../application/tools/index.ts';

const EXTENSION: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg' };

export function createMediaPictures(media: Pick<MediaService, 'upload'>): PictureStore {
  return {
    async save(claims, picture) {
      const filename = `product-picture.${EXTENSION[picture.contentType] ?? 'jpg'}`;
      const { media: stored } = await media.upload(aiActorFor(claims), claims.storeId, { bytes: picture.bytes, filename, contentType: picture.contentType });
      return stored.id;
    },
  };
}
