// The merchant's review routes (spec 18.15): list, moderation, the single reply and the store's settings.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { ReviewsService } from '../application/service.ts';

const READ = { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/marketing/reviews';
const PARAMS = z.object({ reviewId: z.string().max(64) });
const LIST = z.object({ status: z.enum(['pending', 'approved', 'hidden']).optional(), page: z.coerce.number().int().min(1).max(10_000).optional() });
const SETTINGS = z.strictObject({ publishMode: z.enum(['hold', 'auto']), invites: z.boolean(), blockedWords: z.array(z.string().max(100)).max(300) });
const REPLY = z.strictObject({ text: z.string().max(2000) });

export function reviewRoutes({ reviews }: { readonly reviews: ReviewsService }): RoutePlugin {
  return (routes: RouteScope) => {
    const id = (params: unknown): string => parseInput(PARAMS, params).reviewId;
    routes.get(BASE, READ, ({ actor, request }) => reviews.list(actor, parseInput(LIST, request.query)));
    routes.get(`${BASE}/settings`, READ, ({ actor }) => reviews.settings(actor));
    routes.put(`${BASE}/settings`, WRITE, ({ actor, request }) => reviews.saveSettings(actor, parseInput(SETTINGS, request.body)));
    routes.post(`${BASE}/:reviewId/approve`, WRITE, async ({ actor, request }) => {
      await reviews.approve(actor, id(request.params));
    });
    routes.post(`${BASE}/:reviewId/hide`, WRITE, async ({ actor, request }) => {
      await reviews.hide(actor, id(request.params));
    });
    routes.delete(`${BASE}/:reviewId`, WRITE, async ({ actor, request }) => {
      await reviews.remove(actor, id(request.params));
    });
    routes.post(`${BASE}/:reviewId/reply`, WRITE, async ({ actor, request }) => {
      await reviews.reply(actor, id(request.params), parseInput(REPLY, request.body).text);
    });
  };
}
