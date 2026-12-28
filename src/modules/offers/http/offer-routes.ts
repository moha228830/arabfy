// The merchant's offer routes (spec 18.15): offers with what each version did, write, start, pause and remove.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { OffersService } from '../application/service.ts';

const READ = { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/marketing/offers';
const PARAMS = z.object({ offerId: z.string().max(64) });
const VERSION = z.strictObject({ productId: z.string().max(64), variantId: z.string().max(64).nullish(), percent: z.number(), headlineAr: z.string().max(200).optional(), headlineEn: z.string().max(200).optional() });
const BODY = z.strictObject({
  name: z.string().max(200),
  trigger: z.strictObject({ kind: z.enum(['any', 'product', 'category']), id: z.string().max(64).nullish() }),
  startsAt: z.iso.datetime({ offset: true }).nullish(),
  endsAt: z.iso.datetime({ offset: true }).nullish(),
  splitPercent: z.number().int().optional(),
  versions: z.array(VERSION).max(2),
});

const id = (params: unknown): string => parseInput(PARAMS, params).offerId;

export function offerRoutes({ offers }: { readonly offers: OffersService }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(BASE, READ, async ({ actor }) => ({ items: await offers.list(actor) }));
    routes.post(BASE, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await offers.create(actor, parseInput(BODY, request.body))));
    routes.put(`${BASE}/:offerId`, WRITE, async ({ actor, request }) => {
      await offers.update(actor, id(request.params), parseInput(BODY, request.body));
    });
    routes.delete(`${BASE}/:offerId`, WRITE, async ({ actor, request }) => {
      await offers.remove(actor, id(request.params));
    });
    routes.post(`${BASE}/:offerId/activate`, WRITE, async ({ actor, request }) => {
      await offers.activate(actor, id(request.params));
    });
    routes.post(`${BASE}/:offerId/pause`, WRITE, async ({ actor, request }) => {
      await offers.pause(actor, id(request.params));
    });
  };
}
