// The theme editor's routes (spec 13.4, 11.4.1), all under `/v1/stores/:storeId/theme-editor`:
//   GET     ..                 read_themes   the head, its pages, sections and settings
//   POST    ../uploads         write_themes  a picture, as the raw bytes with its name in `X-Filename`
//   POST    ../preview         read_themes   a preview address for a version of the store
//   PUT     ../draft           write_themes  an edit that started from `base`, saved as the working draft
//   DELETE  ../draft           write_themes  discard the working draft
//   POST    ../publish         write_themes  publish the working draft's head
// A platform admin holds read scopes only, so it can look and never change. Every non-GET call is written to the audit log by the server.
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import { UPLOAD_BODY_LIMIT, type ThemeEditor } from '../application/theme-editor/service.ts';

export interface ThemeEditorRoutesDeps {
  readonly editor: ThemeEditor;
}

const READ = { kind: 'store', scope: 'read_themes', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_themes', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/theme-editor';
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
const KEY = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/u);
const VALUES = z.record(KEY, z.unknown());
const BLOCK = z.strictObject({ id: KEY, type: KEY, settings: VALUES });
const SECTION = z.strictObject({ id: KEY, type: KEY, disabled: z.boolean().optional(), settings: VALUES, blocks: z.array(BLOCK).max(60).optional() });
const EDIT = z.strictObject({
  pages: z.array(z.strictObject({ template: z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/u), sections: z.array(SECTION).max(60) })).max(20).optional(),
  fixed: z.array(z.strictObject({ id: KEY, settings: VALUES, blocks: z.array(BLOCK).max(60).optional() })).max(20).optional(),
  theme: VALUES.optional(),
});
const DRAFT = z.strictObject({ base: UUID, edit: EDIT });
const VERSION = z.strictObject({ versionId: UUID });
const NAME_MAX = 255;

function filenameOf(header: string | string[] | undefined): string {
  try {
    const name = typeof header === 'string' ? decodeURIComponent(header) : '';
    return name.length <= NAME_MAX && !/\p{Cc}/u.test(name) ? name : '';
  } catch {
    return '';
  }
}

export function themeEditorRoutes({ editor }: ThemeEditorRoutesDeps): RoutePlugin {
  return (routes) => {
    routes.get(BASE, READ, ({ actor }) => editor.state(actor));

    routes.post(
      `${BASE}/uploads`,
      WRITE,
      async ({ actor, request, reply }) => {
        const body: unknown = request.body;
        if (!Buffer.isBuffer(body)) throw new AppError('invalid', 'request.invalid');
        const staged = await editor.stageUpload(actor, { bytes: new Uint8Array(body), filename: filenameOf(request.headers['x-filename']) });
        return reply.code(201).send(staged);
      },
      { bodyLimit: UPLOAD_BODY_LIMIT },
    );

    routes.post(`${BASE}/preview`, READ, async ({ actor, request }) => {
      const { versionId } = parseInput(VERSION, request.body);
      const address = await editor.preview(actor, versionId);
      return { origin: address.origin, expiresAt: address.expiresAt.toISOString() };
    });

    routes.put(`${BASE}/draft`, WRITE, ({ actor, request }) => editor.saveDraft(actor, parseInput(DRAFT, request.body)));
    routes.delete(`${BASE}/draft`, WRITE, async ({ actor }) => {
      await editor.discard(actor);
    });
    routes.post(`${BASE}/publish`, WRITE, ({ actor, request }) => editor.publish(actor, parseInput(VERSION, request.body).versionId));
  };
}
