// The routes of the product list's bulk work (spec 9.1): change many products at once, and import a CSV (a dry run
// or the real thing). Both are `write_products` store routes, so staff need the catalog group and a store that is not
// the caller's is 404 before the handler runs (TEN-4). The file travels as text inside the JSON body, limited to the
// size the import reads.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import { BULK_MAX_IDS } from '../application/bulk.ts';
import type { CatalogService } from '../application/service.ts';
import { IMPORT_MAX_BYTES } from '../application/import.ts';

export type BulkApi = Pick<CatalogService, 'bulkUpdate' | 'importProducts'>;

export interface BulkRoutesDeps {
  readonly catalog: BulkApi;
}

const ACTION = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status'), status: z.string().max(20) }),
  z.strictObject({ kind: z.literal('price'), percent: z.string().max(12) }),
]);
const BULK = z.strictObject({ ids: z.array(z.string().max(64)).max(BULK_MAX_IDS + 1), action: ACTION });
const IMPORT = z.strictObject({ csv: z.string().max(IMPORT_MAX_BYTES + 1), apply: z.boolean() });

const WRITE = { kind: 'store', scope: 'write_products', storeParam: 'storeId' } as const;

export function bulkRoutes({ catalog }: BulkRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.post('/v1/stores/:storeId/catalog/products/bulk', WRITE, ({ actor, request }) => catalog.bulkUpdate(actor, parseInput(BULK, request.body)));
    routes.post('/v1/stores/:storeId/catalog/products/import', WRITE, ({ actor, request }) => catalog.importProducts(actor, parseInput(IMPORT, request.body)));
  };
}
