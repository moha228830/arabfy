// The content routes of the panel (spec 9.4, 9.5, CNT-1): define a type, ask
// for the form that edits it, and keep its entries and the messages the store's
// forms received. All are store routes: another store's is a 404 before the
// handler runs (TEN-4), and each use case checks its scope again.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { ContentService } from '../application/service.ts';

/** What the routes use of the content module. */
// The merchant routes use the merchant use cases; pages and the job-draft review are the AI tools' alone.
export type ContentApi = Omit<ContentService, 'getPage' | 'createPage' | 'updatePage' | 'reviewJobDrafts' | 'dropJobDrafts'>;

export interface ContentRoutesDeps {
  readonly content: ContentApi;
}

const READ = { kind: 'store', scope: 'read_content', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_content', storeParam: 'storeId' } as const;

const BASE = '/v1/stores/:storeId/content';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const HANDLE = z.object({ handle: z.string().max(63) });
const ENTRY = z.object({ handle: z.string().max(63), entryId: z.string().regex(UUID) });
const SUBMISSION = z.object({ submissionId: z.string().regex(UUID) });

const NAME = z.string().max(100);
const FIELD = z.strictObject({
  key: z.string().max(40),
  type: z.string().max(20),
  itemType: z.string().max(20).optional(),
  refType: z.string().max(63).optional(),
  labelAr: NAME.default(''),
  labelEn: NAME.default(''),
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
});
const TYPE_BODY = { nameAr: NAME.default(''), nameEn: NAME.default(''), fields: z.array(FIELD).max(40) };
const CREATE_TYPE = z.strictObject({ handle: z.string().max(63), ...TYPE_BODY });
const UPDATE_TYPE = z.strictObject(TYPE_BODY);

const ENTRY_BODY = z.strictObject({
  values: z.record(z.string().max(40), z.unknown()),
  status: z.string().max(20).optional(),
  position: z.number().optional(),
});

const PAGING = { page: z.coerce.number().int().min(1).max(100_000).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional() };
const ENTRY_QUERY = z.object({ status: z.string().max(20).optional(), ...PAGING });
const PAGE_QUERY = z.object(PAGING);

export function contentRoutes({ content }: ContentRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/types`, READ, ({ actor }) => content.listTypes(actor));
    routes.post(`${BASE}/types`, WRITE, async ({ actor, request, reply }) => {
      const created = await content.createType(actor, parseInput(CREATE_TYPE, request.body));
      return reply.code(201).send(created);
    });
    routes.get(`${BASE}/types/:handle`, READ, ({ actor, request }) => content.getType(actor, parseInput(HANDLE, request.params).handle));
    routes.put(`${BASE}/types/:handle`, WRITE, ({ actor, request }) =>
      content.updateType(actor, parseInput(HANDLE, request.params).handle, parseInput(UPDATE_TYPE, request.body)),
    );
    routes.delete(`${BASE}/types/:handle`, WRITE, async ({ actor, request }) => {
      await content.deleteType(actor, parseInput(HANDLE, request.params).handle);
    });
    // The form the panel draws to edit this type's entries: labels, widgets and validation, from the type alone.
    routes.get(`${BASE}/types/:handle/form`, READ, ({ actor, request }) => content.describeForm(actor, parseInput(HANDLE, request.params).handle));

    routes.get(`${BASE}/types/:handle/entries`, READ, ({ actor, request }) =>
      content.listEntries(actor, parseInput(HANDLE, request.params).handle, parseInput(ENTRY_QUERY, request.query)),
    );
    routes.post(`${BASE}/types/:handle/entries`, WRITE, async ({ actor, request, reply }) => {
      const created = await content.createEntry(actor, parseInput(HANDLE, request.params).handle, parseInput(ENTRY_BODY, request.body));
      return reply.code(201).send(created);
    });
    routes.get(`${BASE}/types/:handle/entries/:entryId`, READ, ({ actor, request }) => {
      const { handle, entryId } = parseInput(ENTRY, request.params);
      return content.getEntry(actor, handle, entryId);
    });
    routes.put(`${BASE}/types/:handle/entries/:entryId`, WRITE, ({ actor, request }) => {
      const { handle, entryId } = parseInput(ENTRY, request.params);
      return content.updateEntry(actor, handle, entryId, parseInput(ENTRY_BODY, request.body));
    });
    routes.delete(`${BASE}/types/:handle/entries/:entryId`, WRITE, async ({ actor, request }) => {
      const { handle, entryId } = parseInput(ENTRY, request.params);
      await content.deleteEntry(actor, handle, entryId);
    });

    routes.get(`${BASE}/form-submissions`, READ, ({ actor, request }) => content.listSubmissions(actor, parseInput(PAGE_QUERY, request.query)));
    routes.delete(`${BASE}/form-submissions/:submissionId`, WRITE, async ({ actor, request }) => {
      await content.deleteSubmission(actor, parseInput(SUBMISSION, request.params).submissionId);
    });
  };
}
