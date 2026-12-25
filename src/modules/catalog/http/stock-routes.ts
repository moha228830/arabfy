// The stock routes of the panel (spec 9.2, PLT-7): locations, the count of a
// variant at each, and the two moves an order makes. The scopes are the
// inventory ones, so a staff group that edits products without stock can read
// no more than the reads it was given.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { CatalogService } from '../application/service.ts';

/** What the stock routes use of the catalog module. */
export type StockApi = Pick<CatalogService, 'listLocations' | 'getStock' | 'setStock' | 'adjustStock' | 'untrackStock' | 'reserveStock' | 'releaseStock'>;

const ID = z.string().max(64);
const VARIANT_PARAMS = z.object({ variantId: ID });
const ORDER_PARAMS = z.object({ orderId: ID });
const LEVEL = z.strictObject({ locationId: ID.optional(), available: z.number(), lowThreshold: z.number().optional() });
const ADJUST = z.strictObject({ locationId: ID.optional(), delta: z.number(), expectedVersion: z.number() });
const RESERVE = z.strictObject({
  orderId: ID,
  locationId: ID.optional(),
  lines: z.array(z.strictObject({ variantId: ID, quantity: z.number() })).max(100),
});

const READ = { kind: 'store', scope: 'read_inventory', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_inventory', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/inventory';

export function stockRoutes({ catalog }: { readonly catalog: StockApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/locations`, READ, ({ actor }) => catalog.listLocations(actor));
    routes.get(`${BASE}/variants/:variantId`, READ, ({ actor, request }) => catalog.getStock(actor, parseInput(VARIANT_PARAMS, request.params).variantId));
    routes.put(`${BASE}/variants/:variantId/levels`, WRITE, ({ actor, request }) => {
      const { variantId } = parseInput(VARIANT_PARAMS, request.params);
      const { locationId, available, lowThreshold } = parseInput(LEVEL, request.body);
      return catalog.setStock(actor, {
        variantId,
        available,
        ...(locationId === undefined ? {} : { locationId }),
        ...(lowThreshold === undefined ? {} : { lowThreshold }),
      });
    });
    // The panel's way to change a count it has already read: the difference, and the version it saw (409 when it is old).
    routes.post(`${BASE}/variants/:variantId/levels/adjust`, WRITE, ({ actor, request }) => {
      const { variantId } = parseInput(VARIANT_PARAMS, request.params);
      const { locationId, delta, expectedVersion } = parseInput(ADJUST, request.body);
      return catalog.adjustStock(actor, { variantId, delta, expectedVersion, ...(locationId === undefined ? {} : { locationId }) });
    });
    routes.delete(`${BASE}/variants/:variantId/levels`, WRITE, ({ actor, request }) => catalog.untrackStock(actor, parseInput(VARIANT_PARAMS, request.params).variantId));

    routes.post(`${BASE}/reservations`, WRITE, async ({ actor, request, reply }) => {
      const { orderId, locationId, lines } = parseInput(RESERVE, request.body);
      const taken = await catalog.reserveStock(actor, { orderId, lines, ...(locationId === undefined ? {} : { locationId }) });
      return reply.code(201).send({ lines: taken });
    });
    routes.post(`${BASE}/reservations/:orderId/release`, WRITE, async ({ actor, request }) => ({
      lines: await catalog.releaseStock(actor, { orderId: parseInput(ORDER_PARAMS, request.params).orderId }),
    }));
  };
}
