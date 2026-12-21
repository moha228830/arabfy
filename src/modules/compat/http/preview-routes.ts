// The picture on a ready theme's card (audit item 20): `/example-previews/<id>/<version>/shot-<ar|en>.webp`, the address the
// page builds from `exampleId` and `version` when the catalogue says `hasPreview` (apps/web `exampleShotUrl`). The files are
// made by tools/themes/make-previews.ts and kept in `themes/_previews/<id>/`; the list of them is read at start and each is
// its own route, so no request can name a file that is not on it. The frame the page opens for «معاينة» is the same picture
// on a plain page, because a starter has no live preview of its own.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';

export interface StarterPreviewOptions {
  /** The folder with one subfolder per starter id. */
  readonly dir: string;
  readonly ids: readonly string[];
}

const LANGUAGES = ['ar', 'en'] as const;
const WEEK = 'public, max-age=604800';
const FRAME_POLICY = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

async function readOptional(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function framePage(id: string, version: string, language: 'ar' | 'en'): string {
  return `<!doctype html>
<html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<style>html,body{margin:0;background:#f6f4f0}img{display:block;width:100%;height:auto}</style></head>
<body><img src="/example-previews/${id}/${version}/shot-${language}.webp" alt=""></body></html>
`;
}

export function starterPreviews(options: StarterPreviewOptions): RoutePlugin {
  return async (routes) => {
    for (const id of options.ids) {
      for (const language of LANGUAGES) {
        const bytes = await readOptional(join(options.dir, id, `shot-${language}.webp`));
        if (bytes === undefined) continue;
        // The version in the address is the card's own; the picture is the same for any of them.
        routes.get(`/example-previews/${id}/:version/shot-${language}.webp`, { kind: 'public' }, ({ reply }) =>
          reply.header('cache-control', WEEK).header('x-content-type-options', 'nosniff').type('image/webp').send(bytes),
        );
      }
      routes.get(`/example-previews/${id}/:version/`, { kind: 'public' }, ({ request, reply }) => {
        const params: unknown = request.params;
        const raw = typeof params === 'object' && params !== null ? Reflect.get(params, 'version') : undefined;
        const version = typeof raw === 'string' && /^[0-9]{1,6}$/u.test(raw) ? raw : '1';
        const query: unknown = request.query;
        const lang = typeof query === 'object' && query !== null && Reflect.get(query, 'lang') === 'en' ? 'en' : 'ar';
        return reply
          .header('content-security-policy', FRAME_POLICY)
          .header('cache-control', 'no-cache')
          .header('referrer-policy', 'no-referrer')
          .type('text/html; charset=utf-8')
          .send(framePage(id, version, lang));
      });
    }
  };
}
