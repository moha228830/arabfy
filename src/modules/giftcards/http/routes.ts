// The merchant's gift card routes (spec 18.14): scope `read_marketing` to look, `write_marketing` to issue and disable.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { GiftCardService } from '../application/service.ts';

const READ = { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/marketing';
const ID = z.object({ cardId: z.string().max(64) });
const PRODUCT = z.object({ productId: z.string().max(64) });
const ORDER = z.object({ orderId: z.string().max(64) });
const ISSUE = z.strictObject({ valueMinor: z.string().max(20), expiresOn: z.string().max(10).optional(), note: z.string().max(600).optional(), customerId: z.string().max(64).optional() });

export function giftCardRoutes({ giftCards }: { readonly giftCards: GiftCardService }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/gift-cards`, READ, async ({ actor }) => ({ cards: await giftCards.list(actor) }));
    routes.post(`${BASE}/gift-cards`, WRITE, async ({ actor, request, reply }) => reply.code(201).header('cache-control', 'no-store').send(await giftCards.issue(actor, parseInput(ISSUE, request.body))));
    routes.get(`${BASE}/gift-cards/:cardId`, READ, ({ actor, request }) => giftCards.get(actor, parseInput(ID, request.params).cardId));
    routes.post(`${BASE}/gift-cards/:cardId/disable`, WRITE, ({ actor, request }) => giftCards.disable(actor, parseInput(ID, request.params).cardId));
    routes.get(`${BASE}/gift-card-products`, READ, async ({ actor }) => ({ products: await giftCards.products(actor) }));
    routes.put(`${BASE}/gift-card-products/:productId`, WRITE, async ({ actor, request }) => {
      await giftCards.markProduct(actor, parseInput(PRODUCT, request.params).productId);
    });
    routes.delete(`${BASE}/gift-card-products/:productId`, WRITE, async ({ actor, request }) => {
      await giftCards.unmarkProduct(actor, parseInput(PRODUCT, request.params).productId);
    });
    routes.get(`${BASE}/orders/:orderId/gift-cards`, READ, ({ actor, request }) => giftCards.ofOrder(actor, parseInput(ORDER, request.params).orderId));
  };
}
