// The media routes of the panel (spec 17, SEC-4): upload, list, delete.
//
// Scopes. The spec names no scope for files, so they follow what they are for:
//   POST   .../media        write_products  a product's pictures (the staff `catalog` group)
//   POST   .../theme-media  write_themes    a logo or a font for the theme (the `theme` group, an AI job)
//   GET    .../media        read_products   every group that can see products, the theme group among them
//   DELETE .../media/:id    write_products  a themes writer may add a logo but not remove a product's picture
// A route holds one scope, so the theme upload is a route of its own with the same use case.
//
// An upload is the file as the body (`Content-Type` the file's own type or
// octet-stream) and its name in `X-Filename`, URL encoded. The name is read for
// its extension only: it is not stored and never becomes a path.
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { MediaService } from '../application/service.ts';
import { mediaUrl } from '../application/url.ts';
import { MAX_IMAGE_BYTES, type MediaObject } from '../application/public.ts';

export type MediaApi = Pick<MediaService, 'upload' | 'list' | 'remove'>;

export interface MediaRoutesDeps {
  readonly media: MediaApi;
  readonly urls: UrlConfig;
}

const NAME_MAX = 255;
const ID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
const QUERY = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).optional(), after: ID.optional() });
const PARAMS = z.object({ mediaId: z.string().max(64) });

/** The name from the header, decoded; refused when it is missing, malformed, too long or holds a control character. */
function filenameOf(header: string | string[] | undefined): string {
  const raw = typeof header === 'string' ? header : undefined;
  let name: string | undefined;
  try {
    name = raw === undefined ? undefined : decodeURIComponent(raw);
  } catch {
    name = undefined;
  }
  if (name === undefined || name === '' || name.length > NAME_MAX || /\p{Cc}/u.test(name)) throw new AppError('invalid', 'media.filename_invalid');
  return name;
}

function view(urls: UrlConfig, storeId: string, media: MediaObject): Record<string, unknown> {
  return {
    id: media.id,
    kind: media.kind,
    contentType: media.contentType,
    byteSize: media.byteSize,
    width: media.width ?? null,
    height: media.height ?? null,
    sha256: media.sha256,
    url: mediaUrl(urls, storeId, media),
    createdAt: media.createdAt.toISOString(),
  };
}

export function mediaRoutes({ media, urls }: MediaRoutesDeps): RoutePlugin {
  return (routes) => {
    const upload = (scope: 'write_products' | 'write_themes', path: string): void => {
      routes.post(
        path,
        { kind: 'store', scope, storeParam: 'storeId' },
        async ({ actor, request, reply }) => {
          const body: unknown = request.body;
          if (!Buffer.isBuffer(body)) throw new AppError('invalid', 'request.invalid');
          const filename = filenameOf(request.headers['x-filename']);
          const contentType = request.headers['content-type'];
          const result = await media.upload(actor, actor.storeId, { bytes: new Uint8Array(body), filename, ...(contentType === undefined ? {} : { contentType }) });
          return reply.code(result.created ? 201 : 200).send(view(urls, actor.storeId, result.media));
        },
        { bodyLimit: MAX_IMAGE_BYTES },
      );
    };
    upload('write_products', '/v1/stores/:storeId/media');
    upload('write_themes', '/v1/stores/:storeId/theme-media');

    routes.get('/v1/stores/:storeId/media', { kind: 'store', scope: 'read_products', storeParam: 'storeId' }, async ({ actor, request }) => {
      const query = parseInput(QUERY, request.query);
      const page = await media.list(actor, actor.storeId, { ...(query.limit === undefined ? {} : { limit: query.limit }), ...(query.after === undefined ? {} : { after: query.after }) });
      return { items: page.items.map((m) => view(urls, actor.storeId, m)), ...(page.next === undefined ? {} : { next: page.next }) };
    });

    routes.delete('/v1/stores/:storeId/media/:mediaId', { kind: 'store', scope: 'write_products', storeParam: 'storeId' }, async ({ actor, request }) => {
      await media.remove(actor, actor.storeId, parseInput(PARAMS, request.params).mediaId);
    });
  };
}
