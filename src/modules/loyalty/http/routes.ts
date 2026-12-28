// The merchant's loyalty routes (spec 18.14): the programme, a customer's points, a manual adjustment, the top balances.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { LoyaltyService } from '../application/service.ts';

const READ = { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/marketing/loyalty';
const ID = z.object({ customerId: z.string().max(64) });
const SETTINGS = z.strictObject({
  enabled: z.boolean(),
  earnRate: z.string().max(12),
  pointValueMinor: z.string().max(12),
  minRedeemPoints: z.string().max(12),
  maxSharePercent: z.number().int(),
  expiryMonths: z.number().int().nullable(),
  welcomePoints: z.string().max(12),
  returnWindowDays: z.number().int(),
});
const ADJUST = z.strictObject({ points: z.string().max(12), reason: z.string().max(400) });

export function loyaltyRoutes({ loyalty }: { readonly loyalty: LoyaltyService }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(BASE, READ, ({ actor }) => loyalty.settings(actor));
    routes.put(BASE, WRITE, ({ actor, request }) => loyalty.saveSettings(actor, parseInput(SETTINGS, request.body)));
    routes.get(`${BASE}/top`, READ, async ({ actor }) => ({ balances: await loyalty.top(actor) }));
    routes.get(`${BASE}/customers/:customerId`, READ, ({ actor, request }) => loyalty.customer(actor, parseInput(ID, request.params).customerId));
    routes.post(`${BASE}/customers/:customerId/adjustments`, WRITE, ({ actor, request }) => loyalty.adjust(actor, parseInput(ID, request.params).customerId, parseInput(ADJUST, request.body)));
  };
}
