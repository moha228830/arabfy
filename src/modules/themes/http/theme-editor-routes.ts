// The theme editor's routes (spec 13.4, 11.4.1), all under `/v1/stores/:storeId/theme-editor`:
//   GET     ..                 read_themes   the head, its pages, sections and settings
//   POST    ../uploads         write_themes  a picture, as the raw bytes with its name in `X-Filename`
//   POST    ../preview         read_themes   a preview address for a version of the store
//   PUT     ../draft           write_themes  an edit that started from `base`, saved as the working draft
//   DELETE  ../draft           write_themes  discard the working draft
//   POST    ../publish         write_themes  publish the working draft's head, with the AI's draft products and pages the merchant approved
//   GET     ../history         read_themes   every version of the store with who made it and how
//   POST    ../restore         write_themes  a new working draft copied from an old version, on top of `base`; never publishes
//   GET     ../presets         read_themes   the presets the base theme ships, for the picker
//   POST    ../preset          write_themes  a preset as a new working draft on top of `base` (two files); never publishes
//   GET     ../changes         read_themes   what publishing the working draft would change, and the AI's drafts to approve with it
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
/** A page's handle as the content module accepts it (it may be Arabic): no space, slash, query mark, hash or percent. */
const HANDLE = z.string().min(1).max(200).regex(/^[^\s/?#%]+$/u);
const PUBLISH = z.strictObject({ versionId: UUID, approve: z.strictObject({ products: z.array(UUID).max(200), pages: z.array(HANDLE).max(200) }).optional() });
const RESTORE = z.strictObject({ versionId: UUID, base: UUID });
const PRESET = z.strictObject({ preset: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/u), base: UUID });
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
    routes.post(`${BASE}/publish`, WRITE, ({ actor, request }) => editor.publish(actor, parseInput(PUBLISH, request.body)));
    routes.get(`${BASE}/history`, READ, ({ actor }) => editor.history(actor));
    routes.post(`${BASE}/restore`, WRITE, ({ actor, request }) => editor.restore(actor, parseInput(RESTORE, request.body)));
    routes.get(`${BASE}/presets`, READ, ({ actor }) => ({ presets: editor.presets(actor) }));
    routes.post(`${BASE}/preset`, WRITE, ({ actor, request }) => editor.applyPreset(actor, parseInput(PRESET, request.body)));
    routes.get(`${BASE}/changes`, READ, ({ actor }) => editor.changes(actor));
  };
}
