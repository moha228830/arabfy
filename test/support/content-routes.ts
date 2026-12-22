// The content module's route plugin with test doubles for its use cases, for the
// generated route tests (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3). The doubles answer a
// fixed value and never touch a database: what the routes do with the real use
// cases is asked over HTTP in test/content/*.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { contentRoutes, type ContentApi } from '../../src/modules/content/http/content-routes.ts';
import type { EntryView, TypeView } from '../../src/modules/content/index.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const TYPE: TypeView = { handle: 'double', nameAr: '', nameEn: 'double', fields: [], entryCount: 0, createdAt: WHEN };
const ENTRY: EntryView = { id: ID, type: 'double', status: 'draft', position: 0, values: {}, createdAt: WHEN, updatedAt: WHEN };

const CONTENT_DOUBLE: ContentApi = {
  listTypes: () => Promise.resolve([TYPE]),
  getType: () => Promise.resolve(TYPE),
  createType: () => Promise.resolve(TYPE),
  updateType: () => Promise.resolve(TYPE),
  deleteType: () => Promise.resolve(),
  listAiDraftPages: () => Promise.resolve([]),
  describeForm: () => Promise.resolve({ handle: 'double', name: { ar: '', en: 'double' }, fields: [] }),
  listEntries: () => Promise.resolve({ items: [ENTRY], page: 1, pageSize: 50, total: 1 }),
  getEntry: () => Promise.resolve(ENTRY),
  createEntry: () => Promise.resolve(ENTRY),
  updateEntry: () => Promise.resolve(ENTRY),
  deleteEntry: () => Promise.resolve(),
  listSubmissions: () => Promise.resolve({ items: [], page: 1, pageSize: 50, total: 0 }),
  deleteSubmission: () => Promise.resolve(),
};

export const CONTENT_ROUTE_PLUGINS: readonly RoutePlugin[] = [contentRoutes({ content: CONTENT_DOUBLE })];
