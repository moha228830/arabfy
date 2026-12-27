// The activity log of a store (spec 18.13, ACT-1): for whoever holds `read_activity`.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { ActivityService } from '../application/read.ts';

const QUERY = z.strictObject({
  cursor: z.string().max(200).optional(),
  actor: z.string().max(36).optional(),
  kind: z.string().max(40).optional(),
  category: z.string().max(20).optional(),
  outcome: z.string().max(10).optional(),
  from: z.string().max(10).optional(),
  to: z.string().max(10).optional(),
});

const READ = { kind: 'store', scope: 'read_activity', storeParam: 'storeId' } as const;

export function activityRoutes({ activity }: { readonly activity: ActivityService }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/activity-log', READ, async ({ actor, request, reply }) => {
      const page = await activity.page(actor, parseInput(QUERY, request.query));
      return reply.header('cache-control', 'no-store').send(page);
    });
    routes.get('/v1/stores/:storeId/activity-log/filters', READ, async ({ actor, reply }) => reply.header('cache-control', 'no-store').send(await activity.choices(actor)));
  };
}
