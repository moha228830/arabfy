// The public address of a stored file (spec 4.2): on media.<stores domain>, from
// the one URL config. This is what a product's image `src` and a theme's
// `image_url` hold for a merchant's upload.
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import { mediaOrigin } from '../../../kernel/http/urls.ts';
import { mediaPath, type MediaObject } from '../domain/media.ts';

export function mediaUrl(urls: UrlConfig, storeId: string, object: Pick<MediaObject, 'id' | 'contentType'>): string {
  return `${mediaOrigin(urls)}${mediaPath(storeId, object)}`;
}
