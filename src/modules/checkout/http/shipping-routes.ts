// The merchant's shipping routes (spec 18.7): the methods and bands of a zone, where a zone reaches, the pickup locations with their
// hours, and the delivery slots. Store routes with the settings scope: `read_settings` to look, `write_settings` to change; the use
// case checks the scope again.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { ShippingSetup } from '../application/shipping-setup.ts';

export interface ShippingRoutesDeps {
  readonly checkout: { readonly shipping: ShippingSetup };
}

const READ = { kind: 'store', scope: 'read_settings', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_settings', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/shipping';

const ID = z.string().max(64);
const MINOR = z.string().max(20);
const ZONE = z.object({ zoneId: ID });
const METHOD = z.object({ zoneId: ID, methodId: ID });
const AREA = z.object({ zoneId: ID, areaId: ID });
const LOCATION = z.object({ locationId: ID });
const SLOT = z.object({ slotId: ID });
const SLOTS_QUERY = z.object({ from: z.string().max(10).optional() });

const METHOD_BODY = z.strictObject({
  nameAr: z.string().max(200).optional(),
  nameEn: z.string().max(200).optional(),
  kind: z.string().max(20),
  feeMinor: MINOR.nullable().optional(),
  freeThresholdMinor: MINOR.nullable().optional(),
  bands: z.array(z.strictObject({ upTo: MINOR.nullable().optional(), feeMinor: MINOR })).max(50).optional(),
  active: z.boolean().optional(),
  position: z.number().int().optional(),
});
const AREA_BODY = z.strictObject({ country: z.string().max(2), region: z.string().max(100).optional(), city: z.string().max(100).optional() });
const HOURS = z.strictObject({ weekday: z.number().int(), opens: z.string().max(5), closes: z.string().max(5) });
const LOCATION_BODY = z.strictObject({
  nameAr: z.string().max(200).optional(),
  nameEn: z.string().max(200).optional(),
  address: z.string().max(400).optional(),
  phone: z.string().max(40).optional(),
  active: z.boolean().optional(),
  hours: z.array(HOURS).max(7).optional(),
});
const SLOT_BODY = z.strictObject({
  kind: z.string().max(20),
  locationId: ID.nullable().optional(),
  date: z.string().max(10),
  days: z.number().int().optional(),
  starts: z.string().max(5),
  ends: z.string().max(5),
  capacity: z.number().int(),
});
const SLOT_PATCH = z.strictObject({ capacity: z.number().int().optional(), active: z.boolean().optional() });

export function shippingRoutes({ checkout }: ShippingRoutesDeps): RoutePlugin {
  const s = checkout.shipping;
  return (routes: RouteScope) => {
    routes.get(`${BASE}/zones/:zoneId/methods`, READ, ({ actor, request }) => s.listMethods(actor, parseInput(ZONE, request.params).zoneId));
    routes.post(`${BASE}/zones/:zoneId/methods`, WRITE, async ({ actor, request, reply }) =>
      reply.code(201).send(await s.createMethod(actor, parseInput(ZONE, request.params).zoneId, parseInput(METHOD_BODY, request.body))),
    );
    routes.put(`${BASE}/zones/:zoneId/methods/:methodId`, WRITE, ({ actor, request }) => {
      const { zoneId, methodId } = parseInput(METHOD, request.params);
      return s.updateMethod(actor, zoneId, methodId, parseInput(METHOD_BODY, request.body));
    });
    routes.delete(`${BASE}/zones/:zoneId/methods/:methodId`, WRITE, async ({ actor, request }) => {
      await s.deleteMethod(actor, parseInput(METHOD, request.params).methodId);
    });

    routes.get(`${BASE}/zones/:zoneId/areas`, READ, ({ actor, request }) => s.listAreas(actor, parseInput(ZONE, request.params).zoneId));
    routes.post(`${BASE}/zones/:zoneId/areas`, WRITE, async ({ actor, request, reply }) =>
      reply.code(201).send(await s.addArea(actor, parseInput(ZONE, request.params).zoneId, parseInput(AREA_BODY, request.body))),
    );
    routes.delete(`${BASE}/zones/:zoneId/areas/:areaId`, WRITE, async ({ actor, request }) => {
      await s.removeArea(actor, parseInput(AREA, request.params).areaId);
    });

    routes.get(`${BASE}/pickup`, READ, ({ actor }) => s.listLocations(actor));
    routes.post(`${BASE}/pickup`, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await s.createLocation(actor, parseInput(LOCATION_BODY, request.body))));
    routes.put(`${BASE}/pickup/:locationId`, WRITE, ({ actor, request }) => s.updateLocation(actor, parseInput(LOCATION, request.params).locationId, parseInput(LOCATION_BODY, request.body)));
    routes.delete(`${BASE}/pickup/:locationId`, WRITE, async ({ actor, request }) => {
      await s.deleteLocation(actor, parseInput(LOCATION, request.params).locationId);
    });

    routes.get(`${BASE}/slots`, READ, ({ actor, request }) => s.listSlots(actor, parseInput(SLOTS_QUERY, request.query).from));
    routes.post(`${BASE}/slots`, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await s.createSlots(actor, parseInput(SLOT_BODY, request.body))));
    routes.patch(`${BASE}/slots/:slotId`, WRITE, async ({ actor, request }) => {
      await s.updateSlot(actor, parseInput(SLOT, request.params).slotId, parseInput(SLOT_PATCH, request.body));
    });
  };
}
